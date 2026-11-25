/**
 * What the probe reads next to the apps: the plug-ins of each app, the
 * licenses, the GPUs, and the number of instances that the worker allows.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { License } from "../api/inventory.js";
import { onPath, run, type Found } from "./probe-common.js";

/** The file extensions of a plug-in or a script. The name of a plug-in is its file name without the extension. */
const PLUGIN_EXT = /\.(plugin|aex|bundle|aaxplugin|jsx|jsxbin|xlib|pyp)$/i;

/**
 * The plug-ins in a folder: each file or bundle with a plug-in extension,
 * down to `depth` folders. With `dirs`, each folder at the top is a plug-in
 * too (Cinema 4D puts each plug-in in its own folder).
 */
export function pluginNames(dir: string, depth = 2, dirs = false): string[] {
  const out = new Set<string>();
  const walk = (d: string, level: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith(".")) continue;
      const p = join(d, n);
      let isDir = false;
      try { isDir = statSync(p).isDirectory(); } catch { continue; }
      if (PLUGIN_EXT.test(n)) out.add(n.replace(PLUGIN_EXT, ""));
      else if (isDir && dirs && level === 0) out.add(n);
      else if (isDir && level < depth) walk(p, level + 1);
    }
  };
  walk(dir, 0);
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** The folder of an app: the folder of a macOS bundle, or the install folder on Windows. */
function appFolder(f: Found): string | null {
  if (!f.path) return null;
  return f.path.endsWith(".app") ? dirname(f.path) : f.path;
}

/** The plug-in folders of an app on this machine, and whether each plug-in there is a folder. */
export function pluginDirs(f: Found, platform: NodeJS.Platform, home = process.env.HOME ?? ""): [string, boolean][] {
  const dir = appFolder(f);
  const win = platform === "win32";
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  switch (f.app.id) {
    case "com.adobe.AfterEffects": {
      const support = dir && win ? join(dir, "Support Files") : dir;
      return [
        ...(support ? [[join(support, "Plug-ins"), false], [join(support, "Scripts", "ScriptUI Panels"), false]] as [string, boolean][] : []),
        [win ? "C:\\Program Files\\Adobe\\Common\\Plug-ins\\7.0\\MediaCore" : "/Library/Application Support/Adobe/Common/Plug-ins/7.0/MediaCore", false],
      ];
    }
    case "com.maxon.cinema4d": {
      const prefs = win ? join(appData, "Maxon") : join(home, "Library", "Preferences", "Maxon");
      let user: string[] = [];
      try { user = readdirSync(prefs).map((n) => join(prefs, n, "plugins")); } catch { /* no preferences yet */ }
      return [...(dir ? [join(dir, "plugins")] : []), ...user].map((d) => [d, true]);
    }
    case "com.avid.ProTools":
      return [[win ? "C:\\Program Files\\Common Files\\Avid\\Audio\\Plug-Ins" : "/Library/Application Support/Avid/Audio/Plug-Ins", false]];
    default:
      return [];
  }
}

/** The Python that asks Blender for its add-ons, and prints them on one line after a marker. */
const BLENDER_ADDONS = "import addon_utils, json; print('COGRAPH_ADDONS ' + json.dumps(sorted({m.__name__ for m in addon_utils.modules()})))";

/** The add-ons in the output of Blender with BLENDER_ADDONS. */
export function parseBlenderAddons(text: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith("COGRAPH_ADDONS "));
  if (!line) return [];
  try {
    const v: unknown = JSON.parse(line.slice("COGRAPH_ADDONS ".length));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

/** The plug-ins of an app: Blender answers for itself, and the other apps have folders. */
export async function pluginsOf(f: Found, platform: NodeJS.Platform): Promise<string[]> {
  if (f.app.id === "org.blenderfoundation.blender") {
    if (!f.exe) return [];
    return parseBlenderAddons((await run(f.exe, ["-b", "--python-expr", BLENDER_ADDONS], 120_000)) ?? "");
  }
  const all = new Set<string>();
  for (const [d, dirs] of pluginDirs(f, platform)) for (const n of pluginNames(d, 3, dirs)) all.add(n);
  return [...all].sort((a, b) => a.localeCompare(b));
}

/**
 * The Maxon licenses in the output of `mx1 license list`. The format is not
 * documented: each line that is not a header or a rule is one license, and
 * its first column (up to two spaces or a tab) is the product.
 */
export function parseMx1(text: string): License[] {
  const out: License[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[-=\s]+$/.test(line) || /^(product|name|license)s?\b.*\b(status|expir|type)/i.test(line)) continue;
    const [product, ...rest] = line.split(/\t|\s{2,}/);
    out.push({ vendor: "Maxon", product, detail: rest.join(" ").trim() });
  }
  return out;
}

export async function licenses(platform: NodeJS.Platform): Promise<License[]> {
  const mx1 = onPath("mx1") ?? [
    platform === "win32" ? "C:\\Program Files\\Maxon\\Tools\\mx1.exe" : "/Library/Application Support/Maxon/Tools/mx1",
  ].find((p) => existsSync(p));
  if (!mx1) return [];
  return parseMx1((await run(mx1, ["license", "list"], 30_000)) ?? "");
}

/** The GPU names in `system_profiler SPDisplaysDataType -json`. */
export function parseMacGpus(json: string): string[] {
  const v = (JSON.parse(json) as { SPDisplaysDataType?: { sppci_model?: unknown }[] }).SPDisplaysDataType ?? [];
  return v.map((g) => g.sppci_model).filter((x): x is string => typeof x === "string");
}

/** The GPU names of this machine. */
export async function gpus(platform: NodeJS.Platform): Promise<string[]> {
  const lines = (s: string | null) => (s ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (platform === "darwin") {
    try { return parseMacGpus((await run("system_profiler", ["SPDisplaysDataType", "-json"], 60_000)) ?? "{}"); } catch { return []; }
  }
  if (platform === "win32") return lines(await run("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"], 30_000));
  const nvidia = lines(await run("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]));
  if (nvidia.length) return nvidia;
  return lines(await run("lspci", [])).filter((l) => /VGA|3D controller|Display controller/.test(l)).map((l) => l.replace(/^\S+\s+[^:]+:\s*/, ""));
}

/**
 * The maximum number of instances of each app. The `instances` object of the
 * config of the worker sets it; an app with the instance route gets 1 when
 * the config does not name it.
 */
export function instanceLimits(apps: { id: string; routes: string[] }[], configFile: string): Record<string, number> {
  let set: Record<string, unknown> = {};
  try {
    const c: unknown = JSON.parse(readFileSync(configFile, "utf8"));
    const i = (c as { instances?: unknown }).instances;
    if (i && typeof i === "object") set = i as Record<string, unknown>;
  } catch { /* no config */ }
  const out: Record<string, number> = {};
  for (const a of apps) {
    const n = set[a.id];
    if (typeof n === "number" && n >= 0) out[a.id] = Math.floor(n);
    else if (a.routes.includes("instance")) out[a.id] = 1;
  }
  return out;
}
