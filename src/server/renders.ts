/**
 * The render queue and the local render worker.
 *
 * A full render renders a commit: the source comes from `git archive`, so the
 * render is the same whatever the worktree holds now. A draft renders the
 * worktree as it is, at half size, and nobody reviews it.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type Fields, type RenderRow, type ThreadRow } from "./db.js";
import type { Render, RenderInfo } from "../api/types.js";
import { errorMessage } from "./errors.js";
import { gitOk, isDirty } from "./git.js";
import { loadProject } from "../node/load.js";
import { validateProject } from "../format/validate.js";
import { parseTarget, targetLabel, type RenderTarget } from "../format/types.js";
import { renderPackage, ingestPackage, type FrameStats, type RenderResult } from "../node/renderer.js";

export function renderDir(app: App, id: string): string {
  return join(app.config.home, "renders", id);
}

export function renderRow(app: App, id: string): RenderRow {
  const r = app.db.get<RenderRow>("SELECT * FROM renders WHERE id = ?", id);
  if (!r) throw new HttpError(404, `no render "${id}"`);
  return r;
}

export function publicRender(r: RenderRow): Render {
  return {
    ...r,
    checks: r.checks ? JSON.parse(r.checks) : null,
    info: r.info ? JSON.parse(r.info) : null,
    draft: !!r.draft,
  };
}

/** The info of a review package, without its checks. */
export function infoOf(p: Omit<RenderResult, "checks">): RenderInfo {
  return { frames: p.frames, width: p.width, height: p.height, proxyWidth: p.proxyWidth, proxyHeight: p.proxyHeight, rate: p.rate, hasAudio: p.hasAudio, seconds: p.seconds };
}

function extract(repo: string, commit: string, dest: string): Promise<void> {
  mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) => {
    const a = spawn("git", ["archive", "--format=tar", commit], { cwd: repo });
    const x = spawn("tar", ["-x", "-C", dest]);
    a.stdout.pipe(x.stdin);
    let err = "";
    a.stderr.on("data", (d) => (err += d));
    x.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`git archive failed: ${err}`))));
  });
}

export class Renders {
  private running = new Map<string, AbortController>();
  /** Called when a full render is done, to start the review. */
  onDone: ((render: RenderRow) => void) | null = null;
  /** Called when a thread asks for a render, to put it in the space of the thread. */
  onRequested: ((render: RenderRow, actor: Actor) => void) | null = null;

  constructor(private app: App) {
    // A render that ran when the server stopped starts again.
    app.db.run("UPDATE renders SET status = 'queued', progress = 0 WHERE status = 'rendering' AND (worker IS NULL OR worker = 'local')");
    if (app.config.localWorker) setImmediate(() => this.tick());
  }

  /** Ask for a render. For a full render, the source must be committed. */
  async request(projectId: string, threadId: string | null, targetText: string, draft: boolean, actor: Actor): Promise<RenderRow> {
    const app = this.app;
    const target = parseTarget(targetText);
    if (!target) throw new HttpError(400, `"${targetText}" is not a render target. Use shot:<id>, sequence:<id> or edit`);
    const p = app.project(projectId);
    const t = threadId ? app.thread(threadId) : null;
    const root = t ? t.worktree : p.repo;
    let commit: string | null = null;
    if (!draft) {
      const dirty = (await isDirty(root)).filter((f) => !f.startsWith(".cograph/"));
      if (dirty.length) throw new HttpError(409, `commit your changes before a full render (cograph change -m "..."). Changed files: ${dirty.slice(0, 10).join(", ")}`);
      commit = await gitOk(root, ["rev-parse", "HEAD"]);
    }
    // Check the source before the job goes into the queue.
    const { project, problems } = loadProject(root);
    const errors = validateProject(project, problems).filter((x) => x.level === "error");
    if (errors.length) throw new HttpError(422, `the project has errors; run "cograph validate":\n` + errors.slice(0, 20).map((e) => `${e.file}: ${e.message}`).join("\n"));
    const label = targetLabel(target);
    if (target.kind === "shot" && !project.shots[target.id]) throw new HttpError(404, `no shot "${target.id}"`);
    if (target.kind === "sequence" && !project.sequences[target.id]) throw new HttpError(404, `no sequence "${target.id}"`);
    if (target.kind === "edit" && !project.edit) throw new HttpError(404, "the project has no edit.json");
    const version = draft ? null : (app.db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM renders WHERE project_id = ? AND target = ? AND draft = 0", projectId, label)?.v ?? 0) + 1;
    const id = randomUUID();
    app.db.insert("renders", {
      id, project_id: projectId, thread_id: t?.id ?? null, target: label, commit_sha: commit, version, draft: draft ? 1 : 0,
      status: "queued", progress: 0, review: "none", requested_by: actor.name, created: now(),
    });
    if (t) {
      app.addItem(t.id, "render", actor.name, { renderId: id, target: label, version, draft, status: "queued" }, `render-${id}`);
      if (!draft) app.updateThread(t.id, { target: label });
    }
    this.emit(id);
    this.onRequested?.(renderRow(app, id), actor);
    setImmediate(() => this.tick());
    return renderRow(app, id);
  }

  /**
   * Make a review package of a video or sound file in the asset store. The
   * package is a draft: nobody approves it, but each frame takes notes.
   */
  ingest(projectId: string, threadId: string, hash: string, name: string, actor: Actor): RenderRow {
    const id = randomUUID();
    this.app.db.insert("renders", {
      id, project_id: projectId, thread_id: threadId, target: `file:${name.slice(0, 120)}`, source: hash, commit_sha: null, version: null, draft: 1,
      status: "queued", progress: 0, review: "none", requested_by: actor.name, created: now(),
    });
    this.emit(id);
    setImmediate(() => this.tick());
    return renderRow(this.app, id);
  }

  emit(id: string) {
    const r = renderRow(this.app, id);
    this.app.hub.emit({ type: "render", projectId: r.project_id, threadId: r.thread_id, render: publicRender(r) });
    if (r.thread_id) {
      const item = this.app.db.get<{ id: string }>("SELECT id FROM items WHERE id = ?", `render-${id}`);
      if (item) this.app.updateItem(item.id, { status: r.status, progress: r.progress, review: r.review, checks: r.checks ? JSON.parse(r.checks).status : null, error: r.error });
    }
  }

  update(id: string, fields: Fields) {
    this.app.db.update("renders", id, fields);
    this.emit(id);
  }

  cancel(id: string) {
    const r = renderRow(this.app, id);
    if (r.status === "queued") this.update(id, { status: "cancelled", finished: now() });
    else if (r.status === "rendering" && r.worker !== "local") {
      // A remote worker reads the status at its next progress report, and stops.
      this.update(id, { status: "cancelled", finished: now() });
    }
    this.running.get(id)?.abort();
  }

  private tick() {
    if (!this.app.config.localWorker) return;
    while (this.running.size < this.app.config.renderSlots) {
      const next = this.app.db.get<RenderRow>("SELECT * FROM renders WHERE status = 'queued' ORDER BY draft DESC, created LIMIT 1");
      if (!next) return;
      const ac = new AbortController();
      this.running.set(next.id, ac);
      this.update(next.id, { status: "rendering", worker: "local", progress: 0 });
      this.runLocal(next, ac.signal)
        .catch((e) => {
          const cancelled = ac.signal.aborted;
          this.safely(() => this.update(next.id, { status: cancelled ? "cancelled" : "failed", error: cancelled ? null : errorMessage(e), finished: now() }));
        })
        .finally(() => {
          this.running.delete(next.id);
          // The project can be gone, for example deleted while it rendered.
          this.safely(() => this.finished(renderRow(this.app, next.id)));
          setImmediate(() => this.tick());
        });
    }
  }

  private safely(f: () => void) {
    try { f(); } catch (e) { console.error("render queue:", e); }
  }

  /** The stats of the last approved full render of the same target, for compare. */
  compareFor(r: RenderRow): { renderId: string; stats: FrameStats } | null {
    const prev = this.app.db.get<{ id: string }>(
      "SELECT id FROM renders WHERE project_id = ? AND target = ? AND review = 'approved' AND draft = 0 AND id != ? ORDER BY created DESC LIMIT 1",
      r.project_id, r.target, r.id,
    );
    if (!prev) return null;
    const f = join(renderDir(this.app, prev.id), "stats.json");
    return existsSync(f) ? { renderId: prev.id, stats: JSON.parse(readFileSync(f, "utf8")) } : null;
  }

  private async runLocal(r: RenderRow, signal: AbortSignal) {
    const app = this.app;
    const out = renderDir(app, r.id);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const p = app.project(r.project_id);
    const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
    if (String(r.target).startsWith("file:")) {
      if (!r.source || !app.store.has(r.source)) throw new Error("the file is not in the asset store");
      const result = await ingestPackage(app.store.pathOf(r.source), r.target.slice(5), out, (x) => this.update(r.id, { progress: x }));
      this.update(r.id, { status: "done", progress: 1, finished: now(), checks: JSON.stringify(result.checks), info: JSON.stringify(infoOf(result)) });
      return;
    }
    let root: string;
    if (r.draft) {
      root = t && existsSync(t.worktree) ? t.worktree : p.repo;
    } else {
      root = join(out, "src");
      // A full render always has a commit.
      await extract(p.repo, r.commit_sha!, root);
    }
    const { project } = loadProject(root);
    const target = parseTarget(r.target) as RenderTarget;
    let last = 0;
    const result = await renderPackage(project, target, out, {
      scale: r.draft ? 0.5 : 1,
      signal,
      compareTo: r.draft ? null : this.compareFor(r),
      resolveAsset: (path) => {
        const e = project.assets.assets[path];
        if (r.draft && existsSync(join(root, path))) return join(root, path);
        return e && app.store.has(e.hash) ? app.store.pathOf(e.hash) : null;
      },
      onProgress: (d, n) => {
        const now_ = Date.now();
        if (now_ - last > 250 || d === n) {
          last = now_;
          this.update(r.id, { progress: d / n });
        }
      },
      info: { renderId: r.id, project: r.project_id, thread: r.thread_id, commit: r.commit_sha, version: r.version, draft: !!r.draft, requestedBy: r.requested_by },
    });
    if (!r.draft) rmSync(root, { recursive: true, force: true });
    this.update(r.id, {
      status: "done", progress: 1, finished: now(),
      checks: JSON.stringify(result.checks),
      info: JSON.stringify(infoOf(result)),
      review: r.draft ? "none" : "pending",
    });
  }

  /** Accept the result of a remote worker. */
  completeRemote(id: string, result: { checks: unknown; info: unknown } | { error: string }) {
    if (renderRow(this.app, id).status === "cancelled") return;
    if ("error" in result) this.update(id, { status: "failed", error: result.error, finished: now() });
    else this.update(id, { status: "done", progress: 1, finished: now(), checks: JSON.stringify(result.checks), info: JSON.stringify(result.info), review: renderRow(this.app, id).draft ? "none" : "pending" });
    this.finished(renderRow(this.app, id));
  }

  private finished(r: RenderRow) {
    if (r.status === "done" && !r.draft) this.onDone?.(r);
  }

  /** The renders of a project, newest first. */
  list(projectId: string, opts: { threadId?: string; target?: string; drafts?: boolean } = {}): Render[] {
    const where = ["project_id = ?"];
    const args: string[] = [projectId];
    if (opts.threadId) { where.push("thread_id = ?"); args.push(opts.threadId); }
    if (opts.target) { where.push("target = ?"); args.push(opts.target); }
    if (!opts.drafts) where.push("draft = 0");
    return this.app.db.all<RenderRow>(`SELECT * FROM renders WHERE ${where.join(" AND ")} ORDER BY created DESC LIMIT 200`, ...args).map(publicRender);
  }

  /** A queued render for a remote worker, or null. */
  claim(worker: string): RenderRow | null {
    // A file in a space needs the asset store, so the server makes its package itself.
    const next = this.app.db.get<RenderRow>("SELECT * FROM renders WHERE status = 'queued' AND target NOT LIKE 'file:%' ORDER BY draft DESC, created LIMIT 1");
    if (!next) return null;
    this.update(next.id, { status: "rendering", worker, progress: 0 });
    return renderRow(this.app, next.id);
  }
}
