/**
 * The access of the `cograph` command to the HTTP API of its server, and the
 * types of the responses that the command reads. Each type names only the
 * fields that the command uses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import type { Readable } from "node:stream";
import type { Checks, FrameStats } from "../node/checks.js";
import { errorMessage } from "../node/errors.js";

export function die(msg: string, code = 1): never {
  process.stderr.write(`cograph: ${msg}\n`);
  process.exit(code);
}

export interface Thread { id: string; title: string; kind: string; state: string; branch: string; target: string | null }

export interface Render {
  id: string;
  version: number | null;
  target: string;
  status: string;
  review: string;
  draft: boolean;
  progress: number;
  error: string | null;
  checks: Checks | null;
  info: { seconds?: number; frames?: number; width?: number; height?: number; hasAudio?: boolean } | null;
}

export interface Note {
  id: string;
  parent_id: string | null;
  frame_in: number | null;
  frame_out: number | null;
  board: string | null;
  board_frame: string | null;
  author: string;
  text: string;
  status: string;
  shapes: unknown[];
}

export interface StoredAsset { hash: string; size: number }

export interface SpaceItem {
  id: string;
  kind: string;
  ref: string | null;
  title: string | null;
  created_by: string;
  meta: { class?: string; name?: string; text?: string };
  render?: { status: string } | null;
}

export interface Artifact { id: string; name: string; ofLabel?: string | null; request?: string | null; author: string }

export interface ChangeRecord {
  id: string;
  kind: string;
  created: string;
  author: string;
  reason: string;
  note_id: string | null;
  script: string | null;
  files: { path: string }[];
}

export interface Fleet { mode: string; url: string; token: string; commands: { web: string; worker: string; terminal: string } }

export interface WorkerJob {
  id: string;
  target: string;
  draft: boolean;
  version: number | null;
  commit_sha: string | null;
  sourceUrl: string;
  compareTo: { renderId: string; stats: FrameStats } | null;
}

export function clientConfig(): { url: string; token: string } {
  if (process.env.COGRAPH_URL && process.env.COGRAPH_TOKEN) return { url: process.env.COGRAPH_URL, token: process.env.COGRAPH_TOKEN };
  const home = process.env.COGRAPH_HOME ?? join(process.env.HOME ?? "", ".cograph");
  const f = join(home, "client.json");
  if (existsSync(f)) {
    const c = JSON.parse(readFileSync(f, "utf8")) as { url?: string; token?: string };
    if (c.url && c.token) return { url: c.url, token: c.token };
  }
  die("no server: set COGRAPH_URL and COGRAPH_TOKEN, or start `cograph serve` on this machine");
}

/** The message of a failed fetch. Node puts the network error in `cause`. */
function fetchError(e: unknown): string {
  if (e instanceof Error && e.cause instanceof Error) return e.cause.message;
  return errorMessage(e);
}

/** The "error" field of a response body, if it has one. */
function errorField(data: unknown): unknown {
  return data && typeof data === "object" && "error" in data ? data.error : undefined;
}

/**
 * Call the API, and stop the command when the call fails. The caller names
 * the type T of the response. The function does not check the response
 * against T: the server and the command are the same version.
 */
export async function api<T = unknown>(method: string, path: string, body?: unknown, raw?: { data: Buffer | Readable; type: string }): Promise<T> {
  const { url, token } = clientConfig();
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const init: RequestInit & { duplex?: string } = { method, headers };
  if (raw) {
    headers["content-type"] = raw.type;
    init.body = raw.data;
    init.duplex = "half";
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(url + path, init);
  } catch (e) {
    die(`cannot reach the server at ${url}: ${fetchError(e)}`);
  }
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const error = errorField(data);
    die(error ? String(error) : `HTTP ${res.status}: ${text.slice(0, 500)}`);
  }
  return data as T;
}

export async function download(path: string, file: string) {
  const { url, token } = clientConfig();
  const res = await fetch(url + path, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

/**
 * Join a fleet with its join token. The server names this machine by its host
 * name and gives it a login token. A login token (cgu_…) is used as it is.
 */
export async function joinFleet(server: string, token: string): Promise<{ url: string; token: string; name: string }> {
  const url = server.replace(/\/$/, "");
  if (token.startsWith("cgu_")) return { url, token, name: hostname() };
  let res: Response;
  try {
    res = await fetch(`${url}/api/join`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ host: hostname() }) });
  } catch (e) {
    die(`cannot reach the server at ${url}: ${fetchError(e)}`);
  }
  const data = (await res.json().catch(() => ({}))) as { token: string; name: string; error?: string };
  if (!res.ok) die(data?.error ?? `HTTP ${res.status}`);
  return { url, token: data.token, name: data.name };
}
