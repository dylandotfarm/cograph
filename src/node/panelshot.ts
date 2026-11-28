/**
 * A picture of an extension panel, so the agent that builds it can look at
 * it: a headless Chrome or Chromium opens the host page of the panel
 * (web/ext-host.html), and the DevTools protocol takes the screenshot.
 *
 * The browser is COGRAPH_CHROME, a Chrome or Chromium on the PATH, or the
 * Chromium that Playwright keeps in its cache.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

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

/** Start the browser with a DevTools port, and give the address of its WebSocket. */
function launch(chrome: string, profile: string, o: ShotOptions): Promise<{ p: ChildProcess; ws: string }> {
  const args = [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--no-first-run", "--mute-audio",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${o.width},${o.height}`, "about:blank",
  ];
  return new Promise((resolve_, reject) => {
    const p = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => {
      err += String(d);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) resolve_({ p, ws: m[1] });
    });
    p.on("error", reject);
    p.on("close", (code) => reject(new Error(`the browser stopped (exit ${code}): ${err.trim().split("\n").slice(-5).join("\n")}`)));
  });
}

/** A small client of the DevTools protocol: send a command, and wait for its answer or for an event. */
function devtools(ws: WebSocket) {
  let id = 0;
  const waits = new Map<number, (v: unknown) => void>();
  const events = new Map<string, () => void>();
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as { id?: number; result?: unknown; error?: { message: string }; method?: string };
    if (m.id !== undefined) waits.get(m.id)?.(m.error ? new Error(m.error.message) : m.result);
    else if (m.method) events.get(m.method)?.();
  });
  return {
    send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
      const n = ++id;
      return new Promise((resolve_, reject) => {
        waits.set(n, (v) => (v instanceof Error ? reject(v) : resolve_(v)));
        ws.send(JSON.stringify({ id: n, method, params }));
      });
    },
    once: (method: string) => new Promise<void>((r) => events.set(method, r)),
  };
}

/**
 * Take the picture. The page loads, the panel gets the time to load its
 * data, and then the browser draws a new frame for the picture. (The
 * --screenshot flag of Chrome can take the picture before the frame of the
 * panel paints, and give an empty page.)
 */
export async function shootPanel(o: ShotOptions): Promise<void> {
  const chrome = findChrome();
  if (!chrome) throw new Error("no Chrome or Chromium on this machine: install one, or set COGRAPH_CHROME");
  const profile = mkdtempSync(join(tmpdir(), "cograph-shot-"));
  const { p, ws: browserWs } = await launch(chrome, profile, o);
  const timer = setTimeout(() => p.kill("SIGKILL"), o.waitMs + 60_000);
  try {
    const port = new URL(browserWs).port;
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const page = pages.find((x) => x.type === "page");
    if (!page) throw new Error("the browser has no page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
    const cdp = devtools(ws);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });
    const loaded = cdp.once("Page.loadEventFired");
    await cdp.send("Page.navigate", { url: o.url });
    await loaded;
    await new Promise((r) => setTimeout(r, o.waitMs));
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" }) as { data: string };
    writeFileSync(o.out, Buffer.from(shot.data, "base64"));
    ws.close();
  } finally {
    clearTimeout(timer);
    p.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true });
  }
}

/** The address of the host page of a panel. */
export function hostUrl(server: string, token: string, ext: string, opts: { panel?: string; project?: string | null; thread?: string | null }): string {
  const q = new URLSearchParams({ ext, token });
  if (opts.panel) q.set("panel", opts.panel);
  if (opts.project) q.set("project", opts.project);
  if (opts.thread) q.set("thread", opts.thread);
  return `${server}/ext-host.html?${q}`;
}
