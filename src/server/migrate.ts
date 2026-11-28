/**
 * Move a cograph server to a new machine or to a new data directory.
 *
 * A pack is one tar stream. It holds the data directory of the server, a
 * consistent copy of the database, and the Claude sessions of each thread and
 * each project agent. The unpack puts the data directory in its new place and
 * changes each absolute path that points into the old place: the rows of the
 * database, the asset links in the worktrees, the links between git and its
 * worktrees, and the session folders of Claude Code. A thread then resumes
 * its agent session on the new machine.
 *
 * The pack has this layout:
 *
 *   .migrate/manifest.json     the old data directory, the host and the time
 *   .migrate/cograph.sqlite    the database, from VACUUM INTO
 *   .migrate/claude/<folder>   a session folder of Claude Code for each path in the data directory
 *   <everything else>          the data directory, with no database and no caches
 */
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { git } from "./git.js";

export const PACK_VERSION = 1;
const META = ".migrate";

/** The top-level entries of the data directory that a pack does not hold. */
const SKIP = new Set([
  // The pack holds a consistent copy of the database instead.
  "cograph.sqlite", "cograph.sqlite-wal", "cograph.sqlite-shm",
  // The server writes client.json again at each start, with the address of the new machine.
  "client.json",
  // Scratch space.
  "tmp", "scout",
  // A library change is a worktree of the library in the cograph checkout of the old machine.
  "library",
]);

export interface PackManifest {
  version: number;
  home: string;
  host: string;
  created: string;
  claude: string[];
}

export interface UnpackResult {
  home: string;
  from: PackManifest;
  rows: number;
  links: number;
  worktrees: number;
  sessions: number;
  /** Where the old contents of the new data directory went, if it had any. */
  before: string | null;
}

/** The folder of Claude Code that holds the sessions of each working directory. */
export function claudeProjectsDir(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
}

/** The name of the session folder of Claude Code for a working directory. */
export function claudeFolderOf(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, "-");
}

/**
 * The session folders of each working directory in `home`: the folder of
 * `home` and the folders of the paths in `projects/`. A wider match would
 * also take the folders of a sibling such as `.cograph-dev`, because the
 * name of a folder has "-" in place of each "." and "/".
 */
function claudeFoldersOf(home: string, claudeDir: string): string[] {
  if (!existsSync(claudeDir)) return [];
  const prefix = claudeFolderOf(home);
  return readdirSync(claudeDir).filter((n) => n === prefix || n.startsWith(`${prefix}-projects-`)).sort();
}

/** Replace each `from` in `text` that is a whole path or the start of a path, so `/a/.cograph` does not match `/a/.cograph-dev`. */
export function replacePath(text: string, from: string, to: string): string {
  const re = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[/"'\\s]|$)`, "gm");
  return text.replace(re, () => to);
}

/** The open library changes. Their worktrees stay on the old machine. */
export function openLibraryChanges(home: string): string[] {
  const db = new DatabaseSync(join(home, "cograph.sqlite"), { readOnly: true });
  try {
    const has = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'library_changes'").get();
    if (!has) return [];
    return db.prepare("SELECT skill FROM library_changes WHERE status IN ('draft', 'submitted')").all().map((r) => String(r.skill));
  } finally {
    db.close();
  }
}

/** Write a pack of the data directory `home` to `out`. */
export async function pack(home: string, out: Writable, opts: { claudeDir?: string; signal?: AbortSignal } = {}): Promise<PackManifest> {
  home = resolve(home);
  if (!existsSync(join(home, "cograph.sqlite"))) throw new Error(`${home} is not a cograph data directory: it has no cograph.sqlite`);
  const claudeDir = opts.claudeDir ?? claudeProjectsDir();
  const stage = mkdtempSync(join(tmpdir(), "cograph-pack-"));
  try {
    const meta = join(stage, META);
    mkdirSync(join(meta, "claude"), { recursive: true });
    const db = new DatabaseSync(join(home, "cograph.sqlite"));
    try { db.exec(`VACUUM INTO '${join(meta, "cograph.sqlite").replaceAll("'", "''")}'`); } finally { db.close(); }
    const claude = claudeFoldersOf(home, claudeDir);
    for (const f of claude) cpSync(join(claudeDir, f), join(meta, "claude", f), { recursive: true, verbatimSymlinks: true });
    const manifest: PackManifest = { version: PACK_VERSION, home, host: hostname(), created: new Date().toISOString(), claude };
    writeFileSync(join(meta, "manifest.json"), JSON.stringify(manifest, null, 2));
    const entries = readdirSync(home).filter((n) => !SKIP.has(n) && n !== META);
    // On macOS, COPYFILE_DISABLE stops ._ files, and --no-xattrs stops a header that GNU tar warns about for each file.
    const mac = process.platform === "darwin" ? ["--no-xattrs"] : [];
    await runTar([...mac, "-cf", "-", "-C", stage, META, "-C", home, ...entries], { stdout: out, env: { COPYFILE_DISABLE: "1" }, signal: opts.signal });
    return manifest;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function runTar(args: string[], io: { stdin?: Readable; stdout?: Writable; env?: Record<string, string>; signal?: AbortSignal }): Promise<void> {
  return new Promise((resolve_, reject) => {
    const stdio = [io.stdin ? "pipe" : "ignore", io.stdout ? "pipe" : "ignore", "pipe"] as const;
    const tar = spawn("tar", args, { stdio: [...stdio], env: { ...process.env, ...io.env }, signal: io.signal });
    let err = "";
    tar.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
    if (io.stdout) tar.stdout!.pipe(io.stdout, { end: false });
    if (io.stdin) {
      // A tar that stops early closes its stdin. Its code says why, so the EPIPE of the next write is not news.
      tar.stdin!.on("error", () => {});
      io.stdin.pipe(tar.stdin!);
      io.stdin.on("error", (e) => { tar.kill(); reject(e); });
    }
    // An abort gives "error" before the output of tar has drained. Stop the output first, so the caller can end `io.stdout`.
    tar.on("error", (e) => { if (io.stdout) tar.stdout!.unpipe(io.stdout); reject(e); });
    tar.on("close", (code) => (code === 0 ? resolve_() : reject(new Error(`tar stopped with code ${code}: ${err.trim()}`))));
  });
}

/** True when the database in `home` holds a project or a thread. */
function hasWork(home: string): boolean {
  const f = join(home, "cograph.sqlite");
  if (!existsSync(f)) return existsSync(join(home, "projects")) && readdirSync(join(home, "projects")).length > 0;
  const db = new DatabaseSync(f, { readOnly: true });
  try {
    const n = (t: string) => {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) return 0;
      return Number(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()?.n ?? 0);
    };
    return n("projects") + n("threads") > 0;
  } finally {
    db.close();
  }
}

/** The address in client.json of `home` when a server answers there, or null. */
export async function serverAnswers(home: string): Promise<string | null> {
  const f = join(home, "client.json");
  if (!existsSync(f)) return null;
  let url: string;
  try { url = String((JSON.parse(readFileSync(f, "utf8")) as { url?: unknown }).url ?? ""); } catch { return null; }
  if (!url) return null;
  try {
    await fetch(`${url}/api/me`, { signal: AbortSignal.timeout(1500) });
    return url;
  } catch {
    return null;
  }
}

/** Change each text value of each table that holds the path `from`, or a path in it, to hold `to`. Returns the count of changed rows. */
function rewriteDb(file: string, from: string, to: string): number {
  const db = new DatabaseSync(file);
  try {
    let rows = 0;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => String(r.name));
    for (const t of tables) {
      for (const c of db.prepare(`PRAGMA table_info("${t}")`).all().map((r) => String(r.name))) {
        const inside = db.prepare(`UPDATE "${t}" SET "${c}" = replace("${c}", ?, ?) WHERE typeof("${c}") = 'text' AND instr("${c}", ?) > 0`).run(`${from}/`, `${to}/`, `${from}/`);
        const whole = db.prepare(`UPDATE "${t}" SET "${c}" = ? WHERE "${c}" = ?`).run(to, from);
        rows += Number(inside.changes) + Number(whole.changes);
      }
    }
    // The inventory of the old server machine is not the inventory of this one. The new server probes itself at its start.
    if (tables.includes("workers")) db.prepare("DELETE FROM workers WHERE id LIKE 'server:%'").run();
    return rows;
  } finally {
    db.close();
  }
}

/** Point each symbolic link under `root` that points into `from` into `to` instead. Returns the count of links. */
function relink(root: string, from: string, to: string): number {
  let n = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) {
        const target = readlinkSync(p);
        if (target !== from && !target.startsWith(`${from}/`)) continue;
        unlinkSync(p);
        symlinkSync(to + target.slice(from.length), p);
        n++;
      } else if (e.isDirectory() && e.name !== ".git" && !(dir === root && e.name === "store")) {
        walk(p);
      }
    }
  };
  walk(root);
  return n;
}

/** Replace `from` with `to` in a small text file of git, if it has `from`. */
function rewriteFile(file: string, from: string, to: string) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  const next = replacePath(text, from, to);
  if (next !== text) writeFileSync(file, next);
}

/**
 * Connect each project repository to its worktrees again, in both directions.
 * A worktree and its repository name each other by absolute path, in
 * <worktree>/.git and in .git/worktrees/<name>/gitdir. Returns the count of worktrees.
 */
async function repairWorktrees(home: string, from: string): Promise<number> {
  const projects = join(home, "projects");
  if (!existsSync(projects)) return 0;
  let n = 0;
  for (const id of readdirSync(projects)) {
    const repo = join(projects, id, "repo");
    if (!existsSync(join(repo, ".git"))) continue;
    const links = join(repo, ".git", "worktrees");
    if (existsSync(links)) for (const w of readdirSync(links)) rewriteFile(join(links, w, "gitdir"), from, home);
    const wdir = join(projects, id, "worktrees");
    const wts = existsSync(wdir) ? readdirSync(wdir).map((w) => join(wdir, w)).filter((w) => existsSync(join(w, ".git"))) : [];
    for (const w of wts) rewriteFile(join(w, ".git"), from, home);
    if (!wts.length) continue;
    const r = await git(repo, ["worktree", "repair", ...wts]);
    if (r.code !== 0) throw new Error(`git worktree repair failed in ${repo}: ${r.stderr.trim()}`);
    n += wts.length;
  }
  return n;
}

/** Put the session folders of the pack into the folder of Claude Code, under the names of the new paths. */
function placeSessions(meta: string, manifest: PackManifest, home: string, claudeDir: string): number {
  const oldPrefix = claudeFolderOf(manifest.home), newPrefix = claudeFolderOf(home);
  let n = 0;
  for (const f of manifest.claude) {
    const src = join(meta, "claude", f);
    if (!existsSync(src) || (f !== oldPrefix && !f.startsWith(`${oldPrefix}-projects-`))) continue;
    const dest = join(claudeDir, newPrefix + f.slice(oldPrefix.length));
    mkdirSync(dest, { recursive: true });
    // A session that is on this machine already stays as it is.
    cpSync(src, dest, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true });
    for (const e of readdirSync(dest, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      const p = join(e.parentPath, e.name);
      const text = readFileSync(p, "utf8");
      const next = replacePath(text, manifest.home, home);
      if (next !== text) writeFileSync(p, next);
    }
    n++;
  }
  return n;
}

/** Read and check the manifest of an unpacked pack. */
function readManifestOf(meta: string): PackManifest {
  const f = join(meta, "manifest.json");
  if (!existsSync(f)) throw new Error("this is not a cograph pack: it has no .migrate/manifest.json");
  const m = JSON.parse(readFileSync(f, "utf8")) as PackManifest;
  if (m.version !== PACK_VERSION) throw new Error(`this pack has version ${m.version}; this cograph reads version ${PACK_VERSION}`);
  return m;
}

/** Move the old contents of `home` out of the way. Returns where they went. */
function clearHome(home: string, force: boolean): string | null {
  if (!existsSync(home) || readdirSync(home).length === 0) return null;
  if (hasWork(home) && !force) throw new Error(`${home} holds projects or threads already. Use --force to move them to a backup folder and unpack.`);
  const before = `${home}.before-migrate-${Date.now()}`;
  renameSync(home, before);
  return before;
}

/** Change each path of the unpacked data directory `home` from the old place to the new one. */
async function fixPaths(home: string, manifest: PackManifest, claudeDir: string) {
  const hmeta = join(home, META);
  renameSync(join(hmeta, "cograph.sqlite"), join(home, "cograph.sqlite"));
  const moved = manifest.home !== home;
  const rows = moved ? rewriteDb(join(home, "cograph.sqlite"), manifest.home, home) : 0;
  const links = moved ? relink(home, manifest.home, home) : 0;
  const worktrees = await repairWorktrees(home, manifest.home);
  mkdirSync(claudeDir, { recursive: true });
  const sessions = placeSessions(hmeta, manifest, home, claudeDir);
  rmSync(hmeta, { recursive: true, force: true });
  return { rows, links, worktrees, sessions };
}

/**
 * Unpack a pack from `input` into the data directory `home`. Stop the server
 * of `home` first. The old contents of `home`, if any, go to a backup folder
 * next to it.
 */
export async function unpack(input: Readable, home: string, opts: { force?: boolean; claudeDir?: string } = {}): Promise<UnpackResult> {
  home = resolve(home);
  const claudeDir = opts.claudeDir ?? claudeProjectsDir();
  mkdirSync(dirname(home), { recursive: true });
  const incoming = mkdtempSync(join(dirname(home), `${basename(home)}.incoming-`));
  try {
    await runTar(["-xf", "-", "-C", incoming], { stdin: input });
    const manifest = readManifestOf(join(incoming, META));
    const before = clearHome(home, !!opts.force);
    renameSync(incoming, home);
    try {
      return { home, from: manifest, ...await fixPaths(home, manifest, claudeDir), before };
    } catch (e) {
      const backup = before ? ` The old contents of ${home} are in ${before}.` : "";
      throw new Error(`the unpack stopped after it put the data in ${home}, so some paths there are old: ${e instanceof Error ? e.message : String(e)}.${backup} Fix the cause, then unpack again with --force.`);
    }
  } finally {
    if (existsSync(incoming)) rmSync(incoming, { recursive: true, force: true });
  }
}
