/**
 * The access of the `cograph` command to the HTTP API of its server. The
 * schemas of the answers are in src/api/types.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import type { Readable } from "node:stream";
import * as z from "zod/mini";
import { checkAnswer } from "../api/check.js";
import { Joined } from "../api/types.js";
import { errorMessage } from "../node/errors.js";

export function die(msg: string, code = 1): never {
  process.stderr.write(`cograph: ${msg}\n`);
  process.exit(code);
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

/** A failed call of the API. `status` is null when the server did not answer. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
  }
}

/**
 * Call the API, and throw an ApiError when the call fails. The schema reads
 * the answer. A long-running command (the worker) uses it, so it can wait
 * while the server starts again.
 */
export async function tryApi<S extends z.ZodMiniType>(method: string, path: string, schema: S, body?: unknown, raw?: { data: Buffer | Readable; type: string }): Promise<z.infer<S>> {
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
    throw new ApiError(`cannot reach the server at ${url}: ${fetchError(e)}`, null);
  }
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const error = errorField(data);
    throw new ApiError(error ? String(error) : `HTTP ${res.status}: ${text.slice(0, 500)}`, res.status);
  }
  const r = checkAnswer(schema, data);
  if (!r.ok) throw new ApiError(`the answer to ${method} ${path} is not correct: ${r.problem}. Use a server and a command of the same version.`, res.status);
  return r.data;
}

/**
 * Call the API, and stop the command when the call fails. The schema reads
 * the answer. An answer that does not match the schema also stops the
 * command: the server is probably of a different version.
 */
export async function api<S extends z.ZodMiniType>(method: string, path: string, schema: S, body?: unknown, raw?: { data: Buffer | Readable; type: string }): Promise<z.infer<S>> {
  try {
    return await tryApi(method, path, schema, body, raw);
  } catch (e) {
    die(errorMessage(e));
  }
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
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = errorField(data);
    die(error ? String(error) : `HTTP ${res.status}`);
  }
  const r = checkAnswer(Joined, data);
  if (!r.ok) die(`the answer to POST /api/join is not correct: ${r.problem}. Use a server and a command of the same version.`);
  return { url, token: r.data.token, name: r.data.name };
}
