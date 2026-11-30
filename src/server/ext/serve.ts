/**
 * The files of the panels, and the watch that loads a panel again when an
 * agent changes its files.
 *
 * A panel is a page in a sandboxed frame with no origin of its own. Its
 * address is /ext/<capability>/<file>: the capability is the key of the
 * extension and a signature, so the address works with no login (a frame
 * with no origin sends no cookie) and only the server can make one. The
 * files go out with a sandbox policy, so a panel that a person opens
 * outside its frame also has no origin, and cannot read the login of the
 * client.
 */
import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { App } from "../app.js";
import { HttpError } from "../app.js";
import { inside, serveFile } from "../routes/common.js";
import { homeExtDir, keyOfCap, locate } from "./registry.js";

const PANEL_HEADERS = {
  // A panel holds the login of the person, so it loads and sends nothing outside this server.
  "content-security-policy": "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'self'",
  // A frame with no origin loads a module script or fetches a file of its own folder with CORS.
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};

export function serveExtFile(app: App, req: IncomingMessage, res: ServerResponse, url: URL) {
  const m = /^\/ext\/([^/]+)\/(.*)$/.exec(url.pathname);
  if (!m) throw new HttpError(404, "no such extension file");
  const loc = locate(app, keyOfCap(app, decodeURIComponent(m[1])));
  const f = inside(loc.dir, decodeURIComponent(m[2]) || "index.html");
  return serveFile(req, res, f, { trusted: true, headers: PANEL_HEADERS });
}

/** The folders that the server watches, by path. */
const watched = new Map<string, FSWatcher>();

/** Tell the clients when a file changes in `dir`, at most once each 300 ms for each extension. */
function watchDir(app: App, dir: string, scope: { projectId?: string; threadId?: string }) {
  if (watched.has(dir) || !existsSync(dir)) return;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  try {
    const w = watch(dir, { recursive: true }, (_event, file) => {
      const name = String(file ?? "").split(/[\\/]/)[0];
      if (!name || timers.has(name)) return;
      timers.set(name, setTimeout(() => { timers.delete(name); app.hub.emit({ type: "extensions", ...scope, name }); }, 300));
    });
    w.on("error", () => { w.close(); watched.delete(dir); });
    w.unref();
    watched.set(dir, w);
  } catch {
    // A system with no recursive watch: the clients load the panels again after `cograph ext check`.
  }
}

/** Watch the user and fleet extensions. */
export function watchHome(app: App) {
  watchDir(app, homeExtDir(app), {});
}

/** Watch the project extensions of a source folder: main of a project, or the worktree of a thread. */
export function watchProject(app: App, root: string, projectId: string, threadId: string | null) {
  // An archived thread loses its worktree: stop the watches of folders that are gone.
  for (const [dir, w] of watched) {
    if (!existsSync(dir)) { w.close(); watched.delete(dir); }
  }
  watchDir(app, join(root, "extensions"), { projectId, threadId: threadId ?? undefined });
}

/** Stop each watch: the server stops. */
export function unwatchAll() {
  for (const w of watched.values()) w.close();
  watched.clear();
}
