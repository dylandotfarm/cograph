/**
 * The routes of renders: ask for one, follow it, read its files, see what
 * changed since the last approved render, and approve it.
 */
import { extname } from "node:path";
import type { RenderRow, ThreadRow } from "../db.js";
import { git, gitOk } from "../git.js";
import { renderDir, renderRow, publicRender } from "../renders.js";
import { changesForRange } from "../changes.js";
import { listTargets } from "../../format/timeline.js";
import { targetLabel } from "../../format/types.js";
import type { MainView, Ok, Render, RenderApproved, RenderChanges, RenderWait } from "../../api/types.js";
import { manifestAt } from "./projects.js";
import { waitInThread } from "../wake.js";
import { HttpError } from "../app.js";
import { inProject, inside, json, optText, person, serveFile, type Ctx, type Route } from "./common.js";

async function request(c: Ctx): Promise<Render> {
  const pid = c.params[0];
  inProject(c.s.app, c.actor, pid);
  const b = await json(c);
  const threadId = c.actor.kind === "agent" ? c.actor.threadId! : (optText(b.thread) ?? null);
  return publicRender(await c.s.renders.request(pid, threadId, String(b.target ?? ""), !!b.draft, c.actor));
}

/**
 * What main looks like: for each target, the render of the commit of main, and the last approved render.
 * A person looks at files that the server rendered, so each machine shows the same pixels.
 */
async function main(c: Ctx): Promise<MainView> {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const p = app.project(pid);
  const head = await gitOk(p.repo, ["rev-parse", "main"]);
  const { project } = app.source(pid, null);
  const pick = (sql: string, ...args: string[]) => { const r = app.db.get<RenderRow>(sql, ...args); return r ? publicRender(r) : null; };
  return {
    head,
    targets: listTargets(project).map((x) => {
      const target = targetLabel(x);
      return {
        target,
        current: pick("SELECT * FROM renders WHERE project_id = ? AND target = ? AND commit_sha = ? AND draft = 0 AND status NOT IN ('failed', 'cancelled') ORDER BY created DESC LIMIT 1", pid, target, head),
        approved: pick("SELECT * FROM renders WHERE project_id = ? AND target = ? AND review = 'approved' AND draft = 0 ORDER BY created DESC LIMIT 1", pid, target),
      };
    }),
  };
}

/**
 * A long poll: answers when the render changes or after 25 seconds. With
 * `?thread=<id>`, it also answers when a message to that thread waits, so the
 * agent that waits for the render can read the message.
 */
async function wait(c: Ctx): Promise<RenderWait> {
  const { app } = c.s;
  const id = c.params[0];
  const r0 = renderRow(app, id);
  inProject(app, c.actor, r0.project_id);
  const since = c.url.searchParams.get("since");
  const key = (r: RenderRow) => `${r.status}:${r.review}:${Math.round(r.progress * 20)}`;
  if (since !== null && since !== key(r0)) return { render: publicRender(r0), key: key(r0) };
  const threadId = c.url.searchParams.get("thread");
  if (threadId && app.thread(threadId).project_id !== r0.project_id) throw new HttpError(404, "the thread is not in the project of this render");
  const why = await waitInThread(app, c.req, {
    threadId: threadId ?? "",
    ms: 25_000,
    waiting: threadId ? c.s.agents?.queueLength(threadId) ?? 0 : 0,
    done: (e) => e.type === "render" && e.render?.id === id && key(renderRow(app, id)) !== key(r0),
  });
  const r = renderRow(app, id);
  return { render: publicRender(r), key: key(r), ...(why === "message" ? { message: true } : {}) };
}

function file(c: Ctx) {
  const r = renderRow(c.s.app, c.params[0]);
  inProject(c.s.app, c.actor, r.project_id);
  const dir = renderDir(c.s.app, r.id);
  const rel = decodeURIComponent(c.params[1]);
  const dl = c.url.searchParams.get("download");
  return serveFile(c.req, c.res, inside(dir, rel), { cache: r.status === "done" && !rel.endsWith(".json"), download: dl ? `${r.target.replace(/[:]/g, "-")}-v${r.version ?? "draft"}${extname(rel)}` : undefined });
}

/** The changes since the last approved render of the same target, or since the thread started. */
async function changes(c: Ctx): Promise<RenderChanges> {
  const { app, renders, review } = c.s;
  const r = renderRow(app, c.params[0]);
  inProject(app, c.actor, r.project_id);
  const p = app.project(r.project_id);
  const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
  const prev = app.db.get<RenderRow>("SELECT * FROM renders WHERE project_id = ? AND target = ? AND review = 'approved' AND draft = 0 AND created < ? ORDER BY created DESC LIMIT 1", r.project_id, r.target, r.created);
  let base = t?.base ?? null;
  if (prev?.commit_sha && (await git(p.repo, ["merge-base", "--is-ancestor", prev.commit_sha, r.commit_sha ?? "HEAD"])).code === 0) base = prev.commit_sha;
  const head = r.commit_sha ?? "HEAD";
  const changes = base ? await changesForRange(app, p.id, p.repo, base, head) : [];
  const stat = base ? (await git(p.repo, ["diff", "--stat", `${base}..${head}`])).stdout : "";
  const patch = base ? (await git(p.repo, ["diff", `${base}..${head}`, "--", ".", ":(exclude)*.lock"])).stdout.slice(0, 300_000) : "";
  const assetsBefore = base ? await manifestAt(p.repo, base) : {};
  const assetsAfter = r.commit_sha ? await manifestAt(p.repo, r.commit_sha) : {};
  const assetChanges = Object.keys({ ...assetsBefore, ...assetsAfter }).filter((k) => assetsBefore[k]?.hash !== assetsAfter[k]?.hash)
    .map((k) => ({ path: k, before: assetsBefore[k]?.hash ?? null, after: assetsAfter[k]?.hash ?? null }));
  return {
    since: prev ? { renderId: prev.id, version: prev.version, commit: prev.commit_sha } : { thread: t?.id ?? null, commit: base },
    changes, stat, patch, assets: assetChanges,
    approvals: review.approvals(r.project_id, { renderId: r.id }),
    versions: renders.list(r.project_id, { target: r.target }).map((x) => ({ id: x.id, version: x.version, review: x.review, status: x.status, created: x.created, thread_id: x.thread_id })),
  };
}

export const renderRoutes: Route[] = [
  ["POST", "/api/projects/:p/renders", request],
  ["GET", "/api/projects/:p/main", main],
  ["GET", "/api/projects/:p/renders", (c): Render[] => {
    inProject(c.s.app, c.actor, c.params[0]);
    const q = c.url.searchParams;
    return c.s.renders.list(c.params[0], { threadId: q.get("thread") ?? undefined, target: q.get("target") ?? undefined, drafts: q.get("drafts") === "1" });
  }],
  ["GET", "/api/renders/:r", (c): Render => {
    const r = renderRow(c.s.app, c.params[0]);
    inProject(c.s.app, c.actor, r.project_id);
    return publicRender(r);
  }],
  ["GET", "/api/renders/:r/wait", wait],
  ["POST", "/api/renders/:r/cancel", (c): Ok => { const r = renderRow(c.s.app, c.params[0]); inProject(c.s.app, c.actor, r.project_id); c.s.renders.cancel(r.id); return { ok: true }; }],
  ["GET", "/api/renders/:r/file/(.+)", file],
  ["GET", "/api/renders/:r/changes", changes],
  ["POST", "/api/renders/:r/approve", async (c): Promise<RenderApproved> => { person(c.actor); const b = await json(c); return c.s.review.approveRender(c.params[0], c.actor, optText(b.body)); }],
  ["POST", "/api/renders/:r/send-notes", async (c): Promise<{ sent: number }> => {
    person(c.actor);
    const r = renderRow(c.s.app, c.params[0]);
    return { sent: await c.s.review.sendNotes(r.project_id, { renderId: r.id }, c.actor) };
  }],
];
