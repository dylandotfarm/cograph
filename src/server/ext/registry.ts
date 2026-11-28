/**
 * The extensions of the server: where each one is, who sees it, and its
 * state as the API sends it.
 *
 * A user or fleet extension is a folder in <home>/extensions/<name>, with a
 * row in the table `extensions`. A project extension is a folder in
 * `extensions/` of a project: main has the extensions of the project, and
 * the worktree of a thread has the version of its branch. The key of an
 * extension names one of these places:
 *
 *   h.<name>                a user or fleet extension
 *   p.<project>.<name>      a project extension in main
 *   t.<thread>.<name>       a project extension in the worktree of a thread
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { App, Actor } from "../app.js";
import { HttpError } from "../app.js";
import { now, type ExtensionRow } from "../db.js";
import { checkAnswer } from "../../api/check.js";
import { API_VERSION, EXT_NAME_RE, ExtManifest, type ExtInfo, type ExtProblem, type ExtScope } from "../../api/extensions.js";

/** One place of an extension. */
export interface ExtLoc {
  key: string;
  name: string;
  scope: ExtScope;
  dir: string;
  /** The project of a project extension. */
  projectId: string | null;
  /** The thread of a project extension in a worktree. */
  threadId: string | null;
  row: ExtensionRow | null;
}

/** The folder of the user and fleet extensions. */
export function homeExtDir(app: App): string {
  const d = join(app.config.home, "extensions");
  mkdirSync(d, { recursive: true });
  return d;
}

export function isExtName(name: string): boolean {
  return EXT_NAME_RE.test(name);
}

function homeLoc(app: App, row: ExtensionRow): ExtLoc {
  return { key: `h.${row.name}`, name: row.name, scope: row.scope, dir: join(homeExtDir(app), row.name), projectId: null, threadId: null, row };
}

/** The project extensions in a source folder: main of a project, or the worktree of a thread. */
function projectLocs(root: string, projectId: string, threadId: string | null): ExtLoc[] {
  const d = join(root, "extensions");
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((n) => isExtName(n) && statSync(join(d, n)).isDirectory()).sort().map((name) => ({
    key: threadId ? `t.${threadId}.${name}` : `p.${projectId}.${name}`, name, scope: "project" as const, dir: join(d, name), projectId, threadId, row: null,
  }));
}

/** The place that a key names. */
export function locate(app: App, key: string): ExtLoc {
  const m = /^(h|p|t)\.(?:([^.]+)\.)?([a-z0-9-]+)$/.exec(key);
  if (!m) throw new HttpError(400, `"${key}" is not the key of an extension`);
  const [, kind, where, name] = m;
  if (kind === "h") {
    const row = app.db.get<ExtensionRow>("SELECT * FROM extensions WHERE name = ?", name);
    if (!row) throw new HttpError(404, `no extension "${name}"`);
    return homeLoc(app, row);
  }
  if (!where) throw new HttpError(400, `"${key}" names no project or thread`);
  const root = kind === "p" ? app.project(where).repo : app.thread(where).worktree;
  const projectId = kind === "p" ? where : app.thread(where).project_id;
  const loc = projectLocs(root, projectId, kind === "t" ? where : null).find((l) => l.name === name);
  if (!loc) throw new HttpError(404, `no extension "${name}" in ${kind === "p" ? "main of the project" : "the worktree of the thread"}`);
  return loc;
}

/** The user extensions that a person sees: the extensions that the person owns, and the extensions shared with the person. */
function seesRow(app: App, row: ExtensionRow, userId: string | null): boolean {
  if (row.scope === "fleet") return true;
  if (!userId) return false;
  return row.owner_id === userId || !!app.db.get("SELECT name FROM extension_users WHERE name = ? AND user_id = ?", row.name, userId);
}

/** The person for whom an actor acts. The agent of a thread acts for the person who made the thread. */
export function personOf(app: App, actor: Actor): string | null {
  if (actor.userId) return actor.userId;
  if (actor.kind === "agent" && actor.threadId) {
    const by = app.thread(actor.threadId).created_by;
    return app.db.get<{ id: string }>("SELECT id FROM users WHERE name = ?", by ?? "")?.id ?? null;
  }
  return null;
}

/** The extensions that a person sees in a view: the user and fleet extensions, then the extensions of the project (of the thread when one is open). */
export function visibleLocs(app: App, userId: string | null, projectId: string | null, threadId: string | null): ExtLoc[] {
  const home = app.db.all<ExtensionRow>("SELECT * FROM extensions ORDER BY name").filter((r) => seesRow(app, r, userId)).map((r) => homeLoc(app, r));
  if (!projectId) return home;
  const t = threadId ? app.thread(threadId) : null;
  if (t && t.project_id !== projectId) throw new HttpError(400, "the thread is not in the project");
  const own = t && existsSync(t.worktree) ? projectLocs(t.worktree, projectId, t.id) : projectLocs(app.project(projectId).repo, projectId, null);
  return [...home, ...own];
}

/** Each extension of the server: each user and fleet extension, and the extensions of main of each project. */
export function allLocs(app: App): ExtLoc[] {
  const home = app.db.all<ExtensionRow>("SELECT * FROM extensions ORDER BY name").map((r) => homeLoc(app, r));
  return [...home, ...app.projects().flatMap((p) => projectLocs(p.repo, p.id, null))];
}

/** A hash of the path, the size and the time of each file. It changes when a file changes. */
export function folderVersion(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      const st = statSync(p);
      h.update(`${relative(dir, p)}:${st.size}:${st.mtimeMs}\n`);
    }
  };
  walk(dir);
  return h.digest("hex").slice(0, 12);
}

/** The manifest of a folder, and the problems that a quick read finds. `cograph ext check` finds more (check.ts). */
export function readExtManifest(dir: string, name: string): { manifest: ExtManifest | null; problems: ExtProblem[] } {
  const file = join(dir, "extension.json");
  const err = (message: string, f = "extension.json"): ExtProblem => ({ level: "error", file: f, message });
  if (!existsSync(file)) return { manifest: null, problems: [err("the folder has no extension.json")] };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch (e) { return { manifest: null, problems: [err(`not JSON: ${e instanceof Error ? e.message : String(e)}`)] }; }
  const r = checkAnswer(ExtManifest, raw);
  if (!r.ok) return { manifest: null, problems: [err(r.problem)] };
  const m = r.data;
  const problems: ExtProblem[] = [];
  if (m.name !== name) problems.push(err(`the name is "${m.name}"; it must be the name of the folder, "${name}"`));
  if (m.apiVersion !== API_VERSION) problems.push(err(`the extension is for API version ${m.apiVersion}; this cograph gives version ${API_VERSION}`));
  for (const p of m.panels ?? []) {
    if (!existsSync(join(dir, p.entry))) problems.push(err(`the panel "${p.id}" has no file ${p.entry}`, p.entry));
  }
  return { manifest: m, problems };
}

function nameOf(app: App, userId: string): string {
  return app.db.get<{ name: string }>("SELECT name FROM users WHERE id = ?", userId)?.name ?? "?";
}

/** The secret of the addresses of panel files. It is made at the first use, and kept. */
function capSecret(app: App): string {
  const row = app.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ext_secret'");
  if (row) return row.value;
  const v = randomBytes(24).toString("hex");
  app.db.run("INSERT INTO settings (key, value) VALUES ('ext_secret', ?)", v);
  return v;
}

/** The capability in the address of the files of an extension: the key and a signature of it. */
export function capFor(app: App, key: string): string {
  return `${key}~${createHmac("sha256", capSecret(app)).update(key).digest("hex").slice(0, 20)}`;
}

/** The key of a capability, or an error when its signature is wrong. */
export function keyOfCap(app: App, cap: string): string {
  const key = cap.split("~")[0];
  if (capFor(app, key) !== cap) throw new HttpError(404, "no such extension file");
  return key;
}

/** An extension as the API sends it. */
export function extInfo(app: App, loc: ExtLoc): ExtInfo {
  const { manifest, problems } = readExtManifest(loc.dir, loc.name);
  const users = loc.row ? app.db.all<{ user_id: string }>("SELECT user_id FROM extension_users WHERE name = ?", loc.name).map((u) => nameOf(app, u.user_id)) : [];
  return {
    key: loc.key, name: loc.name, title: manifest?.title ?? loc.name, description: manifest?.description ?? "",
    scope: loc.scope, owner: loc.row ? nameOf(app, loc.row.owner_id) : null, users, dir: loc.dir,
    version: folderVersion(loc.dir), ok: !!manifest && !problems.some((p) => p.level === "error"), problems, manifest,
    base: `/ext/${capFor(app, loc.key)}/`,
  };
}

/** The id of a client from its name. */
export function userByName(app: App, name: string): string {
  const u = app.db.get<{ id: string }>("SELECT id FROM users WHERE name = ?", name.trim());
  if (!u) throw new HttpError(404, `no client "${name}" in the fleet`);
  return u.id;
}

/** Share a user extension with one more person. */
export function shareExt(app: App, name: string, userName: string): ExtLoc {
  const loc = locate(app, `h.${name}`);
  const uid = userByName(app, userName);
  if (uid !== loc.row!.owner_id) app.db.run("INSERT OR IGNORE INTO extension_users (name, user_id) VALUES (?, ?)", name, uid);
  touch(app, name);
  return loc;
}

/** Stop the share of a user extension with one person. */
export function unshareExt(app: App, name: string, userName: string): ExtLoc {
  const loc = locate(app, `h.${name}`);
  app.db.run("DELETE FROM extension_users WHERE name = ? AND user_id = ?", name, userByName(app, userName));
  touch(app, name);
  return loc;
}

/** Make a user extension a fleet extension, or the reverse. */
export function setExtScope(app: App, name: string, scope: "user" | "fleet"): ExtLoc {
  locate(app, `h.${name}`);
  app.db.run("UPDATE extensions SET scope = ? WHERE name = ?", scope, name);
  touch(app, name);
  return locate(app, `h.${name}`);
}

/** Record a change of a user or fleet extension, and tell the clients. */
export function touch(app: App, name: string) {
  app.db.run("UPDATE extensions SET updated = ? WHERE name = ?", now(), name);
  app.hub.emit({ type: "extensions", name });
}

// ------------------------------------------------------------ themes

/** The theme that a person uses: the key of an extension with a theme, or null. */
export function themeOf(app: App, userId: string): string | null {
  return app.db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", `theme:${userId}`)?.value ?? null;
}

/** Use the theme of an extension, or the colors of cograph (null). A project theme is kept by its name, so it is the same theme in main and in each thread. */
export function setTheme(app: App, userId: string, key: string | null) {
  if (key === null) {
    app.db.run("DELETE FROM settings WHERE key = ?", `theme:${userId}`);
  } else {
    const loc = locate(app, key);
    if (!readExtManifest(loc.dir, loc.name).manifest?.theme) throw new HttpError(400, `the extension "${loc.name}" has no theme`);
    const value = loc.scope === "project" ? `project.${loc.name}` : loc.key;
    app.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", `theme:${userId}`, value);
  }
  app.hub.emit({ type: "extensions" });
}

/** The folders of the skills of the extensions that an actor sees. The agent of a thread sees the extensions of its worktree. */
export function extSkillDirs(app: App, actor: Actor, projectId: string | null): string[] {
  const t = actor.kind === "agent" && actor.threadId ? app.thread(actor.threadId) : null;
  const locs = visibleLocs(app, personOf(app, actor), t?.project_id ?? projectId, t?.id ?? null);
  return locs.flatMap((l) => {
    const m = readExtManifest(l.dir, l.name).manifest;
    return m?.skills ? [join(l.dir, m.skills)] : [];
  });
}
