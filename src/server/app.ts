/**
 * The cograph server state: the database, the asset store, the event hub,
 * and the operations on projects and threads.
 */
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Db, now, type Row } from "./db.js";
import { AssetStore, materialize } from "./store.js";
import { git, gitOk, authorEnv, safeRef } from "./git.js";
import { canonicalJson } from "../format/canonical.js";
import { formatProject, loadProject } from "../node/load.js";

export const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface Config {
  home: string;
  host: string;
  port: number;
  /** The model for thread agents. Null uses the default of Claude Code. */
  model: string | null;
  reviewerModel: string | null;
  claudePath: string | null;
  /** Start the automated reviewer after each full render. */
  autoReview: boolean;
  /** The number of rounds of automated notes before a person must look. */
  maxAutoRounds: number;
  /** Renders that run at the same time on the local worker. */
  renderSlots: number;
  /** Run the local render worker in the server process. */
  localWorker: boolean;
  /** Turn agents off, for tests and for a server with no Claude login. */
  agents: boolean;
}

export type Role = "owner" | "artist" | "reviewer";

/** A chip in the chat: a drawover, a card of the space, or a file. */
export interface Chip {
  kind: "drawover" | "item" | "file";
  id: string;
  label: string;
}

export interface Display {
  text: string;
  chips: Chip[];
}

export interface Actor {
  /** A person, or the agent of a thread. */
  kind: "person" | "agent";
  name: string;
  role: Role;
  userId?: string;
  threadId?: string;
}

export interface HubEvent {
  type: string;
  projectId?: string;
  threadId?: string;
  [k: string]: unknown;
}

export class Hub {
  private subs = new Set<(e: HubEvent) => void>();
  subscribe(f: (e: HubEvent) => void): () => void {
    this.subs.add(f);
    return () => this.subs.delete(f);
  }
  emit(e: HubEvent) {
    for (const f of this.subs) {
      try { f(e); } catch { /* a bad subscriber must not stop the others */ }
    }
  }
}

export function shortId(): string {
  return randomBytes(4).toString("hex");
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "x";
}

export type ThreadKind = "general" | "script" | "board" | "shot" | "sequence" | "sound" | "edit" | "merge";
export const THREAD_KINDS: ThreadKind[] = ["general", "script", "board", "shot", "sequence", "sound", "edit", "merge"];

export class App {
  readonly db: Db;
  readonly store: AssetStore;
  readonly hub = new Hub();
  /** Hooks that other modules set, so this module does not import them. */
  onThreadMessage: ((thread: Row, text: string, actor: Actor, images?: { path: string; mime: string }[], display?: Display) => void) | null = null;
  onThreadStop: ((threadId: string) => Promise<void>) | null = null;

  constructor(readonly config: Config) {
    mkdirSync(config.home, { recursive: true });
    this.db = new Db(join(config.home, "cograph.sqlite"));
    this.store = new AssetStore(join(config.home, "store"));
  }

  // ------------------------------------------------------------ users

  /** Make a user. Returns the login token; the server keeps only its hash. */
  addUser(name: string, role: Role): { id: string; token: string } {
    if (!/^[A-Za-z0-9_.-]{1,32}$/.test(name)) throw new Error("a user name may use only letters, digits, '.', '-' and '_' (up to 32)");
    if (this.db.get("SELECT id FROM users WHERE name = ?", name)) throw new Error(`the user "${name}" exists`);
    const id = randomUUID();
    const token = `cgu_${randomBytes(24).toString("hex")}`;
    this.db.insert("users", { id, name, role, token_hash: sha256(token), created: now() });
    return { id, token };
  }

  /** Give a user a new token. The old token stops working. */
  resetToken(name: string): string {
    const u = this.db.get("SELECT id FROM users WHERE name = ?", name);
    if (!u) throw new Error(`no user "${name}"`);
    const token = `cgu_${randomBytes(24).toString("hex")}`;
    this.db.update("users", u.id, { token_hash: sha256(token) });
    return token;
  }

  users(): Row[] {
    return this.db.all("SELECT id, name, role, created FROM users ORDER BY created");
  }

  /** The actor for a bearer token: a user token or a thread token. */
  actorFor(token: string | null): Actor | null {
    if (!token) return null;
    if (token.startsWith("cgu_")) {
      const u = this.db.get("SELECT * FROM users WHERE token_hash = ?", sha256(token));
      return u ? { kind: "person", name: u.name, role: u.role, userId: u.id } : null;
    }
    if (token.startsWith("cgt_")) {
      const t = this.db.get("SELECT id, title FROM threads WHERE token = ?", token);
      return t ? { kind: "agent", name: `agent:${t.id.slice(0, 8)}`, role: "artist", threadId: t.id } : null;
    }
    return null;
  }

  // ------------------------------------------------------------ projects

  projectDir(id: string): string {
    return join(this.config.home, "projects", id);
  }

  project(id: string): Row {
    const p = this.db.get("SELECT * FROM projects WHERE id = ?", id);
    if (!p) throw new HttpError(404, `no project "${id}"`);
    return p;
  }

  projects(): Row[] {
    return this.db.all("SELECT * FROM projects ORDER BY created");
  }

  /** Make a project: a git repository from a template, with the default skills. */
  async createProject(name: string, template: "empty" | "demo", actor: Actor): Promise<Row> {
    const id = `${slug(name)}-${shortId()}`;
    const dir = this.projectDir(id);
    const repo = join(dir, "repo");
    mkdirSync(repo, { recursive: true });
    await gitOk(repo, ["init", "-q", "-b", "main"]);
    cpSync(join(PKG_ROOT, "templates", "project"), repo, { recursive: true });
    if (template === "demo") cpSync(join(PKG_ROOT, "templates", "demo"), repo, { recursive: true });
    cpSync(join(PKG_ROOT, "templates", "skills"), join(repo, ".claude", "skills"), { recursive: true });
    cpSync(join(PKG_ROOT, "templates", "CLAUDE.md"), join(repo, "CLAUDE.md"));
    const pf = JSON.parse(readFileSync(join(repo, "cograph.json"), "utf8"));
    pf.name = name;
    writeFileSync(join(repo, "cograph.json"), canonicalJson(pf));
    formatProject(repo);
    await gitOk(repo, ["add", "-A"]);
    await gitOk(repo, ["commit", "-q", "-m", `Start the project "${name}"`], authorEnv(actor.name));
    const row = { id, name, repo, created: now(), created_by: actor.name };
    this.db.insert("projects", row);
    this.hub.emit({ type: "project", projectId: id });
    return row;
  }

  /** Archive a project, or bring it back. An archived project keeps its threads and its files. */
  archiveProject(id: string, archived: boolean): void {
    this.project(id);
    this.db.run("UPDATE projects SET archived = ? WHERE id = ?", archived ? 1 : 0, id);
    this.hub.emit({ type: "project", projectId: id });
  }

  async deleteProject(id: string): Promise<void> {
    const threads = this.db.all("SELECT id FROM threads WHERE project_id = ?", id);
    for (const t of threads) await this.onThreadStop?.(t.id);
    for (const table of ["threads", "renders", "notes", "approvals", "changes", "merges", "project_assets"]) this.db.run(`DELETE FROM ${table} WHERE project_id = ?`, id);
    for (const t of threads) this.db.run("DELETE FROM items WHERE thread_id = ?", t.id);
    this.db.run("DELETE FROM projects WHERE id = ?", id);
    rmSync(this.projectDir(id), { recursive: true, force: true });
    this.hub.emit({ type: "project", projectId: id, deleted: true });
  }

  /** Read the project source of a thread worktree, or of main. */
  source(projectId: string, threadId?: string | null) {
    const root = this.sourceRoot(projectId, threadId);
    return loadProject(root);
  }

  sourceRoot(projectId: string, threadId?: string | null): string {
    if (threadId) {
      const t = this.thread(threadId);
      if (t.project_id !== projectId) throw new HttpError(400, "the thread is not in the project");
      if (existsSync(t.worktree)) return t.worktree;
    }
    return this.project(projectId).repo;
  }

  // ------------------------------------------------------------ threads

  thread(id: string): Row {
    const t = this.db.get("SELECT * FROM threads WHERE id = ?", id);
    if (!t) throw new HttpError(404, `no thread "${id}"`);
    return t;
  }

  threads(projectId: string): Row[] {
    return this.db.all("SELECT * FROM threads WHERE project_id = ? ORDER BY created", projectId);
  }

  /**
   * Make a thread: a branch from `base`, a worktree for it, and the assets of
   * its manifest. The agent starts when the first message comes.
   */
  async createThread(projectId: string, opts: { title: string; kind?: ThreadKind; base?: string; target?: string | null; meta?: Record<string, unknown> }, actor: Actor): Promise<Row> {
    const p = this.project(projectId);
    const id = randomUUID();
    const branch = `cograph/${id.slice(0, 8)}`;
    const worktree = join(this.projectDir(projectId), "worktrees", id.slice(0, 8));
    let base: string;
    try { base = safeRef(opts.base ?? "main"); } catch (e: any) { throw new HttpError(400, e.message); }
    mkdirSync(dirname(worktree), { recursive: true });
    const baseSha = await gitOk(p.repo, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]).catch(() => { throw new HttpError(400, `no commit "${base}"`); });
    await gitOk(p.repo, ["worktree", "add", "-q", "-b", branch, worktree, baseSha]);
    mkdirSync(join(worktree, ".cograph"), { recursive: true });
    writeFileSync(join(worktree, ".cograph", ".gitignore"), "*\n");
    materialize(worktree, this.store);
    const row = {
      id, project_id: projectId, title: opts.title.slice(0, 120) || "untitled", kind: opts.kind ?? "general",
      branch, worktree, base: baseSha, status: "idle", state: "active",
      session_id: null, token: `cgt_${randomBytes(24).toString("hex")}`, target: opts.target ?? null, model: null,
      created_by: actor.name, created: now(), updated: now(), auto_rounds: 0, meta: JSON.stringify(opts.meta ?? {}),
    };
    this.db.insert("threads", row);
    this.addItem(id, "event", actor.name, { text: `${actor.name} started the thread on branch ${branch}`, event: "thread-start" });
    this.hub.emit({ type: "thread", projectId, threadId: id });
    return this.thread(id);
  }

  updateThread(id: string, fields: Row) {
    this.db.update("threads", id, { ...fields, updated: now() });
    const t = this.thread(id);
    this.hub.emit({ type: "thread", projectId: t.project_id, threadId: id });
  }

  /** Archive a thread: stop its agent and remove its worktree. The branch stays. */
  async archiveThread(id: string): Promise<void> {
    const t = this.thread(id);
    await this.onThreadStop?.(id);
    const p = this.project(t.project_id);
    if (existsSync(t.worktree)) await git(p.repo, ["worktree", "remove", "--force", t.worktree]);
    this.updateThread(id, { state: t.state === "merged" ? "merged" : "archived", status: "idle" });
  }

  // ------------------------------------------------------------ timeline

  addItem(threadId: string, kind: string, author: string | null, data: Record<string, unknown>, id: string = randomUUID()): Row {
    const seq = (this.db.get("SELECT MAX(seq) AS s FROM items WHERE thread_id = ?", threadId)?.s ?? 0) + 1;
    const row = { id, thread_id: threadId, seq, kind, author, data: JSON.stringify(data), created: now() };
    this.db.insert("items", row);
    const t = this.db.get("SELECT project_id FROM threads WHERE id = ?", threadId);
    this.hub.emit({ type: "item", projectId: t?.project_id, threadId, item: { ...row, data } });
    return row;
  }

  updateItem(id: string, data: Record<string, unknown>) {
    const row = this.db.get("SELECT * FROM items WHERE id = ?", id);
    if (!row) return;
    const merged = { ...JSON.parse(row.data), ...data };
    this.db.update("items", id, { data: JSON.stringify(merged) });
    const t = this.db.get("SELECT project_id FROM threads WHERE id = ?", row.thread_id);
    this.hub.emit({ type: "item", projectId: t?.project_id, threadId: row.thread_id, item: { ...row, data: merged } });
  }

  items(threadId: string, after = 0): Row[] {
    return this.db.all("SELECT * FROM items WHERE thread_id = ? AND seq > ? ORDER BY seq", threadId, after).map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }

  /**
   * Bring a settled or archived thread back to work: it is active again on
   * its branch. The worktree comes back if it was removed.
   */
  async reviveThread(id: string, actor: Actor): Promise<Row> {
    const t = this.thread(id);
    if (t.state !== "merged" && t.state !== "archived") return t;
    const p = this.project(t.project_id);
    if (!existsSync(t.worktree)) {
      await git(p.repo, ["worktree", "prune"]);
      await gitOk(p.repo, ["worktree", "add", "-q", t.worktree, t.branch]);
      mkdirSync(join(t.worktree, ".cograph"), { recursive: true });
      writeFileSync(join(t.worktree, ".cograph", ".gitignore"), "*\n");
      materialize(t.worktree, this.store);
    }
    this.updateThread(id, { state: "active" });
    this.addItem(id, "event", actor.name, { text: `${actor.name} revived the thread`, event: "revived" });
    return this.thread(id);
  }

  /** Send a message to the agent of a thread. */
  /**
   * Send a message to the agent of a thread. `display` is what the chat shows
   * when it differs from what the agent reads: the words of the person and a
   * chip for each drawover or card, not the JSON that the agent gets.
   */
  sendToThread(threadId: string, text: string, actor: Actor, images?: { path: string; mime: string }[], display?: Display) {
    const t = this.thread(threadId);
    if (t.state === "archived" || t.state === "merged") throw new HttpError(409, "the thread is closed");
    if (!this.onThreadMessage) throw new HttpError(503, "agents are off on this server");
    this.onThreadMessage(t, text, actor, images, display);
  }

  /** Files in the thread file store, for drops from people. */
  threadFilesDir(threadId: string): string {
    const t = this.thread(threadId);
    const d = join(t.worktree, ".cograph", "files");
    mkdirSync(d, { recursive: true });
    return d;
  }

  listDir(dir: string): string[] {
    return existsSync(dir) ? readdirSync(dir) : [];
  }
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
