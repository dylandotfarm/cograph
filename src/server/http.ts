/**
 * The HTTP API, the WebSocket of events, and the static files of the client.
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, createWriteStream } from "node:fs";
import { basename, extname, join, normalize, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { tmpdir, hostname } from "node:os";
import { reverse } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { App, Actor, ThreadKind, Display } from "./app.js";
import { HttpError, PKG_ROOT, THREAD_KINDS, slug } from "./app.js";
import type { Agents } from "./agent.js";
import { renderDir, renderRow, publicRender, type Renders } from "./renders.js";
import type { Review } from "./review.js";
import type { Merges } from "./merge.js";
import { type Space, ITEM_KINDS, publicItem, mimeOf } from "./space.js";
import { UNTITLED, nameThread } from "./title.js";
import { type Fleet, type Listener, SERVE_MODES, type ServeMode } from "./fleet.js";
import type { FleetChat } from "./fleetchat.js";
import { describe as describeDrawover, crop as cropDrawover } from "./drawover.js";
import { recordChange, changesForRange, listChanges } from "./changes.js";
import { git, gitOk, safeRef } from "./git.js";
import { readManifest, materialize } from "./store.js";
import { systemFonts } from "../node/fonts.js";
import { importIntoThread, importedLine } from "./intake.js";
import { parseTarget, targetLabel } from "../format/types.js";
import { listTargets } from "../format/timeline.js";
import { exportLottie, exportOtio, exportEdl, exportNotesOtio } from "../format/export.js";
import { canonicalJson } from "../format/canonical.js";
import { validateProject } from "../format/validate.js";
import { fps } from "../format/animate.js";
import { now, type ArtifactRow, type ApprovalRow, type AssetRow, type NoteRow, type RenderRow, type SpaceItemRow, type ThreadRow, type WorkerRow } from "./db.js";
import type { Approved, Artifact, StoreAsset, Thread, Worker } from "../api/types.js";
import { errorMessage, errorStatus } from "./errors.js";

const MIME: Record<string, string> = {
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

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  actor: Actor;
  params: string[];
}

type Handler = (c: Ctx) => Promise<unknown> | unknown;

function send(res: ServerResponse, status: number, body: unknown) {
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

async function json(c: Ctx): Promise<any> {
  const b = await readBody(c.req, MAX_JSON);
  if (b.length === 0) return {};
  try { return JSON.parse(b.toString("utf8")); } catch { throw new HttpError(400, "the body is not valid JSON"); }
}

/** Write the body of the request to a temporary file, and return its path. The caller removes the file. When the upload fails, this function removes it. */
async function receiveFile(c: Ctx): Promise<string> {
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
async function recordAsset(app: App, projectId: string, file: string, name: string, actor: Actor): Promise<{ hash: string; size: number }> {
  const { hash, size } = await app.store.putFile(file);
  if (!app.db.get("SELECT hash FROM assets WHERE hash = ?", hash)) {
    app.db.insert("assets", { hash, size, name, mime: MIME[extname(name).toLowerCase()] ?? null, supplied_by: actor.name, created: now() });
  }
  app.db.run("INSERT OR IGNORE INTO project_assets (project_id, hash) VALUES (?, ?)", projectId, hash);
  return { hash, size };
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
function serveFile(req: IncomingMessage, res: ServerResponse, file: string, opts: { download?: string; cache?: boolean; type?: string; trusted?: boolean } = {}) {
  if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, "no such file");
  const size = statSync(file).size;
  const type = opts.type ?? MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string | number> = {
    "content-type": type, "accept-ranges": "bytes",
    "cache-control": opts.cache ? "private, max-age=31536000, immutable" : "no-cache",
  };
  if (opts.download) headers["content-disposition"] = `attachment; filename="${opts.download.replace(/[^\x20-\x7e]|"/g, "_")}"`;
  if (!opts.trusted) {
    headers["content-security-policy"] = "sandbox; default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'";
    headers["x-content-type-options"] = "nosniff";
  }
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

/** A path inside root, or an error. */
function inside(root: string, rel: string): string {
  const p = resolve(root, normalize(rel).replace(/^([/\\])+/, ""));
  if (p !== root && !p.startsWith(root + sep)) throw new HttpError(400, "the path goes outside its directory");
  return p;
}

function person(actor: Actor) {
  if (actor.kind !== "person") throw new HttpError(403, "only a person can do this");
}

/** An agent may act only in its own project. */
function inProject(app: App, actor: Actor, projectId: string) {
  if (actor.kind === "agent") {
    const t = app.thread(actor.threadId!);
    if (t.project_id !== projectId) throw new HttpError(403, "an agent may act only in its own project");
  }
}

export interface Services {
  app: App;
  agents: Agents | null;
  renders: Renders;
  review: Review;
  merges: Merges;
  space: Space;
  fleet: Fleet;
  fleetChat: FleetChat;
}

export async function startHttp(s: Services, hosts: string[]): Promise<Listener> {
  const { app, renders, review, merges, space, fleet, fleetChat } = s;
  const routes: { method: string; re: RegExp; h: Handler; open?: boolean }[] = [];
  const route = (method: string, path: string, h: Handler, open = false) => {
    const re = new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$");
    routes.push({ method, re, h, open });
  };
  const webRoot = join(PKG_ROOT, "dist", "web");

  // ------------------------------------------------------------ clients and the fleet

  route("GET", "/api/me", (c) => {
    const u = c.actor.userId ? app.db.get("SELECT host FROM users WHERE id = ?", c.actor.userId) : null;
    return { ...c.actor, host: u?.host ?? null, server: { agents: app.config.agents, autoReview: app.config.autoReview, version: "0.1.0", host: hostname() } };
  });
  route("POST", "/api/me/name", async (c) => {
    person(c.actor);
    const b = await json(c);
    return app.renameClient(c.actor.userId!, String(b.name ?? "").trim());
  });
  route("GET", "/api/users", (c) => { person(c.actor); return app.users(); });
  // A machine joins with the join token of the fleet and gets a login token of its own.
  route("POST", "/api/join", async (c) => {
    if (!fleet.isToken(bearer(c.req, c.url))) throw new HttpError(401, "that is not the join token of this fleet");
    const b = await json(c);
    const host = typeof b.host === "string" && b.host.trim() ? b.host.trim() : await hostOf(c.req);
    return app.join(host);
  }, true);
  route("GET", "/api/fleet", async (c) => { person(c.actor); return fleet.info(); });
  route("POST", "/api/fleet/token", async (c) => {
    person(c.actor);
    const b = await json(c);
    fleet.setToken(typeof b.token === "string" ? b.token : null);
    return fleet.info();
  });
  route("POST", "/api/fleet/mode", async (c) => {
    person(c.actor);
    const b = await json(c);
    if (!SERVE_MODES.includes(b.mode)) throw new HttpError(400, `the mode must be ${SERVE_MODES.join(", ")}`);
    return fleet.setMode(b.mode as ServeMode);
  });
  route("GET", "/api/fleet/chat", (c) => { person(c.actor); return { messages: fleetChat.messages(), busy: fleetChat.busy }; });
  route("POST", "/api/fleet/chat", async (c) => {
    person(c.actor);
    const b = await json(c);
    const text = String(b.text ?? "").trim();
    if (!text) throw new HttpError(400, "write a message");
    fleetChat.send(text, c.actor);
    return { ok: true };
  });
  route("POST", "/api/fleet/chat/interrupt", async (c) => { person(c.actor); await fleetChat.interrupt(); return { ok: true }; });

  // ------------------------------------------------------------ projects

  route("GET", "/api/projects", (c) => {
    if (c.actor.kind === "agent") return [app.project(app.thread(c.actor.threadId!).project_id)];
    return app.projects();
  });
  route("POST", "/api/projects", async (c) => {
    person(c.actor);
    const b = await json(c);
    if (!b.name || typeof b.name !== "string") throw new HttpError(400, "a project needs a name");
    return app.createProject(b.name.slice(0, 80), b.template === "demo" ? "demo" : "empty", c.actor);
  });
  route("POST", "/api/projects/:p/archive", async (c) => {
    person(c.actor);
    const b = await json(c);
    app.archiveProject(c.params[0], b.archived !== false);
    return { ok: true };
  });
  route("DELETE", "/api/projects/:p", async (c) => { person(c.actor); await app.deleteProject(c.params[0]); return { ok: true }; });
  route("GET", "/api/projects/:p", (c) => {
    const p = app.project(c.params[0]);
    inProject(app, c.actor, p.id);
    return { ...p, threads: app.threads(p.id).map(publicThread) };
  });
  route("GET", "/api/projects/:p/source", (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const { project, problems } = app.source(pid, c.url.searchParams.get("thread"));
    const sha = c.url.searchParams.get("thread") ? null : null;
    return { project, problems: validateProject(project, problems), sha };
  });
  route("GET", "/api/projects/:p/asset", (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const root = app.sourceRoot(pid, c.url.searchParams.get("thread"));
    const path = c.url.searchParams.get("path") ?? "";
    const m = readManifest(root);
    const e = m.assets[path];
    if (e && app.store.has(e.hash)) return serveFile(c.req, c.res, app.store.pathOf(e.hash), { cache: true });
    const local = inside(root, path);
    if (existsSync(local)) return serveFile(c.req, c.res, local);
    throw new HttpError(404, `no asset "${path}"`);
  });
  route("GET", "/api/projects/:p/files", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const root = app.sourceRoot(pid, c.url.searchParams.get("thread"));
    const path = c.url.searchParams.get("path");
    if (path) {
      const f = inside(root, path);
      if (!existsSync(f) || statSync(f).isDirectory()) throw new HttpError(404, "no such file");
      if (statSync(f).size > 2_000_000) throw new HttpError(413, "the file is too large to show");
      return { path, text: readFileSync(f, "utf8") };
    }
    const r = await gitOk(root, ["ls-files", "--cached", "--others", "--exclude-standard"]);
    return { files: r.split("\n").filter(Boolean) };
  });
  route("POST", "/api/projects/:p/assets", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const name = basename(c.url.searchParams.get("name") ?? "asset");
    const tmp = await receiveFile(c);
    try {
      const { hash, size } = await recordAsset(app, pid, tmp, name, c.actor);
      app.hub.emit({ type: "assets", projectId: pid });
      return { hash, size, name };
    } finally {
      rmSync(tmp, { force: true });
    }
  });
  route("GET", "/api/projects/:p/assets", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    return assetExplorer(app, pid);
  });
  route("POST", "/api/projects/:p/cleanup", async (c) => {
    person(c.actor);
    const pid = c.params[0];
    const b = await json(c);
    const explorer = await assetExplorer(app, pid);
    const unused = new Set(explorer.filter((a) => a.branches.length === 0).map((a) => a.hash));
    const removed: string[] = [];
    for (const h of (b.hashes ?? []) as string[]) {
      if (!unused.has(h)) continue;
      app.db.run("DELETE FROM project_assets WHERE project_id = ? AND hash = ?", pid, h);
      if (!app.db.get("SELECT 1 FROM project_assets WHERE hash = ?", h)) {
        app.store.remove(h);
        app.db.run("DELETE FROM assets WHERE hash = ?", h);
      }
      removed.push(h);
    }
    app.hub.emit({ type: "assets", projectId: pid });
    return { removed };
  });
  route("GET", "/api/assets/:h", (c) => {
    const h = decodeURIComponent(c.params[0]);
    if (!app.store.has(h)) throw new HttpError(404, "no such asset");
    return serveFile(c.req, c.res, app.store.pathOf(h), { cache: true });
  });

  // ------------------------------------------------------------ system fonts

  // The renderer draws with the system fonts of this machine. The browser loads them from here,
  // so the preview draws the same faces as the render.
  route("GET", "/api/fonts", (c) => {
    const faces = systemFonts().get((c.url.searchParams.get("family") ?? "").toLowerCase()) ?? [];
    return faces.map((f, i) => ({ i, weight: f.weight, italic: f.italic }));
  });
  route("GET", "/api/fonts/file", (c) => {
    const faces = systemFonts().get((c.url.searchParams.get("family") ?? "").toLowerCase()) ?? [];
    const f = faces[Number(c.url.searchParams.get("i") ?? 0)];
    if (!f) throw new HttpError(404, "no such system font");
    return serveFile(c.req, c.res, f.path, { cache: true, type: /\.otf$/i.test(f.path) ? "font/otf" : "font/ttf" });
  });

  // ------------------------------------------------------------ threads

  route("GET", "/api/projects/:p/threads", (c) => { inProject(app, c.actor, c.params[0]); return app.threads(c.params[0]).map(publicThread); });
  route("POST", "/api/projects/:p/threads", async (c) => {
    person(c.actor);
    const b = await json(c);
    const kind: ThreadKind = THREAD_KINDS.includes(b.kind) ? b.kind : "general";
    // A thread may start empty; the first message names it.
    const title = String(b.title ?? "").trim() || UNTITLED;
    const t = await app.createThread(c.params[0], { title, kind, base: b.base, target: b.target ?? null, meta: b.meta }, c.actor);
    if (b.prompt && String(b.prompt).trim()) {
      app.sendToThread(t.id, String(b.prompt), c.actor);
      if (title === UNTITLED) nameThread(app, t.id, String(b.prompt)).catch(() => {});
    }
    return publicThread(app.thread(t.id));
  });
  route("GET", "/api/threads/:t", (c) => {
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    return { ...publicThread(t), queue: s.agents?.queueLength(t.id) ?? 0 };
  });
  route("GET", "/api/threads/:t/items", (c) => {
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    return app.items(t.id, Number(c.url.searchParams.get("after") ?? 0));
  });
  route("POST", "/api/threads/:t/messages", async (c) => {
    person(c.actor);
    let t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    const b = await json(c);
    // A message to a settled thread revives it.
    if (t.state === "merged" || t.state === "archived") {
      if (!app.onThreadMessage) throw new HttpError(503, "agents are off on this server");
      t = await app.reviveThread(t.id, c.actor);
    }
    const images: { path: string; mime: string }[] = [];
    const saved: string[] = [];
    for (const f of (b.files ?? []) as { name: string; data: string }[]) {
      const dir = app.threadFilesDir(t.id);
      const name = `${Date.now()}-${basename(String(f.name)).replace(/[^A-Za-z0-9._-]/g, "_")}`;
      const p = join(dir, name);
      writeFileSync(p, Buffer.from(String(f.data), "base64"));
      saved.push(relative(t.worktree, p));
      const ext = extname(name).toLowerCase();
      if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) images.push({ path: p, mime: MIME[ext] });
    }
    let text = String(b.text ?? "").trim();
    const first = !app.db.get("SELECT id FROM items WHERE thread_id = ? AND kind = 'user'", t.id);
    // The chat shows the words and a chip for each attachment; the agent reads all of it.
    const display: Display = { text, chips: [] };
    // Each file is part of the project before the agent reads the message.
    const savedFiles: { rel: string; name: string; hash: string; path: string | null }[] = [];
    for (const rel of saved) {
      const name = basename(rel).replace(/^\d+-/, "");
      try {
        const { hash } = await recordAsset(app, t.project_id, join(t.worktree, rel), name, c.actor);
        const imp = await importIntoThread(app, t, hash, name, c.actor);
        savedFiles.push({ rel, name, hash, path: imp?.path ?? null });
        text += savedFiles.length === 1 ? `\n\nFiles from ${c.actor.name}:` : "";
        text += `\n- ${name}${imp ? importedLine(imp) : `: ${rel}`}`;
      } catch (e) {
        console.error("intake:", e);
        text += `${savedFiles.length === 0 ? `\n\nFiles from ${c.actor.name}:` : ""}\n- ${name}: ${rel}`;
      }
      display.chips.push({ kind: "file", id: rel, label: name });
    }
    if (saved.length) text += "\n`cograph files` lists every asset of the project.";
    // Drawovers: an image of each drawing, and the JSON of its shapes.
    const drawovers: NoteRow[] = [];
    for (const id of ((b.drawovers ?? []) as string[]).slice(0, 12)) {
      const n = review.findNote(t.project_id, String(id));
      if (n.thread_id !== t.id) throw new HttpError(400, "the drawover is not in this thread");
      drawovers.push(n);
      const img = await review.noteImage(n, join(t.worktree, ".cograph", "notes")).catch(() => null);
      if (img) images.push({ path: img, mime: "image/png" });
      const d = await describeDrawover(app, n);
      text += `\n\n[drawover ${d.id}]${img ? ` image: .cograph/notes/${n.id.slice(0, 8)}.png` : ""}\n\`\`\`json\n${JSON.stringify(d, null, 1)}\n\`\`\``;
      display.chips.push({ kind: "drawover", id: n.id, label: `drawover ${d.id}` });
    }
    if (drawovers.length) text += `\n\nAsk for more of a drawover: \`cograph drawover <id>\` prints its JSON, and \`cograph crop <id> --shape N\` writes a full-size crop of the region of shape N (\`--rect x,y,w,h\` for any region, from 0 to 1).`;
    // Cards of the space that go with the message.
    const cards = ((b.items ?? []) as string[]).slice(0, 20).map((id) => space.item(String(id))).filter((it) => it.thread_id === t.id);
    const cardFiles = space.copyToWorktree(t.id, cards);
    if (cardFiles.length) {
      text += `\n\nFrom the space:\n${cardFiles.map((f) => `- ${f.item.title}${f.rel ? `: ${f.rel}` : ""}${f.item.kind === "text" ? `: ${f.item.meta.text}` : ""}`).join("\n")}`;
      for (const f of cardFiles) if (f.isImage && images.length < 12) images.push({ path: f.path, mime: f.item.meta.mime ?? "" });
      for (const f of cardFiles) display.chips.push({ kind: "item", id: f.item.id, label: f.item.title });
    }
    text = text.trim();
    if (!text) throw new HttpError(400, "the message is empty");
    app.sendToThread(t.id, text, c.actor, images, display);
    for (const n of drawovers) app.db.update("notes", n.id, { status: "sent" });
    space.markSent(t.id, cards.map((x) => x.id));
    if (first && app.thread(t.id).title === UNTITLED) nameThread(app, t.id, String(b.text ?? "") || text).catch(() => {});
    // A file in the chat is also a card in the space, so the review keeps it. The message carried it, so it is sent.
    for (const [i, f] of savedFiles.entries()) {
      try {
        space.addFile(t.id, f.hash, f.name, c.actor, { sent: true, note: i === 0 && b.text ? String(b.text).slice(0, 200) : undefined, path: f.path });
      } catch (e) {
        console.error("space:", e);
      }
    }
    return { ok: true };
  });
  route("POST", "/api/threads/:t/interrupt", async (c) => { person(c.actor); await s.agents?.interrupt(c.params[0]); return { ok: true }; });
  route("POST", "/api/threads/:t/archive", async (c) => { person(c.actor); await app.archiveThread(c.params[0]); return { ok: true }; });
  route("POST", "/api/threads/:t/settle", async (c) => {
    // Settle a thread: the person is done with it, and its branch goes into the merge queue.
    person(c.actor);
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    if (t.state === "merged" || t.state === "archived") throw new HttpError(409, `the thread is ${t.state === "merged" ? "settled" : "archived"}`);
    const b = await json(c);
    app.db.insert("approvals", { id: randomUUID(), project_id: t.project_id, thread_id: t.id, decision: "approve", author: c.actor.name, author_kind: "person", body: b.body ?? "settled", created: now() });
    app.addItem(t.id, "event", c.actor.name, { text: `${c.actor.name} settled the thread; its branch goes into the merge queue`, event: "settled" });
    app.updateThread(t.id, { state: "approved" });
    await s.agents?.interrupt(t.id);
    return { merge: await merges.enqueue(t, null, c.actor) };
  });
  route("POST", "/api/threads/:t/approve", async (c) => {
    person(c.actor);
    const t = app.thread(c.params[0]);
    const b = await json(c);
    app.db.insert("approvals", { id: randomUUID(), project_id: t.project_id, thread_id: t.id, decision: "approve", author: c.actor.name, author_kind: "person", body: b.body ?? null, created: now() });
    app.addItem(t.id, "event", c.actor.name, { text: `${c.actor.name} approved the thread${b.body ? `: ${b.body}` : ""}`, event: "approved" });
    app.updateThread(t.id, { state: "approved" });
    return { merge: await merges.enqueue(t, null, c.actor) };
  });
  route("GET", "/api/threads/:t/diff", async (c) => {
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    const root = existsSync(t.worktree) ? t.worktree : app.project(t.project_id).repo;
    const head = existsSync(t.worktree) ? "HEAD" : t.branch;
    const stat = (await git(root, ["diff", "--stat", `${t.base}..${head}`])).stdout;
    const patch = (await git(root, ["diff", `${t.base}..${head}`])).stdout;
    const dirty = existsSync(t.worktree) ? (await git(t.worktree, ["status", "--short"])).stdout : "";
    const log = (await git(root, ["log", "--format=%h%x09%an%x09%s", `${t.base}..${head}`])).stdout;
    return { stat, patch: patch.slice(0, 400_000), dirty, log };
  });
  route("POST", "/api/threads/:t/materialize", (c) => {
    // Put the files of the manifest into the worktree, after an import.
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    return materialize(t.worktree, app.store);
  });
  route("POST", "/api/threads/:t/give-asset", async (c) => {
    // A person gives a file of the store to a thread: it goes into the thread file store, and the agent hears about it.
    person(c.actor);
    const t = app.thread(c.params[0]);
    const b = await json(c);
    const hash = String(b.hash ?? "");
    if (!app.store.has(hash)) throw new HttpError(404, "no such asset in the store");
    const name = basename(String(b.name ?? "asset")).replace(/[^A-Za-z0-9._-]/g, "_");
    const imp = await importIntoThread(app, t, hash, name, c.actor);
    let where: string, image: string;
    if (imp) {
      where = `It is part of the project${importedLine(imp)}.`;
      image = join(t.worktree, imp.path);
    } else {
      const dest = join(app.threadFilesDir(t.id), name);
      writeFileSync(dest, readFileSync(app.store.pathOf(hash)));
      where = `It is at ${relative(t.worktree, dest)}. Bring it into the project with \`cograph import\`.`;
      image = dest;
    }
    const note = b.text ? `${String(b.text).trim()}\n\n` : "";
    app.sendToThread(t.id, `${note}${c.actor.name} supplied the file ${name} (${hash.slice(0, 19)}…). ${where} Use it where the message asks.`, c.actor,
      /\.(png|jpe?g|webp|gif)$/i.test(name) ? [{ path: image, mime: MIME[extname(name).toLowerCase()] }] : undefined);
    return { path: imp?.path ?? relative(t.worktree, image) };
  });
  route("POST", "/api/threads/:t/sync", async (c) => {
    // Merge main into the thread branch, so the thread sees work that merged since it started.
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    const r = await git(t.worktree, ["merge", "--no-edit", "main"]);
    if (r.code !== 0) return { ok: false, output: (r.stdout + r.stderr).trim() };
    return { ok: true, output: r.stdout.trim() };
  });

  // ------------------------------------------------------------ the space of a thread

  /** A person of the project, or the agent of this thread. */
  const threadActor = (c: Ctx, t: ThreadRow) => {
    if (c.actor.kind === "agent" && c.actor.threadId !== t.id) throw new HttpError(403, "an agent may change only the space of its own thread");
  };
  /** An agent may move or remove only the cards that agents added: a card of a person is feedback. */
  const cardActor = (c: Ctx, it: SpaceItemRow) => {
    threadActor(c, app.thread(it.thread_id));
    if (c.actor.kind === "agent" && it.author_kind !== "agent") throw new HttpError(403, "an agent may not move or remove a card that a person added");
  };
  route("GET", "/api/threads/:t/space", (c) => {
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    return space.items(t.id).map((it) => {
      if (it.kind === "render") return { ...it, render: (() => { try { return publicRender(renderRow(app, it.ref!)); } catch { return null; } })() };
      if (it.kind === "media" && it.meta.renderId) return { ...it, render: (() => { try { return publicRender(renderRow(app, it.meta.renderId)); } catch { return null; } })() };
      return it;
    });
  });
  route("POST", "/api/threads/:t/space", async (c) => {
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    threadActor(c, t);
    const b = await json(c);
    if (!ITEM_KINDS.includes(b.kind) || b.kind === "media") throw new HttpError(400, "the kind is render, board, preview or text; send a file to /space/file");
    if (b.kind === "render") {
      const r = renderRow(app, String(b.ref ?? ""));
      if (r.project_id !== t.project_id) throw new HttpError(400, "the render is not in the project");
      b.title ??= String(r.target).startsWith("file:") ? r.target.slice(5) : `${r.draft ? "draft" : `v${r.version}`} ${r.target}`;
    }
    if (b.kind === "board") b.title ??= `board ${b.ref}`;
    if (b.kind === "preview") {
      // A preview is a draft render of the worktree, made by the server: each machine then shows the same pixels.
      const r = await renders.request(t.project_id, t.id, String(b.ref ?? ""), true, c.actor);
      return space.add(t.id, { kind: "render", ref: r.id, title: b.title ?? `draft ${r.target}`, meta: { shown: true }, x: b.x, y: b.y, w: b.w }, c.actor);
    }
    if (b.kind === "text") b.title ??= String(b.meta?.text ?? "").slice(0, 40);
    if (b.kind === "text" && !String(b.meta?.text ?? "").trim()) throw new HttpError(400, "a text item needs meta.text");
    // A card placed on purpose; the server never folds it into another.
    const meta = b.kind === "text" ? { text: String(b.meta.text).slice(0, 4000), color: b.meta.color } : { ...(b.meta ?? {}), shown: true };
    return space.add(t.id, { kind: b.kind, ref: b.ref ?? null, title: b.title, meta, x: b.x, y: b.y, w: b.w }, c.actor);
  });
  route("POST", "/api/threads/:t/space/file", async (c) => {
    // The body is the file. A person drops it, or an agent runs `cograph show <file>`.
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    threadActor(c, t);
    const name = basename(c.url.searchParams.get("name") ?? "file").slice(0, 200) || "file";
    const tmp = await receiveFile(c);
    try {
      const { hash } = await recordAsset(app, t.project_id, tmp, name, c.actor);
      const num = (k: string) => (c.url.searchParams.has(k) ? Number(c.url.searchParams.get(k)) : undefined);
      // A file from a person is part of the project. A file that an agent shows is its own output, and stays in its worktree.
      const imported = c.actor.kind === "person" ? await importIntoThread(app, t, hash, name, c.actor) : null;
      return space.addFile(t.id, hash, name, c.actor, { title: c.url.searchParams.get("title") ?? undefined, x: num("x"), y: num("y"), note: c.url.searchParams.get("note") ?? undefined, path: imported?.path });
    } finally {
      rmSync(tmp, { force: true });
    }
  });
  route("PATCH", "/api/space/:i", async (c) => {
    const it = space.item(c.params[0]);
    inProject(app, c.actor, it.project_id);
    cardActor(c, it);
    return space.move(it.id, await json(c), c.actor);
  });
  route("DELETE", "/api/space/:i", (c) => {
    const it = space.item(c.params[0]);
    inProject(app, c.actor, it.project_id);
    cardActor(c, it);
    space.remove(it.id, c.actor);
    return { ok: true };
  });
  route("GET", "/api/space/:i/file", (c) => {
    const it = space.item(c.params[0]);
    inProject(app, c.actor, it.project_id);
    if (it.kind !== "media" || !it.ref || !app.store.has(it.ref)) throw new HttpError(404, "the item has no file");
    const meta = publicItem(it).meta;
    return serveFile(c.req, c.res, app.store.pathOf(it.ref), { cache: true, download: c.url.searchParams.get("download") ? meta.name : undefined, type: meta.mime });
  });
  route("POST", "/api/threads/:t/feedback", async (c) => {
    person(c.actor);
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    const b = await json(c);
    return review.sendFeedback(t.id, c.actor, String(b.text ?? ""));
  });

  // ------------------------------------------------------------ renders

  route("POST", "/api/projects/:p/renders", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const b = await json(c);
    const threadId = c.actor.kind === "agent" ? c.actor.threadId! : (b.thread ?? null);
    return publicRender(await renders.request(pid, threadId, String(b.target ?? ""), !!b.draft, c.actor));
  });
  route("GET", "/api/projects/:p/main", async (c) => {
    // What main looks like: for each target, the render of the commit of main, and the last approved render.
    // A person looks at files that the server rendered, so each machine shows the same pixels.
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const p = app.project(pid);
    const head = await gitOk(p.repo, ["rev-parse", "main"]);
    const { project } = app.source(pid, null);
    const pick = (sql: string, ...args: string[]) => { const r = app.db.get<RenderRow>(sql, ...args); return r ? publicRender(r) : null; };
    return {
      head,
      targets: listTargets(project).map((x) => {
        const target = targetLabel(x);
        return {
          target,
          current: pick("SELECT * FROM renders WHERE project_id = ? AND target = ? AND commit_sha = ? AND draft = 0 AND status NOT IN ('failed', 'cancelled') ORDER BY created DESC LIMIT 1", pid, target, head),
          approved: pick("SELECT * FROM renders WHERE project_id = ? AND target = ? AND review = 'approved' AND draft = 0 ORDER BY created DESC LIMIT 1", pid, target),
        };
      }),
    };
  });
  route("GET", "/api/projects/:p/renders", (c) => {
    inProject(app, c.actor, c.params[0]);
    const q = c.url.searchParams;
    return renders.list(c.params[0], { threadId: q.get("thread") ?? undefined, target: q.get("target") ?? undefined, drafts: q.get("drafts") === "1" });
  });
  route("GET", "/api/renders/:r", (c) => {
    const r = renderRow(app, c.params[0]);
    inProject(app, c.actor, r.project_id);
    return publicRender(r);
  });
  route("GET", "/api/renders/:r/wait", async (c) => {
    // A long poll: answers when the render changes or after 25 seconds.
    const id = c.params[0];
    const r0 = renderRow(app, id);
    inProject(app, c.actor, r0.project_id);
    const since = c.url.searchParams.get("since");
    const key = (r: RenderRow) => `${r.status}:${r.review}:${Math.round(r.progress * 20)}`;
    if (since !== null && since !== key(r0)) return { render: publicRender(r0), key: key(r0) };
    const r = await new Promise<RenderRow>((resolve_) => {
      const done = (row: RenderRow) => { off(); clearTimeout(timer); resolve_(row); };
      const off = app.hub.subscribe((e) => { if (e.type === "render" && e.render?.id === id) { const row = renderRow(app, id); if (key(row) !== key(r0)) done(row); } });
      const timer = setTimeout(() => done(renderRow(app, id)), 25_000);
      c.req.on("close", () => { off(); clearTimeout(timer); });
    });
    return { render: publicRender(r), key: key(r) };
  });
  route("POST", "/api/renders/:r/cancel", (c) => { const r = renderRow(app, c.params[0]); inProject(app, c.actor, r.project_id); renders.cancel(r.id); return { ok: true }; });
  route("GET", "/api/renders/:r/file/(.+)", (c) => {
    const r = renderRow(app, c.params[0]);
    inProject(app, c.actor, r.project_id);
    const dir = renderDir(app, r.id);
    const rel = decodeURIComponent(c.params[1]);
    const dl = c.url.searchParams.get("download");
    return serveFile(c.req, c.res, inside(dir, rel), { cache: r.status === "done" && !rel.endsWith(".json"), download: dl ? `${r.target.replace(/[:]/g, "-")}-v${r.version ?? "draft"}${extname(rel)}` : undefined });
  });
  route("GET", "/api/renders/:r/changes", async (c) => {
    const r = renderRow(app, c.params[0]);
    inProject(app, c.actor, r.project_id);
    const p = app.project(r.project_id);
    const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
    // The changes since the last approved render of the same target, or since the thread started.
    const prev = app.db.get<RenderRow>("SELECT * FROM renders WHERE project_id = ? AND target = ? AND review = 'approved' AND draft = 0 AND created < ? ORDER BY created DESC LIMIT 1", r.project_id, r.target, r.created);
    let base = t?.base ?? null;
    if (prev?.commit_sha && (await git(p.repo, ["merge-base", "--is-ancestor", prev.commit_sha, r.commit_sha ?? "HEAD"])).code === 0) base = prev.commit_sha;
    const head = r.commit_sha ?? "HEAD";
    const changes = base ? await changesForRange(app, p.id, p.repo, base, head) : [];
    const stat = base ? (await git(p.repo, ["diff", "--stat", `${base}..${head}`])).stdout : "";
    const patch = base ? (await git(p.repo, ["diff", `${base}..${head}`, "--", ".", ":(exclude)*.lock"])).stdout.slice(0, 300_000) : "";
    const assetsBefore = base ? await manifestAt(p.repo, base) : {};
    const assetsAfter = r.commit_sha ? await manifestAt(p.repo, r.commit_sha) : {};
    const assetChanges = Object.keys({ ...assetsBefore, ...assetsAfter }).filter((k) => assetsBefore[k]?.hash !== assetsAfter[k]?.hash)
      .map((k) => ({ path: k, before: assetsBefore[k]?.hash ?? null, after: assetsAfter[k]?.hash ?? null }));
    return {
      since: prev ? { renderId: prev.id, version: prev.version, commit: prev.commit_sha } : { thread: t?.id ?? null, commit: base },
      changes, stat, patch, assets: assetChanges,
      approvals: review.approvals(r.project_id, { renderId: r.id }),
      versions: renders.list(r.project_id, { target: r.target }).map((x) => ({ id: x.id, version: x.version, review: x.review, status: x.status, created: x.created, thread_id: x.thread_id })),
    };
  });
  route("POST", "/api/renders/:r/approve", async (c) => { person(c.actor); const b = await json(c); return review.approveRender(c.params[0], c.actor, b.body); });
  route("POST", "/api/renders/:r/send-notes", async (c) => {
    person(c.actor);
    const r = renderRow(app, c.params[0]);
    return { sent: await review.sendNotes(r.project_id, { renderId: r.id }, c.actor) };
  });

  // ------------------------------------------------------------ notes

  route("GET", "/api/projects/:p/notes", (c) => {
    inProject(app, c.actor, c.params[0]);
    const q = c.url.searchParams;
    return review.notes(c.params[0], { renderId: q.get("render") ?? undefined, threadId: q.get("thread") ?? undefined, board: q.get("board") ?? undefined, itemId: q.get("item") ?? undefined, open: q.get("open") === "1" });
  });
  route("POST", "/api/projects/:p/notes", async (c) => {
    inProject(app, c.actor, c.params[0]);
    const b = await json(c);
    let parentId = b.parentId;
    if (parentId) parentId = review.findNote(c.params[0], String(parentId)).id;
    return review.addNote(c.params[0], { ...b, parentId }, c.actor);
  });
  route("POST", "/api/notes/:n/status", async (c) => {
    const b = await json(c);
    if (!["open", "resolved", "addressed"].includes(b.status)) throw new HttpError(400, "status must be open, resolved or addressed");
    inProject(app, c.actor, review.findNote(null, c.params[0]).project_id);
    return review.setNoteStatus(c.params[0], b.status, c.actor);
  });

  // ------------------------------------------------------------ drawovers

  route("POST", "/api/projects/:p/drawovers", async (c) => {
    // A drawover waits in the composer of the chat until the message goes.
    inProject(app, c.actor, c.params[0]);
    const b = await json(c);
    const shapes = Array.isArray(b.shapes) ? b.shapes : [];
    const n = review.addNote(c.params[0], { ...b, shapes, text: String(b.text ?? "").trim() || (shapes.length ? "" : "(this frame)") }, c.actor);
    app.db.update("notes", n.id, { status: "draft" });
    return { ...n, status: "draft" };
  });
  route("GET", "/api/drawovers/:n", async (c) => {
    const n = review.findNote(null, c.params[0]);
    inProject(app, c.actor, n.project_id);
    return describeDrawover(app, n);
  });
  route("GET", "/api/drawovers/:n/image", async (c) => {
    const n = review.findNote(null, c.params[0]);
    inProject(app, c.actor, n.project_id);
    const dir = join(app.config.home, "tmp", "drawovers");
    const f = await review.noteImage(n, dir);
    if (!f) throw new HttpError(404, "the drawover has no image");
    return serveFile(c.req, c.res, f);
  });
  route("GET", "/api/drawovers/:n/crop", async (c) => {
    const n = review.findNote(null, c.params[0]);
    inProject(app, c.actor, n.project_id);
    const q = c.url.searchParams;
    const rect = q.get("rect")?.split(",").map(Number);
    if (rect && (rect.length !== 4 || rect.some((v) => !Number.isFinite(v)))) throw new HttpError(400, "rect is x,y,w,h from 0 to 1");
    const png = await cropDrawover(app, n, { shape: q.has("shape") ? Number(q.get("shape")) : undefined, rect: rect as any, pad: q.has("pad") ? Number(q.get("pad")) : undefined });
    c.res.writeHead(200, { "content-type": "image/png", "content-security-policy": "sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store" });
    c.res.end(png);
  });
  route("POST", "/api/threads/:t/rename", async (c) => {
    person(c.actor);
    const t = app.thread(c.params[0]);
    const b = await json(c);
    const title = String(b.title ?? "").trim().slice(0, 120);
    if (!title) throw new HttpError(400, "a title is needed");
    app.updateThread(t.id, { title });
    return publicThread(app.thread(t.id));
  });

  // ------------------------------------------------------------ boards

  route("POST", "/api/projects/:p/boards/:b/approve", async (c) => {
    const b = await json(c);
    return review.approveBoard(c.params[0], b.thread ?? null, decodeURIComponent(c.params[1]), c.actor, b.body);
  });
  route("POST", "/api/projects/:p/boards/:b/send-notes", async (c) => {
    person(c.actor);
    const b = await json(c);
    if (!b.thread) throw new HttpError(400, "name the thread of the board");
    return { sent: await review.sendNotes(c.params[0], { board: decodeURIComponent(c.params[1]), threadId: b.thread }, c.actor) };
  });
  route("POST", "/api/projects/:p/boards/:b/shots", async (c) => {
    // Start one shot thread for each frame of an approved board.
    person(c.actor);
    const pid = c.params[0], boardId = decodeURIComponent(c.params[1]);
    const body = await json(c);
    if (!review.boardApproved(pid, boardId)) throw new HttpError(409, "approve the board first");
    const { project } = app.source(pid, body.thread ?? null);
    const board = project.boards[boardId];
    if (!board) throw new HttpError(404, `no board "${boardId}"`);
    const existing = new Set(app.threads(pid).map((t) => JSON.parse(t.meta ?? "{}").boardFrame).filter(Boolean));
    const made: Thread[] = [];
    for (const fid of board.frames) {
      const fr = board.frameMap[fid];
      if (!fr || existing.has(`${boardId}/${fid}`)) continue;
      if (body.frames && !body.frames.includes(fid)) continue;
      const shotId = fr.shot ?? slug(fr.title ?? fid).replace(/-/g, "_");
      const t = await app.createThread(pid, { title: `Shot ${shotId}: ${fr.title ?? fid}`, kind: "shot", base: "main", target: `shot:${shotId}`, meta: { boardFrame: `${boardId}/${fid}` } }, c.actor);
      const prompt = [
        `Build shot "${shotId}" from frame ${fid} of the approved board "${boardId}".`,
        "",
        `Title: ${fr.title ?? ""}`,
        `What happens: ${fr.description ?? ""}`,
        `Motion: ${fr.motion ?? ""}`,
        `Sound: ${fr.sound ?? ""}`,
        `Duration: ${fr.duration ?? 90} frames at ${fps(project.project.rate)} fps.`,
        "",
        `The board frame file is boards/${boardId}/frames/${fid}.json. Its "scene" is a still of the look; use it as the start of the shot.`,
        `Write the shot to shots/${shotId}/ with "board": {"board": "${boardId}", "frame": "${fid}"} in shot.json, and set "shot": "${shotId}" in the board frame file.`,
        `Then commit with cograph change, and render with \`cograph render shot:${shotId}\`.`,
      ].join("\n");
      app.sendToThread(t.id, prompt, c.actor);
      made.push(publicThread(app.thread(t.id)));
    }
    return { threads: made };
  });

  // ------------------------------------------------------------ changes and merges

  route("GET", "/api/projects/:p/changes", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const rng = c.url.searchParams.get("range");
    if (rng) {
      const parts = rng.split("..");
      if (parts.length !== 2) throw new HttpError(400, "range must be A..B");
      const [a, b] = parts.map((x) => (x ? safeRef(x) : x));
      const thread = c.url.searchParams.get("thread");
      const root = thread ? app.sourceRoot(pid, thread) : app.project(pid).repo;
      return changesForRange(app, pid, root, a, b || "HEAD");
    }
    return listChanges(app, pid, { threadId: c.url.searchParams.get("thread") ?? undefined });
  });
  route("POST", "/api/projects/:p/changes", async (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const b = await json(c);
    const threadId = c.actor.kind === "agent" ? c.actor.threadId! : (b.thread ?? null);
    return recordChange(app, pid, threadId, b, c.actor);
  });
  route("GET", "/api/projects/:p/merges", (c) => { inProject(app, c.actor, c.params[0]); return merges.list(c.params[0]); });
  route("POST", "/api/merges/:m/retry", async (c) => { person(c.actor); await merges.retry(c.params[0]); return { ok: true }; });

  // ------------------------------------------------------------ artifacts

  // An artifact is a file that the thread delivers, in any format that a person asks for:
  // a PSD, an After Effects collect as a zip, p5.js code, a script as text. It can deliver
  // an approved item in a form other than the item itself.
  route("GET", "/api/projects/:p/artifacts", (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const thread = c.url.searchParams.get("thread");
    const rows = thread
      ? app.db.all<ArtifactRow>("SELECT * FROM artifacts WHERE project_id = ? AND thread_id = ? AND removed = 0 ORDER BY created DESC", pid, thread)
      : app.db.all<ArtifactRow>("SELECT * FROM artifacts WHERE project_id = ? AND removed = 0 ORDER BY created DESC", pid);
    return rows.map((a): Artifact => ({ ...a, ofLabel: ofLabel(a.of) }));
  });
  route("GET", "/api/projects/:p/approved", (c) => {
    // What a person approved: renders, boards and threads. An artifact can deliver each one.
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const thread = c.url.searchParams.get("thread");
    const rows = thread
      ? app.db.all<ApprovalRow>("SELECT * FROM approvals WHERE project_id = ? AND thread_id = ? AND decision = 'approve' AND author_kind = 'person' ORDER BY created DESC LIMIT 200", pid, thread)
      : app.db.all<ApprovalRow>("SELECT * FROM approvals WHERE project_id = ? AND decision = 'approve' AND author_kind = 'person' ORDER BY created DESC LIMIT 200", pid);
    return rows.map((a): Approved => {
      const of = a.render_id ? `render:${a.render_id}` : a.board ? `board:${a.board}` : a.thread_id ? `thread:${a.thread_id}` : null;
      return { id: a.id, of, label: ofLabel(of), thread_id: a.thread_id, author: a.author, body: a.body, created: a.created };
    });
  });
  route("POST", "/api/threads/:t/artifacts", async (c) => {
    // The body is the file. The agent runs `cograph artifact <file>`.
    const t = app.thread(c.params[0]);
    inProject(app, c.actor, t.project_id);
    if (c.actor.kind === "agent" && c.actor.threadId !== t.id) throw new HttpError(403, "an agent may deliver artifacts only in its own thread");
    const q = c.url.searchParams;
    const name = basename(q.get("name") ?? "file").slice(0, 200) || "file";
    const of = resolveOf(t, q.get("of")?.trim() || null);
    const tmp = await receiveFile(c);
    try {
      const { hash, size } = await recordAsset(app, t.project_id, tmp, name, c.actor);
      const row = {
        id: randomUUID(), project_id: t.project_id, thread_id: t.id, name, hash, size, mime: mimeOf(name), of,
        request: q.get("request")?.slice(0, 2000) || null, note: q.get("note")?.slice(0, 2000) || null,
        author: c.actor.name, author_kind: c.actor.kind, created: now(), removed: 0,
      };
      app.db.insert("artifacts", row);
      const label = ofLabel(of);
      app.addItem(t.id, "event", c.actor.name, { text: `${c.actor.name} delivered the artifact ${name}${label ? ` for ${label}` : ""}`, event: "artifact" });
      app.hub.emit({ type: "artifacts", projectId: t.project_id });
      return { ...row, ofLabel: label };
    } finally {
      rmSync(tmp, { force: true });
    }
  });
  route("GET", "/api/artifacts/:a/file", (c) => {
    const a = artifactRow(c.params[0]);
    inProject(app, c.actor, a.project_id);
    if (!app.store.has(a.hash)) throw new HttpError(404, "the file of the artifact is not in the store");
    return serveFile(c.req, c.res, app.store.pathOf(a.hash), { cache: true, download: a.name, type: a.mime ?? undefined });
  });
  route("DELETE", "/api/artifacts/:a", (c) => {
    // The file stays in the asset store; a person removes it there with cleanup.
    person(c.actor);
    const a = artifactRow(c.params[0]);
    app.db.update("artifacts", a.id, { removed: 1 });
    app.hub.emit({ type: "artifacts", projectId: a.project_id });
    return { ok: true };
  });

  /**
   * The full form of what an artifact delivers. A short render id or thread id
   * must name one row; a board or a target must be in the source of the thread.
   */
  function resolveOf(t: ThreadRow, of: string | null): string | null {
    if (!of) return null;
    const unique = (table: string, kind: string, id: string) => {
      if (!/^[0-9a-f-]{4,36}$/.test(id)) throw new HttpError(400, `"${id}" is not a ${kind} id`);
      const rows = app.db.all<{ id: string }>(`SELECT id FROM ${table} WHERE project_id = ? AND id LIKE ? LIMIT 2`, t.project_id, `${id}%`);
      if (rows.length === 0) throw new HttpError(400, `no ${kind} "${id}" in the project`);
      if (rows.length > 1) throw new HttpError(400, `more than one ${kind} starts with "${id}"; give more of the id`);
      return `${kind}:${rows[0].id}`;
    };
    if (of.startsWith("render:")) return unique("renders", "render", of.slice(7));
    if (of.startsWith("thread:")) return unique("threads", "thread", of.slice(7));
    const { project } = app.source(t.project_id, t.id);
    if (of.startsWith("board:")) {
      if (!project.boards[of.slice(6)]) throw new HttpError(400, `no board "${of.slice(6)}" in the source of the thread`);
      return of;
    }
    const target = parseTarget(of);
    if (!target) throw new HttpError(400, `"${of}" is not an item: use render:<id>, board:<id>, thread:<id> or a target`);
    if (target.kind === "shot" && !project.shots[target.id]) throw new HttpError(400, `no shot "${target.id}" in the source of the thread`);
    if (target.kind === "sequence" && !project.sequences[target.id]) throw new HttpError(400, `no sequence "${target.id}" in the source of the thread`);
    return of;
  }

  function artifactRow(id: string): ArtifactRow {
    const a = app.db.get<ArtifactRow>("SELECT * FROM artifacts WHERE id = ? AND removed = 0", id);
    if (!a) throw new HttpError(404, `no artifact "${id}"`);
    return a;
  }

  /** A short name for what an artifact or an approval is of: "v3 shot:intro", "board main", a thread title. */
  function ofLabel(of: string | null): string | null {
    if (!of) return null;
    const [kind, id] = [of.slice(0, of.indexOf(":")), of.slice(of.indexOf(":") + 1)];
    if (kind === "render") {
      const r = app.db.get<Pick<RenderRow, "target" | "version" | "draft">>("SELECT target, version, draft FROM renders WHERE id = ?", id);
      return r ? `${r.draft ? "draft" : `v${r.version}`} ${r.target}` : of;
    }
    if (kind === "board") return `board ${id}`;
    if (kind === "thread") {
      const t = app.db.get<{ title: string }>("SELECT title FROM threads WHERE id = ?", id);
      return t ? `the thread "${t.title}"` : of;
    }
    return of;
  }

  // ------------------------------------------------------------ converters

  route("GET", "/api/projects/:p/export", (c) => {
    const pid = c.params[0];
    inProject(app, c.actor, pid);
    const q = c.url.searchParams;
    const kind = q.get("kind");
    const { project } = app.source(pid, q.get("thread"));
    let data: unknown, warnings: string[] = [], name: string, type = "application/json";
    if (kind === "lottie") {
      const t = parseTarget(q.get("target") ?? "");
      if (t?.kind !== "shot") throw new HttpError(400, "Lottie needs a shot target");
      ({ data, warnings } = exportLottie(project, t.id));
      name = `${t.id}.lottie.json`;
    } else if (kind === "otio" || kind === "edl") {
      const t = parseTarget(q.get("target") ?? "");
      if (!t || t.kind === "shot") throw new HttpError(400, `${kind} needs a sequence or the edit`);
      ({ data, warnings } = kind === "otio" ? exportOtio(project, t) : exportEdl(project, t));
      name = `${t.kind === "edit" ? "edit" : t.id}.${kind}`;
      if (kind === "edl") type = "text/plain; charset=utf-8";
    } else if (kind === "notes") {
      const r = renderRow(app, q.get("render") ?? "");
      const info = JSON.parse(r.info ?? "{}");
      const notes = review.notes(pid, { renderId: r.id }).filter((n) => !n.parent_id);
      ({ data, warnings } = exportNotesOtio(`${r.target} v${r.version}`, info.frames ?? 0, fps(info.rate ?? [30, 1]), `video.mp4`, notes));
      name = `${r.target.replace(":", "-")}-v${r.version}-notes.otio`;
    } else throw new HttpError(400, "kind must be lottie, otio, edl or notes");
    const text = typeof data === "string" ? data : canonicalJson(data);
    c.res.writeHead(200, { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "x-cograph-warnings": encodeURIComponent(JSON.stringify(warnings)) });
    c.res.end(text);
  });

  // ------------------------------------------------------------ remote workers

  route("POST", "/api/worker/claim", async (c) => {
    person(c.actor);
    const b = await json(c);
    const name = `worker:${String(b.name ?? "remote").slice(0, 40)}`;
    app.db.run("INSERT INTO workers (id, name, info, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET info = excluded.info, last_seen = excluded.last_seen", name, name, JSON.stringify(b.info ?? {}), now());
    const r = renders.claim(name);
    if (!r) return { job: null };
    const p = app.project(r.project_id);
    const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
    return { job: { ...publicRender(r), compareTo: r.draft ? null : renders.compareFor(r), sourceUrl: `/api/worker/source/${r.id}`, repoHasWorktree: !!t, project: p.id } };
  });
  route("GET", "/api/worker/source/:r", async (c) => {
    person(c.actor);
    const r = renderRow(app, c.params[0]);
    const p = app.project(r.project_id);
    const t = r.thread_id ? app.db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", r.thread_id) : null;
    c.res.writeHead(200, { "content-type": "application/x-tar" });
    if (r.draft) {
      // A draft renders the worktree as it is, without the binary assets.
      const root = t && existsSync(t.worktree) ? t.worktree : p.repo;
      const files = (await gitOk(root, ["ls-files", "--cached", "--others", "--exclude-standard"])).split("\n").filter(Boolean);
      const tar = spawn("tar", ["-c", "-C", root, "--", ...files]);
      tar.stdout.pipe(c.res);
    } else {
      const a = spawn("git", ["archive", "--format=tar", r.commit_sha!], { cwd: p.repo });
      a.stdout.pipe(c.res);
    }
    await new Promise((r_) => c.res.on("close", r_));
  });
  route("POST", "/api/worker/progress/:r", async (c) => {
    person(c.actor);
    const b = await json(c);
    const r = renderRow(app, c.params[0]);
    if (r.status !== "rendering") return { cancel: true };
    renders.update(r.id, { progress: Math.max(0, Math.min(1, Number(b.progress) || 0)) });
    return { cancel: false };
  });
  route("PUT", "/api/worker/result/:r", async (c) => {
    // The worker sends the review package as a tar stream.
    person(c.actor);
    const r = renderRow(app, c.params[0]);
    const dir = renderDir(app, r.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await new Promise<void>((resolve_, reject) => {
      const x = spawn("tar", ["-x", "-C", dir]);
      c.req.pipe(x.stdin);
      x.on("close", (code) => (code === 0 ? resolve_() : reject(new HttpError(400, "the package is not a valid tar stream"))));
    });
    const checks = JSON.parse(readFileSync(join(dir, "checks.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    renders.completeRemote(r.id, { checks, info: { frames: manifest.frames, width: manifest.width, height: manifest.height, proxyWidth: manifest.proxyWidth, proxyHeight: manifest.proxyHeight, rate: manifest.rate, hasAudio: manifest.hasAudio, seconds: manifest.seconds } });
    return { ok: true };
  });
  route("POST", "/api/worker/fail/:r", async (c) => {
    person(c.actor);
    const b = await json(c);
    renders.completeRemote(c.params[0], { error: String(b.error ?? "the worker failed") });
    return { ok: true };
  });
  route("GET", "/api/workers", (c) => { person(c.actor); return app.db.all<WorkerRow>("SELECT * FROM workers ORDER BY last_seen DESC").map((w): Worker => ({ ...w, info: JSON.parse(w.info) })); });

  // ------------------------------------------------------------ static

  const fontFiles = new Map<string, string>();
  for (const dir of ["/usr/share/fonts", "/usr/local/share/fonts"]) {
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/^DejaVu.*\.ttf$/.test(f)) fontFiles.set(f, p);
      }
    };
    walk(dir);
  }

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (!url.pathname.startsWith("/api/")) {
        if (url.pathname.startsWith("/fonts/")) {
          const f = fontFiles.get(basename(url.pathname));
          if (!f) throw new HttpError(404, "no such font");
          return serveFile(req, res, f, { cache: true, trusted: true });
        }
        const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        const f = inside(webRoot, rel);
        if (existsSync(f) && statSync(f).isFile()) return serveFile(req, res, f, { trusted: true });
        return serveFile(req, res, join(webRoot, "index.html"), { trusted: true });
      }
      const token = bearer(req, url);
      const actor = app.actorFor(token);
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === "GET" && req.method === "HEAD")) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        if (!actor && !r.open) throw new HttpError(401, "log in: give a token as a bearer token, a cookie or ?token=");
        const out = await r.h({ req, res, url, actor: actor!, params: m.slice(1).map(decodeURIComponent) });
        if (!res.headersSent && !res.writableEnded) send(res, 200, out ?? { ok: true });
        return;
      }
      throw new HttpError(404, `no route ${req.method} ${url.pathname}`);
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      const status = e instanceof HttpError ? e.status : errorStatus(e) ?? 500;
      if (status === 500) console.error(e);
      send(res, status, { error: errorMessage(e) });
    }
  };

  const wss = new WebSocketServer({ noServer: true });
  const onUpgrade = (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") { socket.destroy(); return; }
    const actor = app.actorFor(bearer(req, url));
    if (!actor || actor.kind !== "person") { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const off = app.hub.subscribe((e) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(e)); });
      const ping = setInterval(() => { if (ws.readyState === ws.OPEN) ws.ping(); }, 20_000);
      ws.on("close", () => { off(); clearInterval(ping); });
      ws.send(JSON.stringify({ type: "hello", actor }));
    });
  };

  // One HTTP server for each address. The set of addresses changes when a person changes how the fleet is served.
  const servers = new Map<string, Server>();
  const open = (host: string) => new Promise<void>((resolve_, reject) => {
    const server = createServer(handler);
    server.on("upgrade", onUpgrade);
    server.once("error", reject);
    server.listen(app.config.port, host, () => { server.off("error", reject); servers.set(host, server); resolve_(); });
  });
  const shut = (host: string) => {
    const server = servers.get(host);
    servers.delete(host);
    if (!server) return Promise.resolve();
    // The request that asked for the change is still open on this server. It finishes; the server stops taking new ones.
    return new Promise<void>((r) => { server.close(() => r()); server.closeIdleConnections(); setTimeout(r, 500); });
  };
  const listener: Listener = {
    get hosts() { return [...servers.keys()]; },
    async listen(next: string[]) {
      const before = [...servers.keys()];
      for (const h of before) if (!next.includes(h)) await shut(h);
      try {
        for (const h of next) if (!servers.has(h)) await open(h);
      } catch (e) {
        for (const h of [...servers.keys()]) if (!before.includes(h)) await shut(h);
        for (const h of before) if (!servers.has(h)) await open(h).catch(() => {});
        throw new HttpError(500, `cannot listen on ${next.join(", ")}: ${errorMessage(e)}`);
      }
    },
    close() {
      for (const server of servers.values()) { server.close(); server.closeAllConnections(); }
      servers.clear();
    },
  };
  await listener.listen(hosts);
  return listener;
}

/** The host name of the machine that sent a request: its reverse DNS name, or a name from its address. */
async function hostOf(req: IncomingMessage): Promise<string> {
  const ip = String(req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (ip === "127.0.0.1" || ip === "::1") return hostname();
  const names = await Promise.race([reverse(ip).catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), 2000))]);
  return names[0] ?? `client-${ip.replace(/[.:]/g, "-")}`;
}

function bearer(req: IncomingMessage, url: URL): string | null {
  const h = String(req.headers.authorization ?? "");
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const q = url.searchParams.get("token");
  if (q) return q;
  const cookie = /(?:^|;\s*)cograph_token=([^;]+)/.exec(String(req.headers.cookie ?? ""));
  return cookie ? decodeURIComponent(cookie[1]) : null;
}

export function publicThread(t: ThreadRow): Thread {
  const { token: _token, ...rest } = t;
  return { ...rest, meta: JSON.parse(t.meta ?? "{}") };
}

async function manifestAt(repo: string, commit: string): Promise<Record<string, { hash: string; kind: string; size: number }>> {
  const r = await git(repo, ["show", `${commit}:assets.json`]);
  if (r.code !== 0) return {};
  try { return JSON.parse(r.stdout).assets ?? {}; } catch { return {}; }
}

/** Each asset of the project store, with its size and the live branches that use it. */
async function assetExplorer(app: App, pid: string): Promise<StoreAsset[]> {
  const p = app.project(pid);
  const branches = (await gitOk(p.repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const live = new Set(app.threads(pid).filter((t) => t.state === "active" || t.state === "approved").map((t) => t.branch));
  const used = new Map<string, { branch: string; path: string }[]>();
  for (const b of branches) {
    if (b !== "main" && !live.has(b)) continue;
    const m = await manifestAt(p.repo, b);
    for (const [path, e] of Object.entries(m)) {
      if (!used.has(e.hash)) used.set(e.hash, []);
      used.get(e.hash)!.push({ branch: b, path });
    }
  }
  // An uncommitted manifest in a worktree also keeps its assets alive.
  for (const t of app.threads(pid)) {
    if (!existsSync(t.worktree)) continue;
    for (const [path, e] of Object.entries(readManifest(t.worktree).assets)) {
      const list = used.get(e.hash) ?? [];
      if (!list.some((x) => x.branch === t.branch)) list.push({ branch: t.branch, path });
      used.set(e.hash, list);
    }
  }
  // An artifact keeps its file alive too.
  for (const a of app.db.all<Pick<ArtifactRow, "hash" | "name">>("SELECT hash, name FROM artifacts WHERE project_id = ? AND removed = 0", pid)) {
    const list = used.get(a.hash) ?? [];
    list.push({ branch: "artifacts", path: a.name });
    used.set(a.hash, list);
  }
  const rows = app.db.all<AssetRow>("SELECT a.* FROM assets a JOIN project_assets pa ON pa.hash = a.hash WHERE pa.project_id = ? ORDER BY a.created DESC", pid);
  return rows.map((a): StoreAsset => ({ ...a, present: app.store.has(a.hash), branches: used.get(a.hash) ?? [] }));
}
