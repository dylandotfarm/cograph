/**
 * What the probe modules of each OS share: a found app, and a way to run a
 * command that may not exist.
 */
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { KnownApp } from "./apps.js";

/** An app that the probe found, before the probe adds the routes and the plug-ins. */
export interface Found {
  app: KnownApp;
  /** The name that the OS gives, for example "Adobe After Effects 2026". */
  name: string;
  version: string | null;
  edition?: string | null;
  path: string | null;
  source: string;
  /** The command-line program of the app, when the probe found one. */
  exe?: string | null;
}

/**
 * Run a command and give its standard output, or null when the command does
 * not exist, fails, or runs longer than the timeout.
 */
export function run(cmd: string, args: string[], timeoutMs = 20_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** The edition of an app from its name: DaVinci Resolve Studio has the Python API, and the free app does not. */
export function editionOf(appId: string, name: string): string | null {
  if (appId === "com.blackmagic-design.DaVinciResolve") return /studio/i.test(name) ? "studio" : "free";
  if (/\(beta\)/i.test(name)) return "beta";
  return null;
}

/** The full path of a program on the PATH, as `command -v` gives it, or null. */
export function onPath(exe: string, path = process.env.PATH ?? ""): string | null {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, exe + ext);
      try { if (existsSync(p) && statSync(p).isFile()) return p; } catch { /* not readable */ }
    }
  }
  return null;
}

/** The first version number in a text, for example "4.2.1" in "Blender 4.2.1 (hash abc)". */
export function versionIn(text: string | null | undefined): string | null {
  return text?.match(/\d+(\.\d+)+/)?.[0] ?? null;
}

/** Compare two version numbers part by part: below 0 when a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/\D+/).filter(Boolean).map(Number), pb = b.split(/\D+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Keep one entry for each app and edition. When a machine has two versions
 * of an app, keep the newest. A later source fills a version, a path or a
 * program that the first source did not give.
 */
export function mergeFound(list: Found[]): Found[] {
  const out = new Map<string, Found>();
  for (const f of list) {
    const key = `${f.app.id}\u0000${f.edition ?? ""}`;
    const had = out.get(key);
    if (!had) { out.set(key, { ...f }); continue; }
    if (f.version && had.version && compareVersions(f.version, had.version) > 0) {
      out.set(key, { ...f, exe: f.exe ?? had.exe });
      continue;
    }
    had.version ??= f.version;
    had.path ??= f.path;
    had.exe ??= f.exe;
  }
  return [...out.values()];
}
