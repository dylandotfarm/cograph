/**
 * The routes of the remote render workers: a worker claims a job, reads its
 * source, reports its progress, and sends the review package back.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { HttpError } from "../app.js";
import type { ThreadRow, WorkerRow } from "../db.js";
import { gitOk } from "../git.js";
import { infoOf, publicRender, renderDir, renderRow } from "../renders.js";
import { fleetTools, saveMachine } from "../tools.js";
import type { ToolRow } from "../../api/inventory.js";
import type { Checks, Ok, RenderInfo, Worker, WorkerClaim } from "../../api/types.js";
import { workerShouldUpdate, workerUpdated } from "../update.js";
import { json, person, type Ctx, type Route } from "./common.js";

async function claim(c: Ctx): Promise<WorkerClaim> {
  const { app, renders } = c.s;
  person(c.actor);
  const b = await json(c);
  const raw = String(b.name ?? "remote").slice(0, 40);
  const name = `worker:${raw}`;
  const info: Record<string, unknown> = b.info && typeof b.info === "object" && !Array.isArray(b.info) ? b.info as Record<string, unknown> : {};
  saveMachine(app, name, info);
  // An update waits until the worker has no job; a worker asks for a job only when it has none.
  if (workerShouldUpdate(app, raw, info)) return { job: null, update: true };
  const r = renders.claim(name);
  if (!r) return { job: null };
  const p = app.project(r.project_id);
  const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
  return { job: { ...publicRender(r), compareTo: r.draft ? null : renders.compareFor(r), sourceUrl: `/api/worker/source/${r.id}`, repoHasWorktree: !!t, project: p.id } };
}

async function source(c: Ctx) {
  const { app } = c.s;
  person(c.actor);
  const r = renderRow(app, c.params[0]);
  const p = app.project(r.project_id);
  const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
  c.res.writeHead(200, { "content-type": "application/x-tar" });
  if (r.draft) {
    // A draft renders the worktree as it is, without the binary assets.
    const root = t && existsSync(t.worktree) ? t.worktree : p.repo;
    const files = (await gitOk(root, ["ls-files", "--cached", "--others", "--exclude-standard"])).split("\n").filter(Boolean);
    const tar = spawn("tar", ["-c", "-C", root, "--", ...files]);
    tar.stdout.pipe(c.res);
  } else {
    // A full render always has a commit.
    const a = spawn("git", ["archive", "--format=tar", r.commit_sha!], { cwd: p.repo });
    a.stdout.pipe(c.res);
  }
  await new Promise((r_) => c.res.on("close", r_));
}

/** The worker sends the review package as a tar stream. */
async function result(c: Ctx): Promise<Ok> {
  const { app, renders } = c.s;
  person(c.actor);
  const r = renderRow(app, c.params[0]);
  const dir = renderDir(app, r.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await new Promise<void>((resolve_, reject) => {
    const x = spawn("tar", ["-x", "-C", dir]);
    c.req.pipe(x.stdin);
    x.on("close", (code) => (code === 0 ? resolve_() : reject(new HttpError(400, "the package is not a valid tar stream"))));
  });
  const checks: Checks = JSON.parse(readFileSync(join(dir, "checks.json"), "utf8"));
  const manifest: RenderInfo = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  renders.completeRemote(r.id, { checks, info: infoOf(manifest) });
  return { ok: true };
}

export const workerRoutes: Route[] = [
  ["POST", "/api/worker/claim", claim],
  ["GET", "/api/worker/source/:r", source],
  ["POST", "/api/worker/progress/:r", async (c): Promise<{ cancel: boolean }> => {
    person(c.actor);
    const b = await json(c);
    const r = renderRow(c.s.app, c.params[0]);
    if (r.status !== "rendering") return { cancel: true };
    c.s.renders.update(r.id, { progress: Math.max(0, Math.min(1, Number(b.progress) || 0)) });
    return { cancel: false };
  }],
  ["PUT", "/api/worker/result/:r", result],
  // The worker reports the end of an update: { name, to, restart: true | false | "manual" } or { name, error }.
  ["POST", "/api/worker/updated", async (c): Promise<Ok> => {
    person(c.actor);
    const b = await json(c);
    workerUpdated(c.s.app, String(b.name ?? "remote").slice(0, 40), b);
    return { ok: true };
  }],
  ["POST", "/api/worker/fail/:r", async (c): Promise<Ok> => {
    person(c.actor);
    const b = await json(c);
    c.s.renders.completeRemote(c.params[0], { error: String(b.error ?? "the worker failed") });
    return { ok: true };
  }],
  ["GET", "/api/workers", (c): Worker[] => {
    person(c.actor);
    // The row of the server holds only its inventory, for GET /api/tools. The server is not a worker.
    return c.s.app.db.all<WorkerRow>("SELECT * FROM workers WHERE id NOT LIKE 'server:%' ORDER BY last_seen DESC").map((w) => ({ ...w, info: JSON.parse(w.info) }));
  }],
  // An agent reads the apps of the fleet too, so this route is open to each actor.
  ["GET", "/api/tools", (c): ToolRow[] => fleetTools(c.s.app)],
];
