/**
 * What the route modules share: the context of a request, the body and the
 * file of a request, the answer, and the checks of who may act.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, createWriteStream, existsSync, lstatSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { tmpdir, hostname } from "node:os";
import { reverse } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import type { App, Actor } from "../app.js";
import { HttpError } from "../app.js";
import type { Agents } from "../agent.js";
import type { Renders } from "../renders.js";
import type { Review } from "../review.js";
import type { Merges } from "../merge.js";
import type { Space } from "../space.js";
import type { Fleet } from "../fleet.js";
import type { ProjectAgents } from "../projectagent.js";
import { now } from "../db.js";

export interface Services {
  app: App;
  agents: Agents | null;
  renders: Renders;
  review: Review;
  merges: Merges;
  space: Space;
  fleet: Fleet;
  projectAgents: ProjectAgents;
}

/** The services that the project agent calls. It is not one of them. */
export type CoreServices = Omit<Services, "projectAgents">;

/** One request: the services of the server, and who asks. */
export interface Ctx {
  s: Services;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  actor: Actor;
  /** The parts of the path that the route names with ":x". */
  params: string[];
}

/** A handler returns the JSON of the answer, or writes the answer itself. */
export type Handler = (c: Ctx) => Promise<unknown> | unknown;

/** A method, a path with ":x" for each part that varies, and a handler. An open route needs no login. */
export type Route = [method: string, path: string, handler: Handler, open?: boolean];

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".wav": "audio/wav", ".mp3": "audio/mpeg",
  ".ttf": "font/ttf", ".otf": "font/otf", ".woff2": "font/woff2", ".map": "application/json", ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8", ".otio": "application/json", ".edl": "text/plain; charset=utf-8",
  ".mov": "video/quicktime", ".webm": "video/webm", ".pdf": "application/pdf", ".flac": "audio/flac", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
};

/** The largest body that the API reads into memory: an asset upload. */
const MAX_BODY = 2 * 1024 * 1024 * 1024;
const MAX_JSON = 64 * 1024 * 1024;

export function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(text);
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > max) throw new HttpError(413, `the body is larger than ${max} bytes`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** The JSON body of a request. A client sends it, so each field is unknown until a handler checks it. */
export type Body = Record<string, unknown>;

export async function json(c: Ctx): Promise<Body> {
  const b = await readBody(c.req, MAX_JSON);
  if (b.length === 0) return {};
  let body: unknown;
  try { body = JSON.parse(b.toString("utf8")); } catch { throw new HttpError(400, "the body is not valid JSON"); }
  if (!isRecord(body) || Array.isArray(body)) throw new HttpError(400, "the body is not a JSON object");
  return body;
}

/** A field as text, or undefined when it is missing or null. */
export function optText(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : String(v);
}

/** A field that must be a string, or undefined. */
export function optString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** A field as a list. A field that is not a list is an empty list. */
export function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Write the body of the request to a temporary file, and return its path. The caller removes the file. When the upload fails, this function removes it. */
export async function receiveFile(c: Ctx): Promise<string> {
  const tmp = join(tmpdir(), `cograph-upload-${randomUUID()}`);
  try {
    await new Promise<void>((resolve_, reject) => {
      let n = 0;
      const out = createWriteStream(tmp);
      c.req.on("data", (d) => { n += d.length; if (n > MAX_BODY) { c.req.destroy(); reject(new HttpError(413, "the file is too large")); } });
      c.req.pipe(out);
      out.on("finish", () => resolve_());
      out.on("error", reject);
      c.req.on("error", reject);
    });
  } catch (e) {
    // The caller gets no path when the upload fails, so remove the part of the file here.
    rmSync(tmp, { force: true });
    throw e;
  }
  return tmp;
}

/** Put a file into the asset store, and record it as an asset of the project. */
export async function recordAsset(app: App, projectId: string, file: string, name: string, actor: Actor): Promise<{ hash: string; size: number }> {
  const { hash, size } = await app.store.putFile(file);
  if (!app.db.get("SELECT hash FROM assets WHERE hash = ?", hash)) {
    app.db.insert("assets", { hash, size, name, mime: MIME[extname(name).toLowerCase()] ?? null, supplied_by: actor.name, created: now() });
  }
  app.db.run("INSERT OR IGNORE INTO project_assets (project_id, hash) VALUES (?, ?)", projectId, hash);
  return { hash, size };
}

/**
 * The content-disposition header: the browser saves the file under this name. The store keeps a file
 * under its hash, so with no name a download is a file called "sha256-…". filename* keeps a name
 * that is not ASCII; filename is the copy for an old browser.
 */
export function disposition(kind: "attachment" | "inline", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/**
 * Serve a file, with HTTP range requests for media.
 *
 * A file is untrusted unless the caller says otherwise: an agent or a person
 * wrote it, so an HTML page or an SVG in it could run a script on the cograph
 * origin and read a login token. An untrusted file goes out with a sandbox
 * policy (no script, no origin) and with no type sniffing. An <img> or a
 * <video> tag still shows it. Only the files of the client itself are trusted.
 */
export function serveFile(req: IncomingMessage, res: ServerResponse, file: string, opts: { download?: string; name?: string; cache?: boolean; type?: string; trusted?: boolean; headers?: Record<string, string> } = {}) {
  if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, "no such file");
  const size = statSync(file).size;
  const type = opts.type ?? MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string | number> = {
    "content-type": type, "accept-ranges": "bytes",
    "cache-control": opts.cache ? "private, max-age=31536000, immutable" : "no-cache",
  };
  if (opts.download) headers["content-disposition"] = disposition("attachment", opts.download);
  else if (opts.name) headers["content-disposition"] = disposition("inline", opts.name);
  if (!opts.trusted) {
    headers["content-security-policy"] = "sandbox; default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'";
    headers["x-content-type-options"] = "nosniff";
  }
  Object.assign(headers, opts.headers ?? {});
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (m && size > 0) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    if (!m[1]) end = size - 1;
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }); res.end(); return; }
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": size });
  if (req.method === "HEAD") { res.end(); return; }
  createReadStream(file).pipe(res);
}

/** A path inside root, or an error. The check follows symlinks, so a link in the tree cannot point outside root. */
export function inside(root: string, rel: string): string {
  const p = resolve(root, normalize(rel).replace(/^([/\\])+/, ""));
  if (!within(root, p)) throw new HttpError(400, "the path goes outside its directory");
  const realRoot = realPath(root);
  if (!within(realRoot, realPath(p))) throw new HttpError(400, "the path goes outside its directory");
  return p;
}

function within(root: string, p: string): boolean {
  return p === root || p.startsWith(root + sep);
}

/**
 * The real path of p. For a path that does not exist yet, the real path of its nearest parent that exists, and the rest.
 * A link that points to no file is an error, because a write follows the link.
 */
function realPath(p: string): string {
  try {
    lstatSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(realPath(parent), basename(p));
  }
  try {
    return realpathSync(p);
  } catch {
    throw new HttpError(400, "the path is a link to a file that does not exist");
  }
}

export function person(actor: Actor) {
  if (actor.kind !== "person") throw new HttpError(403, "only a person can do this");
}

/** An agent may act only in its own project. */
export function inProject(app: App, actor: Actor, projectId: string) {
  if (actor.kind === "agent") {
    const t = app.thread(actor.threadId!);
    if (t.project_id !== projectId) throw new HttpError(403, "an agent may act only in its own project");
  }
}

/** The host name of the machine that sent a request: its reverse DNS name, or a name from its address. */
export async function hostOf(req: IncomingMessage): Promise<string> {
  const ip = String(req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (ip === "127.0.0.1" || ip === "::1") return hostname();
  const names = await Promise.race([reverse(ip).catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), 2000))]);
  return names[0] ?? `client-${ip.replace(/[.:]/g, "-")}`;
}

export function bearer(req: IncomingMessage, url: URL): string | null {
  const h = String(req.headers.authorization ?? "");
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const q = url.searchParams.get("token");
  if (q) return q;
  const cookie = /(?:^|;\s*)cograph_token=([^;]+)/.exec(String(req.headers.cookie ?? ""));
  return cookie ? decodeURIComponent(cookie[1]) : null;
}
