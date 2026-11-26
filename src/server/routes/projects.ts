/**
 * The routes of projects: the list, the source and its files, the asset
 * store, the system fonts, and the converters.
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { App } from "../app.js";
import { HttpError, publicThread } from "../app.js";
import type { ArtifactRow, AssetRow } from "../db.js";
import { gitOk, git } from "../git.js";
import { readManifest } from "../store.js";
import { renderRow } from "../renders.js";
import { systemFonts } from "../../node/fonts.js";
import { parseTarget } from "../../format/types.js";
import { exportLottie, exportOtio, exportEdl, exportNotesOtio } from "../../format/export.js";
import { canonicalJson } from "../../format/canonical.js";
import { validateProject } from "../../format/validate.js";
import { fps } from "../../format/animate.js";
import type { AssetEntry } from "../../format/types.js";
import type { FontFace, Ok, ProjectDetail, ProjectInfo, ProjectSource, RenderInfo, StoreAsset, Uploaded } from "../../api/types.js";
import { inProject, inside, json, list, person, receiveFile, recordAsset, serveFile, type Ctx, type Route } from "./common.js";

/** The asset manifest of a commit, or none. */
export async function manifestAt(repo: string, commit: string): Promise<Record<string, AssetEntry>> {
  const r = await git(repo, ["show", `${commit}:assets.json`]);
  if (r.code !== 0) return {};
  try { return JSON.parse(r.stdout).assets ?? {}; } catch { return {}; }
}

/** Each asset of the project store, with its size and the live branches that use it. */
async function assetExplorer(app: App, pid: string): Promise<StoreAsset[]> {
  const p = app.project(pid);
  const branches = (await gitOk(p.repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const live = new Set(app.threads(pid).filter((t) => t.state === "active" || t.state === "approved").map((t) => t.branch));
  const used = new Map<string, { branch: string; path: string }[]>();
  for (const b of branches) {
    if (b !== "main" && !live.has(b)) continue;
    const m = await manifestAt(p.repo, b);
    for (const [path, e] of Object.entries(m)) {
      if (!used.has(e.hash)) used.set(e.hash, []);
      used.get(e.hash)!.push({ branch: b, path });
    }
  }
  // An uncommitted manifest in a worktree also keeps its assets alive.
  for (const t of app.threads(pid)) {
    if (!existsSync(t.worktree)) continue;
    for (const [path, e] of Object.entries(readManifest(t.worktree).assets)) {
      const list = used.get(e.hash) ?? [];
      if (!list.some((x) => x.branch === t.branch)) list.push({ branch: t.branch, path });
      used.set(e.hash, list);
    }
  }
  // An artifact keeps its file alive too.
  for (const a of app.db.all<Pick<ArtifactRow, "hash" | "name">>("SELECT hash, name FROM artifacts WHERE project_id = ? AND removed = 0", pid)) {
    const list = used.get(a.hash) ?? [];
    list.push({ branch: "artifacts", path: a.name });
    used.set(a.hash, list);
  }
  const rows = app.db.all<AssetRow>("SELECT a.* FROM assets a JOIN project_assets pa ON pa.hash = a.hash WHERE pa.project_id = ? ORDER BY a.created DESC", pid);
  return rows.map((a): StoreAsset => ({ ...a, present: app.store.has(a.hash), branches: used.get(a.hash) ?? [] }));
}

function asset(c: Ctx) {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const root = app.sourceRoot(pid, c.url.searchParams.get("thread"));
  const path = c.url.searchParams.get("path") ?? "";
  const m = readManifest(root);
  const e = m.assets[path];
  if (e && app.store.has(e.hash)) return serveFile(c.req, c.res, app.store.pathOf(e.hash), { cache: true });
  const local = inside(root, path);
  if (existsSync(local)) return serveFile(c.req, c.res, local);
  throw new HttpError(404, `no asset "${path}"`);
}

async function files(c: Ctx): Promise<{ path: string; text: string } | { files: string[] }> {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const root = app.sourceRoot(pid, c.url.searchParams.get("thread"));
  const path = c.url.searchParams.get("path");
  if (path) {
    const f = inside(root, path);
    if (!existsSync(f) || statSync(f).isDirectory()) throw new HttpError(404, "no such file");
    if (statSync(f).size > 2_000_000) throw new HttpError(413, "the file is too large to show");
    return { path, text: readFileSync(f, "utf8") };
  }
  const r = await gitOk(root, ["ls-files", "--cached", "--others", "--exclude-standard"]);
  return { files: r.split("\n").filter(Boolean) };
}

async function upload(c: Ctx): Promise<Uploaded> {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const name = basename(c.url.searchParams.get("name") ?? "asset");
  const tmp = await receiveFile(c);
  try {
    const { hash, size } = await recordAsset(app, pid, tmp, name, c.actor);
    app.hub.emit({ type: "assets", projectId: pid });
    return { hash, size, name };
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function cleanup(c: Ctx): Promise<{ removed: string[] }> {
  const { app } = c.s;
  person(c.actor);
  const pid = c.params[0];
  const b = await json(c);
  const explorer = await assetExplorer(app, pid);
  const unused = new Set(explorer.filter((a) => a.branches.length === 0).map((a) => a.hash));
  const removed: string[] = [];
  for (const h of list(b.hashes)) {
    if (typeof h !== "string" || !unused.has(h)) continue;
    app.db.run("DELETE FROM project_assets WHERE project_id = ? AND hash = ?", pid, h);
    if (!app.db.get("SELECT 1 FROM project_assets WHERE hash = ?", h)) {
      app.store.remove(h);
      app.db.run("DELETE FROM assets WHERE hash = ?", h);
    }
    removed.push(h);
  }
  app.hub.emit({ type: "assets", projectId: pid });
  return { removed };
}

/** A converter: Lottie, OTIO, EDL, or the notes of a render as OTIO. The answer is a download. */
function exportProject(c: Ctx) {
  const { app, review } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const q = c.url.searchParams;
  const kind = q.get("kind");
  const { project } = app.source(pid, q.get("thread"));
  let data: unknown, warnings: string[] = [], name: string, type = "application/json";
  if (kind === "lottie") {
    const t = parseTarget(q.get("target") ?? "");
    if (t?.kind !== "shot") throw new HttpError(400, "Lottie needs a shot target");
    ({ data, warnings } = exportLottie(project, t.id));
    name = `${t.id}.lottie.json`;
  } else if (kind === "otio" || kind === "edl") {
    const t = parseTarget(q.get("target") ?? "");
    if (!t || t.kind === "shot") throw new HttpError(400, `${kind} needs a sequence or the edit`);
    ({ data, warnings } = kind === "otio" ? exportOtio(project, t) : exportEdl(project, t));
    name = `${t.kind === "edit" ? "edit" : t.id}.${kind}`;
    if (kind === "edl") type = "text/plain; charset=utf-8";
  } else if (kind === "notes") {
    const r = renderRow(app, q.get("render") ?? "");
    const info: Partial<RenderInfo> = JSON.parse(r.info ?? "{}");
    const notes = review.notes(pid, { renderId: r.id }).filter((n) => !n.parent_id);
    ({ data, warnings } = exportNotesOtio(`${r.target} v${r.version}`, info.frames ?? 0, fps(info.rate ?? [30, 1]), `video.mp4`, notes));
    name = `${r.target.replace(":", "-")}-v${r.version}-notes.otio`;
  } else throw new HttpError(400, "kind must be lottie, otio, edl or notes");
  const text = typeof data === "string" ? data : canonicalJson(data);
  c.res.writeHead(200, { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "x-cograph-warnings": encodeURIComponent(JSON.stringify(warnings)) });
  c.res.end(text);
}

/** The faces of a system font family. The renderer draws with these, and the browser loads them from here, so the preview draws the same faces as the render. */
function fontFaces(c: Ctx) {
  return systemFonts().get((c.url.searchParams.get("family") ?? "").toLowerCase()) ?? [];
}

export const projectRoutes: Route[] = [
  ["GET", "/api/projects", (c): ProjectInfo[] => {
    if (c.actor.kind === "agent") return [c.s.app.project(c.s.app.thread(c.actor.threadId!).project_id)];
    return c.s.app.projects();
  }],
  ["POST", "/api/projects", async (c) => {
    person(c.actor);
    const b = await json(c);
    if (!b.name || typeof b.name !== "string") throw new HttpError(400, "a project needs a name");
    return c.s.app.createProject(b.name.slice(0, 80), b.template === "demo" ? "demo" : "empty", c.actor);
  }],
  ["POST", "/api/projects/:p/archive", async (c): Promise<Ok> => {
    person(c.actor);
    const b = await json(c);
    c.s.app.archiveProject(c.params[0], b.archived !== false);
    return { ok: true };
  }],
  ["POST", "/api/projects/:p/goals", async (c): Promise<ProjectInfo> => {
    person(c.actor);
    const b = await json(c);
    if (typeof b.goals !== "string") throw new HttpError(400, "give the goals as text");
    return c.s.app.setGoals(c.params[0], b.goals.trim().slice(0, 4000), c.actor);
  }],
  ["DELETE", "/api/projects/:p", async (c): Promise<Ok> => { person(c.actor); await c.s.app.deleteProject(c.params[0]); return { ok: true }; }],
  ["GET", "/api/projects/:p", (c): ProjectDetail => {
    const p = c.s.app.project(c.params[0]);
    inProject(c.s.app, c.actor, p.id);
    return { ...p, threads: c.s.app.threads(p.id).map(publicThread) };
  }],
  ["GET", "/api/projects/:p/source", (c): ProjectSource => {
    const pid = c.params[0];
    inProject(c.s.app, c.actor, pid);
    const { project, problems } = c.s.app.source(pid, c.url.searchParams.get("thread"));
    return { project, problems: validateProject(project, problems), sha: null };
  }],
  ["GET", "/api/projects/:p/asset", asset],
  ["GET", "/api/projects/:p/files", files],
  ["POST", "/api/projects/:p/assets", upload],
  ["GET", "/api/projects/:p/assets", async (c) => {
    inProject(c.s.app, c.actor, c.params[0]);
    return assetExplorer(c.s.app, c.params[0]);
  }],
  ["POST", "/api/projects/:p/cleanup", cleanup],
  ["GET", "/api/assets/:h", (c) => {
    const h = decodeURIComponent(c.params[0]);
    if (!c.s.app.store.has(h)) throw new HttpError(404, "no such asset");
    return serveFile(c.req, c.res, c.s.app.store.pathOf(h), { cache: true });
  }],
  ["GET", "/api/fonts", (c): FontFace[] => fontFaces(c).map((f, i) => ({ i, weight: f.weight, italic: f.italic }))],
  ["GET", "/api/fonts/file", (c) => {
    const f = fontFaces(c)[Number(c.url.searchParams.get("i") ?? 0)];
    if (!f) throw new HttpError(404, "no such system font");
    return serveFile(c.req, c.res, f.path, { cache: true, type: /\.otf$/i.test(f.path) ? "font/otf" : "font/ttf" });
  }],
  ["GET", "/api/projects/:p/export", exportProject],
];
