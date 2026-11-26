/**
 * The cograph server state: the database, the asset store, the event hub,
 * and the operations on projects and threads.
 */
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Db, now, type Fields, type ProjectRow, type ThreadRow, type UserRow, type ItemRow } from "./db.js";
import { AssetStore, materialize } from "./store.js";
import { git, gitOk, authorEnv, safeRef } from "./git.js";
import { countBehind } from "./behind.js";
import { canonicalJson } from "../format/canonical.js";
import { formatProject, loadProject } from "../node/load.js";
import type { Actor, Chip, Client, HubEvent, Item, ItemData, ItemKind, Joined, Thread, ThreadKind } from "../api/types.js";
import { errorMessage } from "../node/errors.js";

export type { Actor, Chip, HubEvent, ThreadKind };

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
  /** The folder of the skill library that `cograph skills` reads. */
  library: string;
}

const NAME_RE = /^[A-Za-z0-9_.-]{1,32}$/;
/** The names that the server writes as the author of its own rows. A client cannot take one. */
const RESERVED = new Set(["agent", "reviewer", "cograph", "system"]);

/** A name from a host name: its first label, with only the letters that a name may use. */
export function cleanName(s: string): string {
  return s.split(".")[0].replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
}

/** Each column that holds the name of a person as the author of a row. */
const AUTHOR_COLUMNS: [string, string][] = [
  ["items", "author"], ["notes", "author"], ["approvals", "author"], ["changes", "author"],
  ["merges", "approved_by"], ["threads", "created_by"], ["space_items", "created_by"],
  ["assets", "supplied_by"], ["renders", "requested_by"], ["projects", "created_by"],
];

export interface Display {
  text: string;
  chips: Chip[];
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

/** A thread as the API sends it: with its meta parsed, and without its token. */
export function publicThread(t: ThreadRow): Thread {
  const { token: _token, ...rest } = t;
  return { ...rest, meta: JSON.parse(t.meta ?? "{}") };
}

export const THREAD_KINDS: ThreadKind[] = ["general", "script", "board", "shot", "sequence", "sound", "edit", "merge", "skill"];

export class App {
  readonly db: Db;
  readonly store: AssetStore;
  readonly hub = new Hub();
  /** Hooks that other modules set, so this module does not import them. */
  onThreadMessage: ((thread: ThreadRow, text: string, actor: Actor, images?: { path: string; mime: string }[], display?: Display) => void) | null = null;
  onThreadStop: ((threadId: string) => Promise<void>) | null = null;
  /** Stop the project agent of a project that goes away. */
  onProjectStop: ((projectId: string) => Promise<void>) | null = null;
  /** The threads whose agent asked a person a question in the turn that runs now. The turn ends with the status "question". */
  readonly asked = new Set<string>();

  constructor(readonly config: Config) {
    mkdirSync(config.home, { recursive: true });
    this.db = new Db(join(config.home, "cograph.sqlite"));
    this.store = new AssetStore(join(config.home, "store"));
  }

  // ------------------------------------------------------------ clients

  /*
   * A client is a machine that joined the fleet: a browser, a terminal or a
   * render worker. Its host name identifies it. Each client has a name that a
   * person can change; the rows of its work show the name. A client can have
   * more than one login token, one for each browser or terminal on the host.
   * There are no roles: each client of the fleet can do all the work.
   */

  /** The client for a host. A new host gets a new client, with the host name as its name. */
  clientFor(host: string, name?: string): Client {
    const h = cleanName(host) || "client";
    const known = this.db.get<Client>("SELECT id, name, host, created FROM users WHERE host = ?", h);
    if (known) return known;
    let n = cleanName(name ?? "") || h;
    for (let i = 2; RESERVED.has(n) || this.db.get("SELECT id FROM users WHERE name = ?", n); i++) n = `${(cleanName(name ?? "") || h).slice(0, 28)}-${i}`;
    const id = randomUUID();
    // The role column is from an older version. Each client is an owner.
    this.db.insert("users", { id, name: n, role: "owner", host: h, token_hash: sha256(randomBytes(24).toString("hex")), created: now() });
    this.hub.emit({ type: "clients" });
    return this.db.get<Client>("SELECT id, name, host, created FROM users WHERE id = ?", id)!;
  }

  /** Make a login token for a client. The server keeps only its hash. */
  login(userId: string): string {
    const token = `cgu_${randomBytes(24).toString("hex")}`;
    this.db.insert("logins", { token_hash: sha256(token), user_id: userId, created: now() });
    return token;
  }

  /** A host joins the fleet: its client, and a new login token for it. */
  join(host: string, name?: string): Joined {
    const c = this.clientFor(host, name);
    return { id: c.id, name: c.name, token: this.login(c.id) };
  }

  /**
   * Give a client a new name. The rows that show the old name as their author
   * change too, so the past work shows the new name. Git commits keep the
   * name that they had.
   */
  renameClient(id: string, name: string): Client {
    const u = this.db.get<UserRow>("SELECT * FROM users WHERE id = ?", id);
    if (!u) throw new HttpError(404, "no such client");
    if (!NAME_RE.test(name)) throw new HttpError(400, "a name may use only letters, digits, '.', '-' and '_' (up to 32)");
    if (RESERVED.has(name)) throw new HttpError(400, `the name "${name}" is for the server`);
    if (name === u.name) return u;
    if (this.db.get("SELECT id FROM users WHERE name = ?", name)) throw new HttpError(409, `the name "${name}" is in use`);
    const old = u.name;
    this.db.raw.exec("BEGIN");
    try {
      this.db.run("UPDATE users SET name = ? WHERE id = ?", name, id);
      this.db.run("UPDATE project_messages SET author = ? WHERE author = ? AND kind = 'user'", name, old);
      for (const [table, col] of AUTHOR_COLUMNS) this.db.run(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, name, old);
      // An event row says what a person did, in words that start with the name.
      for (const it of this.db.all<Pick<ItemRow, "id" | "data">>("SELECT id, data FROM items WHERE kind = 'event' AND author = ?", name)) {
        const d = JSON.parse(it.data);
        if (typeof d.text === "string" && d.text.startsWith(`${old} `)) {
          d.text = name + d.text.slice(old.length);
          this.db.update("items", it.id, { data: JSON.stringify(d) });
        }
      }
      this.db.raw.exec("COMMIT");
    } catch (e) {
      this.db.raw.exec("ROLLBACK");
      throw e;
    }
    this.hub.emit({ type: "rename", from: old, to: name });
    return this.db.get<Client>("SELECT id, name, host, created FROM users WHERE id = ?", id)!;
  }

  users(): Client[] {
    return this.db.all<Client>("SELECT id, name, host, created FROM users ORDER BY created");
  }

  /** The actor for a bearer token: a login token of a client, or a thread token. */
  actorFor(token: string | null): Actor | null {
    if (!token) return null;
    if (token.startsWith("cgu_")) {
      const h = sha256(token);
      const u = this.db.get<UserRow>("SELECT u.* FROM logins l JOIN users u ON u.id = l.user_id WHERE l.token_hash = ?", h)
        ?? this.db.get<UserRow>("SELECT * FROM users WHERE token_hash = ?", h);
      return u ? { kind: "person", name: u.name, userId: u.id } : null;
    }
    if (token.startsWith("cgt_")) {
      const t = this.db.get<Pick<ThreadRow, "id" | "title">>("SELECT id, title FROM threads WHERE token = ?", token);
      return t ? { kind: "agent", name: `agent:${t.id.slice(0, 8)}`, threadId: t.id } : null;
    }
    return null;
  }

  // ------------------------------------------------------------ projects

  projectDir(id: string): string {
    return join(this.config.home, "projects", id);
  }

  project(id: string): ProjectRow {
    const p = this.db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
    if (!p) throw new HttpError(404, `no project "${id}"`);
    return p;
  }

  projects(): ProjectRow[] {
    return this.db.all<ProjectRow>("SELECT * FROM projects ORDER BY created");
  }

  /** Make a project: a git repository from a template, with the default skills. */
  async createProject(name: string, template: "empty" | "demo", actor: Actor): Promise<ProjectRow> {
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
    return this.project(id);
  }

  /** Archive a project, or bring it back. An archived project keeps its threads and its files. */
  archiveProject(id: string, archived: boolean): void {
    this.project(id);
    this.db.run("UPDATE projects SET archived = ? WHERE id = ?", archived ? 1 : 0, id);
    this.hub.emit({ type: "project", projectId: id });
  }

  /** Write the goals of a project. */
  setGoals(id: string, goals: string, actor: Actor): ProjectRow {
    this.project(id);
    this.db.run("UPDATE projects SET goals = ?, goals_by = ?, goals_updated = ? WHERE id = ?", goals, actor.name, now(), id);
    this.hub.emit({ type: "project", projectId: id });
    return this.project(id);
  }

  async deleteProject(id: string): Promise<void> {
    await this.onProjectStop?.(id);
    const threads = this.db.all<{ id: string }>("SELECT id FROM threads WHERE project_id = ?", id);
    for (const t of threads) await this.onThreadStop?.(t.id);
    for (const table of ["threads", "renders", "notes", "approvals", "changes", "merges", "artifacts", "project_assets", "project_messages"]) this.db.run(`DELETE FROM ${table} WHERE project_id = ?`, id);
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

  thread(id: string): ThreadRow {
    const t = this.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", id);
    if (!t) throw new HttpError(404, `no thread "${id}"`);
    return t;
  }

  threads(projectId: string): ThreadRow[] {
    return this.db.all<ThreadRow>("SELECT * FROM threads WHERE project_id = ? ORDER BY created", projectId);
  }

  /**
   * Make a thread: a branch from `base`, a worktree for it, and the assets of
   * its manifest. The agent starts when the first message comes.
   */
  async createThread(projectId: string, opts: { title: string; kind?: ThreadKind; base?: string; target?: string | null; meta?: Record<string, unknown> }, actor: Actor): Promise<ThreadRow> {
    const p = this.project(projectId);
    const id = randomUUID();
    const branch = `cograph/${id.slice(0, 8)}`;
    const worktree = join(this.projectDir(projectId), "worktrees", id.slice(0, 8));
    let base: string;
    try { base = safeRef(opts.base ?? "main"); } catch (e) { throw new HttpError(400, errorMessage(e)); }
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
      created_by: actor.name, created: now(), updated: now(), auto_rounds: 0, behind: 0, meta: JSON.stringify(opts.meta ?? {}),
    };
    this.db.insert("threads", row);
    this.addItem(id, "event", actor.name, { text: `${actor.name} started the thread on branch ${branch}`, event: "thread-start" });
    this.hub.emit({ type: "thread", projectId, threadId: id });
    await countBehind(this, projectId);
    return this.thread(id);
  }

  updateThread(id: string, fields: Fields) {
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

  addItem<K extends ItemKind>(threadId: string, kind: K, author: string | null, data: ItemData<K>, id: string = randomUUID()): ItemRow {
    const seq = (this.db.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM items WHERE thread_id = ?", threadId)?.s ?? 0) + 1;
    const row = { id, thread_id: threadId, seq, kind, author, data: JSON.stringify(data), created: now() };
    this.db.insert("items", row);
    const t = this.db.get<{ project_id: string }>("SELECT project_id FROM threads WHERE id = ?", threadId);
    this.hub.emit({ type: "item", projectId: t?.project_id, threadId, item: { ...row, data } as Item });
    return row;
  }

  updateItem(id: string, data: Partial<ItemData>) {
    const row = this.db.get<ItemRow>("SELECT * FROM items WHERE id = ?", id);
    if (!row) return;
    const merged = { ...JSON.parse(row.data), ...data };
    this.db.update("items", id, { data: JSON.stringify(merged) });
    const t = this.db.get<{ project_id: string }>("SELECT project_id FROM threads WHERE id = ?", row.thread_id);
    this.hub.emit({ type: "item", projectId: t?.project_id, threadId: row.thread_id, item: { ...row, data: merged } as Item });
  }

  items(threadId: string, after = 0): Item[] {
    return this.db.all<ItemRow>("SELECT * FROM items WHERE thread_id = ? AND seq > ? ORDER BY seq", threadId, after).map((r) => ({ ...r, data: JSON.parse(r.data) }) as Item);
  }

  /**
   * Bring a settled or archived thread back to work: it is active again on
   * its branch. The worktree comes back if it was removed.
   */
  async reviveThread(id: string, actor: Actor): Promise<ThreadRow> {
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
    await countBehind(this, t.project_id);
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
