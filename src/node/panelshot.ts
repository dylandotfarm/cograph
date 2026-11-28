/**
 * A picture of an extension panel, so the agent that builds it can look at
 * it: a headless Chrome or Chromium opens the host page of the panel
 * (web/ext-host.html) and takes a screenshot.
 *
 * The browser is COGRAPH_CHROME, a Chrome or Chromium on the PATH, or the
 * Chromium that Playwright keeps in its cache.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NAMES = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"];
const MAC_APPS = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];

/** The Chromium of the Playwright cache with the highest version, or null. */
function playwrightChromium(): string | null {
  const cache = join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const d of dirs) {
    for (const rel of ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]) {
      const f = join(cache, d, rel);
      if (existsSync(f) && statSync(f).isFile()) return f;
    }
  }
  return null;
}

/** The path of a browser that can take the picture, or null. */
export function findChrome(): string | null {
  if (process.env.COGRAPH_CHROME && existsSync(process.env.COGRAPH_CHROME)) return process.env.COGRAPH_CHROME;
  for (const n of NAMES) {
    const r = spawnSync("which", [n], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  for (const f of MAC_APPS) if (existsSync(f)) return f;
  return playwrightChromium();
}

export interface ShotOptions {
  /** The address of the host page, with the login. */
  url: string;
  out: string;
  width: number;
  height: number;
  /** The time that the panel gets to load its data, in ms. */
  waitMs: number;
}

/** Take the picture. The promise fails with the error output of the browser. */
export function shootPanel(o: ShotOptions): Promise<void> {
  const chrome = findChrome();
  if (!chrome) return Promise.reject(new Error("no Chrome or Chromium on this machine: install one, or set COGRAPH_CHROME"));
  const args = [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--no-first-run", "--mute-audio",
    // The panel loads its data after the load event, so the picture waits for a time, not for the event.
    `--window-size=${o.width},${o.height}`, `--timeout=${o.waitMs}`, `--screenshot=${o.out}`, o.url,
  ];
  return new Promise((resolve_, reject) => {
    const p = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += String(d); });
    const timer = setTimeout(() => p.kill("SIGKILL"), o.waitMs + 30_000);
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && existsSync(o.out)) resolve_();
      else reject(new Error(`the browser failed (exit ${code}): ${err.trim().split("\n").slice(-5).join("\n")}`));
    });
  });
}

/** The address of the host page of a panel. */
export function hostUrl(server: string, token: string, ext: string, opts: { panel?: string; project?: string | null; thread?: string | null }): string {
  const q = new URLSearchParams({ ext, token });
  if (opts.panel) q.set("panel", opts.panel);
  if (opts.project) q.set("project", opts.project);
  if (opts.thread) q.set("thread", opts.thread);
  return `${server}/ext-host.html?${q}`;
}
