/**
 * The merge queue. An approval puts a branch into the queue. The queue takes
 * one branch at a time, in the order of approval.
 *
 * A branch that merges with no conflict goes into main at once. A branch that
 * conflicts gets a merge thread: an agent that reads the change log of both
 * sides and applies the intent of both. A person reviews the result of the
 * merge thread, and that approval merges it.
 */
import { randomUUID } from "node:crypto";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type Fields, type MergeRow, type RenderRow, type ThreadRow } from "./db.js";
import type { ThreadMeta } from "../api/types.js";
import { errorMessage } from "../node/errors.js";
import { git, gitOk, authorEnv, isDirty } from "./git.js";
import { changesForRange } from "./changes.js";
import { countBehind } from "./behind.js";

export class Merges {
  private busy = new Set<string>();

  constructor(private app: App) {
    app.db.run("UPDATE merges SET status = 'queued' WHERE status = 'merging'");
    setImmediate(() => {
      for (const p of app.projects()) this.process(p.id).catch((e) => console.error("merge queue:", e));
    });
  }

  list(projectId: string): MergeRow[] {
    return this.app.db.all<MergeRow>("SELECT * FROM merges WHERE project_id = ? ORDER BY created DESC LIMIT 100", projectId);
  }

  async enqueue(t: ThreadRow, render: RenderRow | null, actor: Actor): Promise<MergeRow> {
    const app = this.app;
    const p = app.project(t.project_id);
    const ahead = (await gitOk(p.repo, ["rev-list", "--count", `main..${t.branch}`])).trim();
    const id = randomUUID();
    const existing = app.db.get<{ id: string }>("SELECT id FROM merges WHERE thread_id = ? AND status IN ('queued', 'merging', 'conflict')", t.id);
    if (existing) {
      // A new approval of the same thread: the queue merges the branch as it is then.
      return app.db.get<MergeRow>("SELECT * FROM merges WHERE id = ?", existing.id)!;
    }
    app.db.insert("merges", {
      id, project_id: t.project_id, thread_id: t.id, render_id: render?.id ?? null,
      status: ahead === "0" ? "nothing" : "queued", approved_by: actor.name, created: now(), updated: now(),
      message: ahead === "0" ? "the branch has no commits that main does not have" : null,
    });
    this.emit(t.project_id, id);
    if (ahead === "0") app.updateThread(t.id, { state: "merged" });
    setImmediate(() => this.process(t.project_id).catch((e) => console.error("merge queue:", e)));
    return app.db.get<MergeRow>("SELECT * FROM merges WHERE id = ?", id)!;
  }

  private emit(projectId: string, id: string) {
    const m = this.app.db.get<MergeRow>("SELECT * FROM merges WHERE id = ?", id);
    this.app.hub.emit({ type: "merge", projectId, threadId: m?.thread_id, merge: m });
  }

  private set(id: string, fields: Fields) {
    this.app.db.update("merges", id, { ...fields, updated: now() });
    const m = this.app.db.get<{ project_id: string }>("SELECT project_id FROM merges WHERE id = ?", id);
    if (m) this.emit(m.project_id, id);
  }

  /** Merge the queued branches of a project, one at a time. */
  async process(projectId: string): Promise<void> {
    if (this.busy.has(projectId)) return;
    this.busy.add(projectId);
    try {
      for (;;) {
        const m = this.app.db.get<MergeRow>("SELECT * FROM merges WHERE project_id = ? AND status = 'queued' ORDER BY created LIMIT 1", projectId);
        if (!m) return;
        try {
          await this.mergeOne(m);
        } catch (e) {
          // A merge that fails half way must not stay "merging": retry() accepts "failed".
          this.set(m.id, { status: "failed", message: errorMessage(e) });
          const p = this.app.db.get<{ repo: string }>("SELECT repo FROM projects WHERE id = ?", m.project_id);
          if (p) await git(p.repo, ["merge", "--abort"]).catch(() => {});
        }
      }
    } finally {
      this.busy.delete(projectId);
    }
  }

  private async mergeOne(m: MergeRow) {
    const app = this.app;
    const p = app.project(m.project_id);
    const t = app.thread(m.thread_id);
    this.set(m.id, { status: "merging" });
    const dirty = await isDirty(p.repo);
    if (dirty.length) {
      this.set(m.id, { status: "failed", message: `the main checkout has changes that nobody committed: ${dirty.slice(0, 5).join(", ")}` });
      return;
    }
    const current = (await gitOk(p.repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    if (current !== "main") await gitOk(p.repo, ["checkout", "-q", "main"]);
    const before = await gitOk(p.repo, ["rev-parse", "main"]);
    const changes = await changesForRange(app, p.id, p.repo, before, t.branch);
    const msg = [
      `Merge thread "${t.title}"`,
      "",
      `Approved by ${m.approved_by}.`,
      ...changes.map((c) => `- ${c.reason}`),
      "",
      `Cograph-Thread: ${t.id}`,
    ].join("\n");
    const r = await git(p.repo, ["merge", "--no-ff", "-m", msg, t.branch], authorEnv(m.approved_by));
    if (r.code === 0) {
      const sha = await gitOk(p.repo, ["rev-parse", "HEAD"]);
      this.set(m.id, { status: "merged", commit_sha: sha, message: null });
      app.updateThread(t.id, { state: "merged" });
      app.addItem(t.id, "event", "cograph", { text: `the merge queue merged ${t.branch} into main (${sha.slice(0, 8)})`, event: "merged" });
      // A merge thread that merged also closes the merge it was made for.
      const meta: ThreadMeta = JSON.parse(t.meta ?? "{}");
      if (meta.mergeOf) {
        const orig = app.db.get<MergeRow>("SELECT * FROM merges WHERE id = ?", meta.mergeOf);
        if (orig) {
          this.set(orig.id, { status: "merged", commit_sha: sha, message: `merged by the merge thread ${t.id.slice(0, 8)}` });
          app.updateThread(orig.thread_id, { state: "merged" });
          app.addItem(orig.thread_id, "event", "cograph", { text: `the merge thread "${t.title}" merged this branch into main (${sha.slice(0, 8)})`, event: "merged" });
        }
      }
      app.hub.emit({ type: "project", projectId: p.id });
      await countBehind(app, p.id);
      return;
    }
    const conflicts = (await git(p.repo, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim().split("\n").filter(Boolean);
    await git(p.repo, ["merge", "--abort"]);
    if (conflicts.length === 0) {
      // Git stopped for a reason that is not a conflict: a missing branch, unrelated histories.
      this.set(m.id, { status: "failed", message: `git merge failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}` });
      return;
    }
    if (!app.config.agents) {
      this.set(m.id, { status: "conflict", message: `the branch conflicts with main in: ${conflicts.join(", ")}. Agents are off, so a person must merge it.` });
      return;
    }
    const mt = await app.createThread(p.id, { title: `Merge: ${t.title}`.slice(0, 120), kind: "merge", base: "main", meta: { mergeOf: m.id, branch: t.branch } }, { kind: "person", name: "cograph" });
    this.set(m.id, { status: "conflict", merge_thread_id: mt.id, message: `conflicts in: ${conflicts.join(", ")}; the merge thread ${mt.id.slice(0, 8)} merges it` });
    app.addItem(t.id, "event", "cograph", { text: `the branch conflicts with main in ${conflicts.join(", ")}. The merge thread "${mt.title}" will combine both sides.`, event: "merge-conflict", mergeThreadId: mt.id });
    const prompt = [
      `The approved branch ${t.branch} (thread "${t.title}") conflicts with main in these files: ${conflicts.join(", ")}.`,
      "",
      `1. Run \`git merge ${t.branch}\` in your worktree. It stops with conflicts.`,
      `2. Read why each side changed the source: \`cograph changes --range main..${t.branch}\` for the branch, and \`cograph changes --range ${t.base}..main\` for main since the branch started.`,
      "3. Resolve each conflict so that the result keeps the intent of both sides, not only the text of one side. For example: if one side scaled all layers and the other side added a layer, scale the new layer too.",
      "4. Run `cograph validate`, then commit with `cograph change --kind merge -m \"<which changes you combined, and how>\"`.",
      "5. Render each target that the conflict touched with `cograph render <target>`, so a person can review the result.",
      "If you cannot find one result that satisfies both sides, stop and say which decision a person must make.",
    ].join("\n");
    app.sendToThread(mt.id, prompt, { kind: "person", name: "cograph" });
  }

  /** Try a failed or conflicting merge again, for example after a person fixed main. */
  async retry(id: string): Promise<void> {
    const m = this.app.db.get<MergeRow>("SELECT * FROM merges WHERE id = ?", id);
    if (!m) throw new HttpError(404, "no such merge");
    if (!["failed", "conflict"].includes(m.status)) throw new HttpError(409, `the merge is ${m.status}`);
    this.set(id, { status: "queued" });
    await this.process(m.project_id);
  }
}
