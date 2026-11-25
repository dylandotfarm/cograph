/**
 * The probe on Windows: the three Uninstall keys of the registry, winget and
 * Get-AppxPackage.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appByName } from "./apps.js";
import { editionOf, run, type Found } from "./probe-common.js";

export const UNINSTALL_KEYS = [
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
];

/**
 * The known apps in the output of `reg query <Uninstall key> /s`. Each
 * subkey is a line that starts with HKEY_, and its values follow on
 * indented lines: `    DisplayName    REG_SZ    Blender`.
 */
export function parseRegistry(text: string): Found[] {
  const out: Found[] = [];
  let entry: Record<string, string> = {};
  const flush = () => {
    const name = entry.DisplayName;
    const app = name ? appByName(name) : undefined;
    if (app) out.push({ app, name, version: entry.DisplayVersion || null, edition: editionOf(app.id, name), path: entry.InstallLocation?.replace(/\\+$/, "") || null, source: "registry" });
    entry = {};
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("HKEY_")) { flush(); continue; }
    const m = line.match(/^\s+(\S+)\s+REG_\w+\s+(.*)$/);
    if (m) entry[m[1]] = m[2].trim();
  }
  flush();
  return out;
}

/**
 * The known apps in the table that `winget list` prints. The columns have no
 * separator, so the place of each column comes from the header line, the one
 * above the line of dashes.
 */
export function parseWinget(text: string): Found[] {
  // winget writes its progress with carriage returns; keep the text after the last one on each line.
  const lines = text.split(/\n/).map((l) => l.split("\r").filter(Boolean).pop() ?? "");
  const dash = lines.findIndex((l) => /^-{10,}\s*$/.test(l.trim()));
  if (dash < 1) return [];
  const header = lines[dash - 1];
  const idAt = header.search(/\bId\b/), verAt = header.search(/\bVersion\b/), availAt = header.search(/\b(Available|Source)\b/);
  if (idAt < 0 || verAt < 0) return [];
  const out: Found[] = [];
  for (const line of lines.slice(dash + 1)) {
    const name = line.slice(0, idAt).trim();
    const app = name ? appByName(name) : undefined;
    if (!app) continue;
    const version = line.slice(verAt, availAt > verAt ? availAt : undefined).trim().split(/\s+/)[0] || null;
    out.push({ app, name, version, edition: editionOf(app.id, name), path: null, source: "winget" });
  }
  return out;
}

/** The known apps in `Get-AppxPackage | Select Name, Version, InstallLocation | ConvertTo-Json`. */
export function parseAppx(json: string): Found[] {
  const data: unknown = JSON.parse(json);
  const list = Array.isArray(data) ? data : [data];
  const out: Found[] = [];
  for (const p of list as Record<string, unknown>[]) {
    // A package name is "Publisher.App" (for example "SerifEuropeLtd.AffinityDesigner2"): match the last part too.
    const raw = typeof p?.Name === "string" ? p.Name : "";
    const name = raw.split(".").pop()!.replace(/([a-z])([A-Z0-9])/g, "$1 $2");
    const app = appByName(raw) ?? appByName(name);
    if (!app) continue;
    out.push({ app, name: raw, version: typeof p.Version === "string" ? p.Version : null, path: typeof p.InstallLocation === "string" ? p.InstallLocation : null, source: "appx" });
  }
  return out;
}

/** The command-line program in the install folder of an app, for example `Support Files\aerender.exe`. */
export function installExe(found: Found): string | null {
  if (!found.path) return null;
  for (const exe of found.app.exes ?? []) {
    for (const dir of [found.path, join(found.path, "Support Files"), join(found.path, "bin")]) {
      const p = join(dir, `${exe}.exe`);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

export async function probeWindows(): Promise<Found[]> {
  const all: Found[] = [];
  for (const key of UNINSTALL_KEYS) all.push(...parseRegistry((await run("reg", ["query", key, "/s"], 30_000)) ?? ""));
  all.push(...parseWinget((await run("winget", ["list", "--accept-source-agreements", "--disable-interactivity"], 60_000)) ?? ""));
  const appx = await run("powershell", ["-NoProfile", "-Command", "Get-AppxPackage | Select-Object Name, Version, InstallLocation | ConvertTo-Json -Compress"], 60_000);
  try { if (appx?.trim()) all.push(...parseAppx(appx)); } catch { /* not JSON */ }
  for (const f of all) f.exe ??= installExe(f);
  return all;
}
