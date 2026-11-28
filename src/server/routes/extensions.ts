/**
 * The routes of extensions: the list for a view, the catalog of the server,
 * a new extension, the check, the share and the scope, the actions, the log,
 * the data of each person, the theme of a person, and the files that a panel
 * writes in a thread.
 *
 * The fleet trusts each of its people, so each person and each agent can
 * call each route. A user extension is in the list of its owner and of the
 * people it is shared with; the catalog lists all of them, so an agent can
 * find an extension that another person made.
 */
import { existsSync } from "node:fs";
import { HttpError } from "../app.js";
import type { ExtCatalog, ExtChecked, ExtInfo, ExtList, ExtLogLine, ExtRun, NewExt } from "../../api/extensions.js";
import { API_VERSION } from "../../api/extensions.js";
import type { Change, Ok } from "../../api/types.js";
import { allLocs, extInfo, locate, personOf, setExtScope, setTheme, shareExt, themeOf, unshareExt, visibleLocs } from "../ext/registry.js";
import { deleteExt, newExt } from "../ext/create.js";
import { runCheck } from "../ext/check.js";
import { runAction, runDir } from "../ext/actions.js";
import { addLog, readLog } from "../ext/logs.js";
import { writeThreadFile } from "../ext/write.js";
import { watchProject } from "../ext/serve.js";
import { bearer, inside, json, optString, serveFile, type Ctx, type Route } from "./common.js";

/** The project and the thread of a request: from the query, or the thread of an agent. */
function viewOf(c: Ctx): { projectId: string | null; threadId: string | null } {
  if (c.actor.kind === "agent" && c.actor.threadId) return { projectId: c.s.app.thread(c.actor.threadId).project_id, threadId: c.actor.threadId };
  const threadId = c.url.searchParams.get("thread") || null;
  const projectId = c.url.searchParams.get("project") || (threadId ? c.s.app.thread(threadId).project_id : null);
  return { projectId, threadId };
}

/** The theme of a person: the key of an extension of the list that has a theme, or null. */
function themeKey(c: Ctx, list: ExtInfo[]): string | null {
  const uid = personOf(c.s.app, c.actor);
  const pref = uid ? themeOf(c.s.app, uid) : null;
  if (!pref) return null;
  const hit = pref.startsWith("project.") ? list.find((e) => e.scope === "project" && e.name === pref.slice(8)) : list.find((e) => e.key === pref);
  return hit?.ok && hit.manifest?.theme ? hit.key : null;
}

function list(c: Ctx): ExtList {
  const { projectId, threadId } = viewOf(c);
  if (projectId) {
    const t = threadId ? c.s.app.thread(threadId) : null;
    watchProject(c.s.app, t && existsSync(t.worktree) ? t.worktree : c.s.app.project(projectId).repo, projectId, t?.id ?? null);
  }
  const exts = visibleLocs(c.s.app, personOf(c.s.app, c.actor), projectId, threadId).map((l) => extInfo(c.s.app, l));
  return { extensions: exts, theme: themeKey(c, exts), apiVersion: API_VERSION };
}

async function create(c: Ctx): Promise<NewExt> {
  const b = await json(c);
  const scope = b.scope;
  if (scope !== "user" && scope !== "fleet" && scope !== "project") throw new HttpError(400, "say the scope: user (you, and the people you share it with), fleet (each person) or project (the people of the project, through a thread)");
  const { loc, existed } = newExt(c.s.app, c.actor, {
    name: String(b.name ?? "").trim(), scope, title: optString(b.title), description: optString(b.description), threadId: optString(b.thread),
  });
  return { ext: extInfo(c.s.app, loc), existed };
}

async function check(c: Ctx): Promise<ExtChecked> {
  const loc = locate(c.s.app, c.params[0]);
  const r = await runCheck(c.s.app, loc, c.actor.name);
  return { ...r, ext: extInfo(c.s.app, loc) };
}

/** A user or fleet extension, from a key of the path. A project extension changes its people with the project. */
function homeName(c: Ctx): string {
  const loc = locate(c.s.app, c.params[0]);
  if (loc.scope === "project") throw new HttpError(400, "a project extension belongs to the people of the project; it has no owner and no share list");
  return loc.name;
}

async function share(c: Ctx, add: boolean): Promise<ExtInfo> {
  const user = optString((await json(c)).user);
  if (!user) throw new HttpError(400, "name the client: give user");
  const loc = add ? shareExt(c.s.app, homeName(c), user) : unshareExt(c.s.app, homeName(c), user);
  return extInfo(c.s.app, loc);
}

async function scope(c: Ctx): Promise<ExtInfo> {
  const s = (await json(c)).scope;
  if (s !== "user" && s !== "fleet") throw new HttpError(400, "the scope is user or fleet; a project extension is made in a thread");
  return extInfo(c.s.app, setExtScope(c.s.app, homeName(c), s));
}

async function action(c: Ctx): Promise<ExtRun> {
  const loc = locate(c.s.app, c.params[0]);
  const b = await json(c);
  const view = viewOf(c);
  const threadId = optString(b.thread) ?? view.threadId ?? loc.threadId;
  const projectId = optString(b.project) ?? view.projectId ?? loc.projectId ?? (threadId ? c.s.app.thread(threadId).project_id : null);
  return runAction(c.s.app, loc, c.params[1], b.input, { projectId, threadId, token: bearer(c.req, c.url) ?? "" }, c.actor);
}

function runFile(c: Ctx) {
  if (!/^[0-9a-f-]{36}$/.test(c.params[0])) throw new HttpError(404, "no such run");
  const dir = runDir(c.s.app, c.params[0]);
  if (!existsSync(dir)) throw new HttpError(404, "no such run");
  return serveFile(c.req, c.res, inside(dir, c.params[1]), { download: c.url.searchParams.get("download") ? c.params[1] : undefined });
}

async function log(c: Ctx): Promise<Ok> {
  const loc = locate(c.s.app, c.params[0]);
  const b = await json(c);
  const lines = Array.isArray(b.lines) ? b.lines : [b];
  for (const l of lines.slice(0, 50)) {
    if (typeof l !== "object" || l === null) continue;
    const r = l as Record<string, unknown>;
    const level = r.level === "error" || r.level === "warn" ? r.level : "info";
    addLog(loc, { level, from: optString(r.from) ?? "panel", by: c.actor.name, text: String(r.text ?? "") });
  }
  return { ok: true };
}

/** The data of one extension for one person: a JSON value, for the settings and the presets of a panel. */
function dataKey(c: Ctx): string {
  const loc = locate(c.s.app, c.params[0]);
  const who = personOf(c.s.app, c.actor) ?? c.actor.name;
  return `extdata:${loc.projectId ? `p.${loc.projectId}.${loc.name}` : loc.key}:${who}`;
}

function readData(c: Ctx): { value: unknown } {
  const row = c.s.app.db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", dataKey(c));
  return { value: row ? JSON.parse(row.value) : null };
}

async function writeData(c: Ctx): Promise<Ok> {
  const text = JSON.stringify((await json(c)).value ?? null);
  if (text.length > 1024 * 1024) throw new HttpError(413, "the data of an extension is at most 1 MB");
  c.s.app.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", dataKey(c), text);
  return { ok: true };
}

async function theme(c: Ctx): Promise<Ok> {
  const uid = personOf(c.s.app, c.actor);
  if (!uid) throw new HttpError(400, "only a person has a theme");
  const key = (await json(c)).key;
  setTheme(c.s.app, uid, typeof key === "string" && key ? key : null);
  return { ok: true };
}

async function writeFile(c: Ctx): Promise<{ path: string; change: Change | null }> {
  const t = c.s.app.thread(c.params[0]);
  if (c.actor.kind === "agent" && c.actor.threadId !== t.id) throw new HttpError(403, "an agent may write only in its own thread");
  const b = await json(c);
  const path = optString(b.path);
  if (!path || typeof b.text !== "string") throw new HttpError(400, "give path and text");
  return writeThreadFile(c.s.app, t.id, c.actor, path, b.text, optString(b.message));
}

export const extensionRoutes: Route[] = [
  ["GET", "/api/extensions", list],
  ["GET", "/api/extensions/all", (c): ExtCatalog => ({ extensions: allLocs(c.s.app).map((l) => extInfo(c.s.app, l)) })],
  ["POST", "/api/extensions/new", create],
  ["GET", "/api/extensions/:key", (c): ExtInfo => extInfo(c.s.app, locate(c.s.app, c.params[0]))],
  ["DELETE", "/api/extensions/:key", (c): Ok => { deleteExt(c.s.app, c.actor, homeName(c)); return { ok: true }; }],
  ["POST", "/api/extensions/:key/check", check],
  ["POST", "/api/extensions/:key/share", (c) => share(c, true)],
  ["POST", "/api/extensions/:key/unshare", (c) => share(c, false)],
  ["POST", "/api/extensions/:key/scope", scope],
  ["POST", "/api/extensions/:key/actions/:action", action],
  ["GET", "/api/extensions/:key/log", (c): ExtLogLine[] => readLog(locate(c.s.app, c.params[0]), Number(c.url.searchParams.get("last") ?? 50))],
  ["POST", "/api/extensions/:key/log", log],
  ["GET", "/api/extensions/:key/data", readData],
  ["POST", "/api/extensions/:key/data", writeData],
  ["GET", "/api/extension-runs/:run/(.+)", runFile],
  ["POST", "/api/me/theme", theme],
  ["POST", "/api/threads/:t/files", writeFile],
];
