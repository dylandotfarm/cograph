/**
 * The HTTP API, the WebSocket of events, and the static files of the client.
 *
 * The routes are in routes/: one module for each part of the API. Each route
 * gets the services of the server in its context.
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { HttpError, PKG_ROOT } from "./app.js";
import { clientClose, clientOpen } from "./machines.js";
import type { Listener } from "./fleet.js";
import { errorMessage, errorStatus } from "../node/errors.js";
import type { HelloEvent } from "../api/types.js";
import { bearer, inside, send, serveFile, type Handler, type Route, type Services } from "./routes/common.js";
import { fleetRoutes } from "./routes/fleet.js";
import { projectRoutes } from "./routes/projects.js";
import { threadRoutes } from "./routes/threads.js";
import { spaceRoutes } from "./routes/space.js";
import { renderRoutes } from "./routes/renders.js";
import { reviewRoutes } from "./routes/review.js";
import { changeRoutes } from "./routes/changes.js";
import { workerRoutes } from "./routes/workers.js";
import { skillRoutes } from "./routes/skills.js";
import { extensionRoutes } from "./routes/extensions.js";
import { serveExtFile, unwatchAll, watchHome } from "./ext/serve.js";
import { roomUpgrade } from "./ext/roomws.js";
import { serveSiteFile } from "./ext/sites.js";
import { roomRoutes } from "./routes/rooms.js";
import { extChatRoutes } from "./routes/extchat.js";
import { secretRoutes } from "./routes/secrets.js";

export type { Services };
export { publicThread } from "./app.js";

interface CompiledRoute {
  method: string;
  re: RegExp;
  h: Handler;
  open: boolean;
}

function compile(routes: Route[]): CompiledRoute[] {
  return routes.map(([method, path, h, open = false]) => ({ method, re: new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, open }));
}

/** The DejaVu fonts of this machine, by file name. The client draws its labels with them. */
function dejaVuFonts(): Map<string, string> {
  const fontFiles = new Map<string, string>();
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/^DejaVu.*\.ttf$/.test(f)) fontFiles.set(f, p);
    }
  };
  for (const dir of ["/usr/share/fonts", "/usr/local/share/fonts"]) walk(dir);
  return fontFiles;
}

/** A file of the client, a DejaVu font, or index.html for each other path. */
function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL, fontFiles: Map<string, string>) {
  const webRoot = join(PKG_ROOT, "dist", "web");
  if (url.pathname.startsWith("/fonts/")) {
    const f = fontFiles.get(basename(url.pathname));
    if (!f) throw new HttpError(404, "no such font");
    // The panels of extensions have no origin, and a font loads with CORS.
    return serveFile(req, res, f, { cache: true, trusted: true, headers: { "access-control-allow-origin": "*" } });
  }
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const f = inside(webRoot, rel);
  if (existsSync(f) && statSync(f).isFile()) return serveFile(req, res, f, { trusted: true });
  return serveFile(req, res, join(webRoot, "index.html"), { trusted: true });
}

function makeHandler(s: Services, routes: CompiledRoute[]) {
  const fontFiles = dejaVuFonts();
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/ext/")) return serveExtFile(s.app, req, res, url);
      if (url.pathname.startsWith("/site/")) return serveSiteFile(s.app, req, res, url);
      if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url, fontFiles);
      const actor = s.app.actorFor(bearer(req, url));
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === "GET" && req.method === "HEAD")) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        if (!actor && !r.open) throw new HttpError(401, "log in: give a token as a bearer token, a cookie or ?token=");
        const out = await r.h({ s, req, res, url, actor: actor!, params: m.slice(1).map(decodeURIComponent) });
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
}

/** The WebSocket at /ws: each event of the hub goes to each person. */
function makeUpgrade(s: Services) {
  const wss = new WebSocketServer({ noServer: true });
  return (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (roomUpgrade(s.app, req, socket, head)) return;
    if (url.pathname !== "/ws") { socket.destroy(); return; }
    const actor = s.app.actorFor(bearer(req, url));
    if (!actor || actor.kind !== "person") { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const off = s.app.hub.subscribe((e) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(e)); });
      const ping = setInterval(() => { if (ws.readyState === ws.OPEN) ws.ping(); }, 20_000);
      const userId = actor.userId;
      if (userId) clientOpen(s.app, userId);
      ws.on("close", () => { off(); clearInterval(ping); if (userId) clientClose(s.app, userId); });
      const hello: HelloEvent = { type: "hello", actor };
      ws.send(JSON.stringify(hello));
    });
  };
}

/** One HTTP server for each address. The set of addresses changes when a person changes how the fleet is served. */
function makeListener(port: number, handler: ReturnType<typeof makeHandler>, onUpgrade: ReturnType<typeof makeUpgrade>): Listener {
  const servers = new Map<string, Server>();
  const open = (host: string) => new Promise<void>((resolve_, reject) => {
    const server = createServer(handler);
    server.on("upgrade", onUpgrade);
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); servers.set(host, server); resolve_(); });
  });
  const shut = (host: string) => {
    const server = servers.get(host);
    servers.delete(host);
    if (!server) return Promise.resolve();
    // The request that asked for the change is still open on this server. It finishes; the server stops taking new ones.
    return new Promise<void>((r) => { server.close(() => r()); server.closeIdleConnections(); setTimeout(r, 500); });
  };
  return {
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
      // A recursive watch of Linux holds the process open: the server stops it.
      unwatchAll();
    },
  };
}

export async function startHttp(s: Services, hosts: string[]): Promise<Listener> {
  const routes = compile([
    ...fleetRoutes, ...projectRoutes, ...threadRoutes, ...spaceRoutes, ...renderRoutes, ...reviewRoutes, ...changeRoutes, ...workerRoutes, ...skillRoutes, ...extensionRoutes, ...roomRoutes, ...extChatRoutes, ...secretRoutes,
  ]);
  watchHome(s.app);
  const listener = makeListener(s.app.config.port, makeHandler(s, routes), makeUpgrade(s));
  await listener.listen(hosts);
  return listener;
}
