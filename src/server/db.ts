/**
 * The server database: SQLite in WAL mode, through node:sqlite.
 *
 * The rows hold what is not in git: the clients of the fleet and their
 * logins, threads and their timelines, renders, notes, approvals, the change
 * log, the merge queue, the artifacts, the fleet settings, the secrets and the chat of each
 * project agent.
 */
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AuthorKind, ChangeKind, Decision, MergeStatus, NoteStatus, RenderReview, RenderStatus, SpaceItemKind, ThreadKind, ThreadState, ThreadStatus,
} from "../api/types.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'artist', 'reviewer')),
  token_hash TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo TEXT NOT NULL,
  created TEXT NOT NULL,
  created_by TEXT
);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  branch TEXT NOT NULL,
  worktree TEXT NOT NULL,
  base TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  state TEXT NOT NULL DEFAULT 'active',
  session_id TEXT,
  token TEXT NOT NULL,
  target TEXT,
  model TEXT,
  created_by TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  auto_rounds INTEGER NOT NULL DEFAULT 0,
  behind INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS threads_project ON threads (project_id);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  author TEXT,
  data TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_thread ON items (thread_id, seq);
CREATE TABLE IF NOT EXISTS renders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT,
  target TEXT NOT NULL,
  commit_sha TEXT,
  version INTEGER,
  draft INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  review TEXT NOT NULL DEFAULT 'none',
  checks TEXT,
  info TEXT,
  error TEXT,
  worker TEXT,
  requested_by TEXT,
  created TEXT NOT NULL,
  finished TEXT
);
CREATE INDEX IF NOT EXISTS renders_project ON renders (project_id, created);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT,
  render_id TEXT,
  board TEXT,
  board_frame TEXT,
  frame_in INTEGER,
  frame_out INTEGER,
  text TEXT NOT NULL,
  shapes TEXT NOT NULL DEFAULT '[]',
  author TEXT NOT NULL,
  author_kind TEXT NOT NULL DEFAULT 'person',
  parent_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_render ON notes (render_id);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  render_id TEXT,
  thread_id TEXT,
  board TEXT,
  decision TEXT NOT NULL,
  author TEXT NOT NULL,
  author_kind TEXT NOT NULL DEFAULT 'person',
  body TEXT,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT,
  kind TEXT NOT NULL,
  author TEXT NOT NULL,
  reason TEXT NOT NULL,
  note_id TEXT,
  script TEXT,
  files TEXT NOT NULL,
  commit_before TEXT,
  commit_after TEXT,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_project ON changes (project_id, created);
CREATE TABLE IF NOT EXISTS assets (
  hash TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  name TEXT NOT NULL,
  mime TEXT,
  supplied_by TEXT,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_assets (
  project_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (project_id, hash)
);
CREATE TABLE IF NOT EXISTS merges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  render_id TEXT,
  status TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  merge_thread_id TEXT,
  message TEXT,
  commit_sha TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS space_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  ref TEXT,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  w REAL NOT NULL DEFAULT 480,
  meta TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  author_kind TEXT NOT NULL DEFAULT 'agent',
  sent INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS space_thread ON space_items (thread_id);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT,
  name TEXT NOT NULL,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT,
  of TEXT,
  request TEXT,
  note TEXT,
  author TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  created TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS artifacts_project ON artifacts (project_id, created);
CREATE TABLE IF NOT EXISTS logins (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  author TEXT,
  data TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_messages_project ON project_messages (project_id, seq);
CREATE TABLE IF NOT EXISTS library_changes (
  id TEXT PRIMARY KEY,
  skill TEXT NOT NULL,
  branch TEXT NOT NULL,
  worktree TEXT NOT NULL,
  dir TEXT NOT NULL,
  target TEXT NOT NULL,
  status TEXT NOT NULL,
  thread_id TEXT,
  project_id TEXT,
  created_by TEXT NOT NULL,
  approved_by TEXT,
  commit_sha TEXT,
  message TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS extensions (
  name TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'fleet')),
  owner_id TEXT NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS extension_users (
  name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (name, user_id)
);
CREATE TABLE IF NOT EXISTS secrets (
  scope TEXT NOT NULL CHECK (scope IN ('fleet', 'project', 'thread')),
  scope_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  set_by TEXT NOT NULL,
  updated TEXT NOT NULL,
  PRIMARY KEY (scope, scope_id, name)
);
CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  info TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
`;

/** A row of a query that names no row type. */
export type Row = Record<string, SQLOutputValue>;
/** The values of a row to insert or to update. An undefined value goes in as NULL. */
export type Fields = Record<string, SQLInputValue | undefined>;

// The rows of the tables, as SCHEMA and the added columns give them. A
// column that holds JSON is text here. An INTEGER flag is 0 or 1.

export interface UserRow {
  id: string;
  name: string;
  role: "owner" | "artist" | "reviewer";
  token_hash: string;
  created: string;
  host: string | null;
}

/** A user or fleet extension. Its files are in <home>/extensions/<name>. */
export interface ExtensionRow {
  name: string;
  scope: "user" | "fleet";
  owner_id: string;
  created: string;
  updated: string;
}

export interface LoginRow {
  token_hash: string;
  user_id: string;
  created: string;
}

export interface ProjectRow {
  id: string;
  name: string;
  repo: string;
  created: string;
  created_by: string | null;
  archived: number;
  /** The session of the project agent, to resume. */
  agent_session: string | null;
}

export interface ThreadRow {
  id: string;
  project_id: string;
  title: string;
  kind: ThreadKind;
  branch: string;
  worktree: string;
  base: string;
  status: ThreadStatus;
  state: ThreadState;
  session_id: string | null;
  token: string;
  target: string | null;
  model: string | null;
  created_by: string | null;
  created: string;
  updated: string;
  auto_rounds: number;
  /** The commits on main that the branch does not have. */
  behind: number;
  /** JSON: ThreadMeta. */
  meta: string;
}

export interface ItemRow {
  id: string;
  thread_id: string;
  seq: number;
  kind: string;
  author: string | null;
  /** JSON: the data of the item. */
  data: string;
  created: string;
}

export interface RenderRow {
  id: string;
  project_id: string;
  thread_id: string | null;
  target: string;
  commit_sha: string | null;
  version: number | null;
  draft: number;
  status: RenderStatus;
  progress: number;
  review: RenderReview;
  /** JSON: Checks. */
  checks: string | null;
  /** JSON: RenderInfo. */
  info: string | null;
  error: string | null;
  worker: string | null;
  requested_by: string | null;
  created: string;
  finished: string | null;
  source: string | null;
}

export interface NoteRow {
  id: string;
  project_id: string;
  thread_id: string | null;
  render_id: string | null;
  board: string | null;
  board_frame: string | null;
  frame_in: number | null;
  frame_out: number | null;
  text: string;
  /** JSON: Shape[]. */
  shapes: string;
  author: string;
  author_kind: AuthorKind;
  parent_id: string | null;
  status: NoteStatus;
  created: string;
  item_id: string | null;
  surface: string | null;
}

export interface ApprovalRow {
  id: string;
  project_id: string;
  render_id: string | null;
  thread_id: string | null;
  board: string | null;
  decision: Decision;
  author: string;
  author_kind: AuthorKind;
  body: string | null;
  created: string;
}

export interface ChangeRow {
  id: string;
  project_id: string;
  thread_id: string | null;
  kind: ChangeKind;
  author: string;
  reason: string;
  note_id: string | null;
  script: string | null;
  /** JSON: ChangeFile[]. */
  files: string;
  commit_before: string | null;
  commit_after: string | null;
  created: string;
}

export interface AssetRow {
  hash: string;
  size: number;
  name: string;
  mime: string | null;
  supplied_by: string | null;
  created: string;
}

export interface MergeRow {
  id: string;
  project_id: string;
  thread_id: string;
  render_id: string | null;
  status: MergeStatus;
  approved_by: string;
  merge_thread_id: string | null;
  message: string | null;
  commit_sha: string | null;
  created: string;
  updated: string;
}

export interface SpaceItemRow {
  id: string;
  project_id: string;
  thread_id: string;
  kind: SpaceItemKind;
  title: string;
  ref: string | null;
  x: number;
  y: number;
  w: number;
  /** JSON: SpaceItemMeta. */
  meta: string;
  created_by: string;
  author_kind: AuthorKind;
  sent: number;
  created: string;
  removed: number;
}

export interface ArtifactRow {
  id: string;
  project_id: string;
  thread_id: string | null;
  name: string;
  hash: string;
  size: number;
  mime: string | null;
  of: string | null;
  request: string | null;
  note: string | null;
  author: string;
  author_kind: AuthorKind;
  created: string;
  removed: number;
}

export interface ProjectMessageRow {
  seq: number;
  project_id: string;
  kind: string;
  author: string | null;
  /** JSON: the data of the message. */
  data: string;
  created: string;
}

export interface LibraryChangeRow {
  id: string;
  skill: string;
  branch: string;
  /** The worktree of the branch, in the home of the server. */
  worktree: string;
  /** The folder of the skill in the worktree. */
  dir: string;
  /** The branch of the library repository that the change merges into. */
  target: string;
  status: "draft" | "submitted" | "merged" | "dropped";
  thread_id: string | null;
  project_id: string | null;
  created_by: string;
  approved_by: string | null;
  commit_sha: string | null;
  message: string | null;
  created: string;
  updated: string;
}

export interface WorkerRow {
  id: string;
  name: string;
  /** JSON: what the worker says about itself. */
  info: string;
  last_seen: string;
}

export class Db {
  readonly raw: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.raw.exec(SCHEMA);
    // Columns that later versions added. An old database gets them here.
    for (const [table, col, def] of [["notes", "item_id", "TEXT"], ["renders", "source", "TEXT"], ["notes", "surface", "TEXT"], ["projects", "archived", "INTEGER NOT NULL DEFAULT 0"], ["users", "host", "TEXT"], ["threads", "behind", "INTEGER NOT NULL DEFAULT 0"], ["projects", "agent_session", "TEXT"]] as const) {
      const cols = this.raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === col)) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
  }

  // The caller names the type of the row. SQLite does not check it.
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: SQLInputValue[]): void {
    this.raw.prepare(sql).run(...params);
  }

  insert(table: string, row: Fields): void {
    const keys = Object.keys(row);
    this.raw.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] ?? null));
  }

  update(table: string, id: string, fields: Fields, key = "id"): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    this.raw.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${key} = ?`).run(...keys.map((k) => fields[k] ?? null), id);
  }

  setting(key: string): string | null {
    return this.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  close() {
    this.raw.close();
  }
}

export function now(): string {
  return new Date().toISOString();
}
