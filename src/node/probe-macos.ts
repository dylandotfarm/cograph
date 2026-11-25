/**
 * The probe on macOS: system_profiler, Spotlight (mdfind), the Info.plist of
 * each app, and the Adobe .adbarg files.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appByBundle, appByName, appBySapCode } from "./apps.js";
import { editionOf, run, type Found } from "./probe-common.js";

export interface MacOptions {
  /** The folder for the cache of system_profiler. */
  cacheDir: string;
  /** Use a cache of system_profiler that is younger than this. 0 runs it again. */
  cacheMaxAgeMs: number;
}

/** The known apps in the JSON output of `system_profiler SPApplicationsDataType -json`. */
export function parseSystemProfiler(json: string): Found[] {
  const data: unknown = JSON.parse(json);
  const items = (data as { SPApplicationsDataType?: unknown }).SPApplicationsDataType;
  if (!Array.isArray(items)) return [];
  const out: Found[] = [];
  for (const it of items as Record<string, unknown>[]) {
    const name = typeof it._name === "string" ? it._name : "";
    const path = typeof it.path === "string" ? it.path : null;
    const app = appByName(name) ?? (path ? appByName(basename(path)) : undefined);
    if (!app) continue;
    out.push({ app, name, version: typeof it.version === "string" ? it.version : null, edition: editionOf(app.id, name), path, source: "system_profiler" });
  }
  return out;
}

/** The fields of an Adobe .adbarg file: one `--key=value` on each line. */
export function parseAdbarg(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/** The Adobe apps that the files in /Library/Application Support/Adobe/Uninstall name. */
export function adobeUninstall(dir = "/Library/Application Support/Adobe/Uninstall"): Found[] {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".adbarg")); } catch { return []; }
  const out: Found[] = [];
  for (const n of names) {
    let f: Record<string, string>;
    try { f = parseAdbarg(readFileSync(join(dir, n), "utf8")); } catch { continue; }
    const app = (f.sapCode ? appBySapCode(f.sapCode) : undefined) ?? (f.productName ? appByName(`Adobe ${f.productName}`) : undefined);
    if (!app) continue;
    out.push({ app, name: f.productName ?? app.name, version: f.productVersion ?? null, path: null, source: "adbarg" });
  }
  return out;
}

/** The output of system_profiler, from the cache when it is young. The command takes 10 to 60 seconds. */
async function systemProfiler(o: MacOptions): Promise<string | null> {
  const file = join(o.cacheDir, "system_profiler.json");
  try {
    if (o.cacheMaxAgeMs > 0 && Date.now() - statSync(file).mtimeMs < o.cacheMaxAgeMs) return readFileSync(file, "utf8");
  } catch { /* no cache yet */ }
  const out = await run("system_profiler", ["SPApplicationsDataType", "-json"], 180_000);
  if (out) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, out);
  }
  return out;
}

/** One key of the Info.plist of an app bundle. */
async function plistKey(app: string, key: string): Promise<string | null> {
  const out = await run("plutil", ["-extract", key, "raw", "-o", "-", join(app, "Contents", "Info.plist")], 5000);
  return out?.trim() || null;
}

/**
 * The Adobe apps that Spotlight finds. Spotlight is fast, so it finds an app
 * that a person installed after the cache of system_profiler.
 */
async function spotlight(): Promise<Found[]> {
  const out = await run("mdfind", ["kMDItemCFBundleIdentifier == 'com.adobe.*'"], 20_000);
  const found: Found[] = [];
  for (const path of (out ?? "").split("\n").filter((p) => p.endsWith(".app"))) {
    const id = await plistKey(path, "CFBundleIdentifier");
    const app = id ? appByBundle(id) : undefined;
    if (!app) continue;
    const name = basename(path, ".app");
    found.push({ app, name, version: await plistKey(path, "CFBundleShortVersionString"), edition: editionOf(app.id, name), path, source: "mdfind" });
  }
  return found;
}

/** The command-line program of an app bundle, for example aerender next to After Effects. */
export function bundleExe(found: Found): string | null {
  if (!found.path) return null;
  for (const exe of found.app.exes ?? []) {
    for (const p of [join(found.path, "Contents", "MacOS", exe), join(dirname(found.path), exe)]) if (existsSync(p)) return p;
  }
  return null;
}

export async function probeMacos(o: MacOptions): Promise<Found[]> {
  const sp = await systemProfiler(o);
  let fromProfiler: Found[] = [];
  try { fromProfiler = sp ? parseSystemProfiler(sp) : []; } catch { /* a cache that is not JSON */ }
  const all = [...fromProfiler, ...(await spotlight()), ...adobeUninstall()];
  for (const f of all) f.exe ??= bundleExe(f);
  return all;
}
