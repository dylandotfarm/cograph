/**
 * The server database: SQLite in WAL mode, through node:sqlite.
 *
 * The rows hold what is not in git: the clients of the fleet and their
 * logins, threads and their timelines, renders, notes, approvals, the change
 * log, the merge queue, the artifacts, the fleet settings and the fleet chat.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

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
CREATE TABLE IF NOT EXISTS fleet_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  author TEXT,
  data TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  info TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
`;

export type Row = Record<string, any>;

export class Db {
  readonly raw: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.raw.exec(SCHEMA);
    // Columns that later versions added. An old database gets them here.
    for (const [table, col, def] of [["notes", "item_id", "TEXT"], ["renders", "source", "TEXT"], ["notes", "surface", "TEXT"], ["projects", "archived", "INTEGER NOT NULL DEFAULT 0"], ["users", "host", "TEXT"]] as const) {
      const cols = this.raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === col)) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
  }

  all(sql: string, ...params: any[]): Row[] {
    return this.raw.prepare(sql).all(...params) as Row[];
  }

  get(sql: string, ...params: any[]): Row | undefined {
    return this.raw.prepare(sql).get(...params) as Row | undefined;
  }

  run(sql: string, ...params: any[]): void {
    this.raw.prepare(sql).run(...params);
  }

  insert(table: string, row: Row): void {
    const keys = Object.keys(row);
    this.raw.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] ?? null));
  }

  update(table: string, id: string, fields: Row, key = "id"): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    this.raw.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${key} = ?`).run(...keys.map((k) => fields[k] ?? null), id);
  }

  setting(key: string): string | null {
    return (this.get("SELECT value FROM settings WHERE key = ?", key)?.value as string | undefined) ?? null;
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
