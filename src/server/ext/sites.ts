/**
 * A zip artifact as a website: the server opens the zip once into a folder,
 * and serves its files at /site/<capability>/<path>. A panel shows the site
 * in a frame, so a person sees each version that an agent delivers as the
 * site it is, with its scripts, its videos and its links.
 *
 * As for the panels, the address carries a signature in place of a login,
 * and the files go out with a sandbox policy: a site has no origin, and
 * cannot read the login of the client. Links in a site must be relative.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { App } from "../app.js";
import { HttpError } from "../app.js";
import type { ArtifactRow } from "../db.js";
import { inside, serveFile } from "../routes/common.js";
import { zipEntries, zipRead } from "../../node/zip.js";
import { capFor, keyOfCap } from "./registry.js";

const SITE_HEADERS = {
  "content-security-policy": "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};

function artifact(app: App, id: string): ArtifactRow {
  const a = app.db.get<ArtifactRow>("SELECT * FROM artifacts WHERE id = ? AND removed = 0", id);
  if (!a) throw new HttpError(404, "no such artifact");
  return a;
}

/** The folder of the open zip, and its root: the folder of index.html, when the zip has one top folder. */
function openSite(app: App, a: ArtifactRow): { dir: string; root: string } {
  const dir = join(app.config.home, "sites", a.hash.replace(/[^a-z0-9]/gi, "").slice(0, 40));
  if (!existsSync(join(dir, ".done"))) {
    if (!app.store.has(a.hash)) throw new HttpError(404, "the file of the artifact is not in the store");
    const buf = readFileSync(app.store.pathOf(a.hash));
    let entries;
    try { entries = zipEntries(buf); } catch (e) { throw new HttpError(400, `the artifact is not a zip that cograph can open: ${e instanceof Error ? e.message : String(e)}`); }
    const tmp = `${dir}.tmp-${process.pid}`;
    rmSync(tmp, { recursive: true, force: true });
    for (const e of entries) {
      const rel = normalize(e.name).replace(/^([/\\])+/, "");
      if (rel.startsWith("..") || rel.startsWith("__MACOSX")) continue;
      const f = join(tmp, rel);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, zipRead(buf, e));
    }
    writeFileSync(join(tmp, ".done"), "");
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
  }
  return { dir, root: siteRoot(dir) };
}

/** The folder that holds index.html: the top of the zip, or the one folder in it. */
function siteRoot(dir: string): string {
  if (existsSync(join(dir, "index.html"))) return dir;
  const dirs = readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isDirectory());
  if (dirs.length === 1 && existsSync(join(dir, dirs[0], "index.html"))) return join(dir, dirs[0]);
  return dir;
}

/** The address of the site of an artifact, for a panel. */
export function siteOf(app: App, id: string): { url: string; entry: string | null } {
  const a = artifact(app, id);
  const { root } = openSite(app, a);
  return { url: `/site/${capFor(app, `a.${a.id}`)}/`, entry: existsSync(join(root, "index.html")) ? "index.html" : null };
}

export function serveSiteFile(app: App, req: IncomingMessage, res: ServerResponse, url: URL) {
  const m = /^\/site\/([^/]+)\/(.*)$/.exec(url.pathname);
  if (!m) throw new HttpError(404, "no such site");
  const key = keyOfCap(app, decodeURIComponent(m[1]));
  const { root } = openSite(app, artifact(app, key.slice(2)));
  let f = inside(root, decodeURIComponent(m[2]) || "index.html");
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
  return serveFile(req, res, f, { trusted: true, cache: true, headers: SITE_HEADERS });
}
