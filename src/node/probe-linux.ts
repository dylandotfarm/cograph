/**
 * The probe on Linux: flatpak, snap and the .desktop files. The probe of
 * each OS also looks for the programs on the PATH (`command -v`): see pathApps.
 */
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { KNOWN_APPS, appByExe, appByName, appByPackage } from "./apps.js";
import { editionOf, onPath, run, versionIn, type Found } from "./probe-common.js";

/** The known apps in the output of `flatpak list --app --columns=application,version,name`. Each line has tab-separated columns. */
export function parseFlatpak(text: string): Found[] {
  const out: Found[] = [];
  for (const line of text.split("\n")) {
    const [id, version, name] = line.split("\t").map((s) => s.trim());
    if (!id) continue;
    const app = appByPackage("flatpak", id) ?? (name ? appByName(name) : undefined);
    if (!app) continue;
    out.push({ app, name: name || id, version: version || null, path: null, source: "flatpak", exe: null });
  }
  return out;
}

/** The known apps in the table that `snap list` prints: Name, Version, Rev, Tracking, Publisher, Notes. */
export function parseSnap(text: string): Found[] {
  const out: Found[] = [];
  for (const line of text.split("\n").slice(1)) {
    const [name, version] = line.trim().split(/\s+/);
    const app = name ? appByPackage("snap", name) : undefined;
    if (!app) continue;
    out.push({ app, name, version: version || null, path: null, source: "snap", exe: null });
  }
  return out;
}

/** The Name and Exec keys of the [Desktop Entry] group of a .desktop file. */
export function parseDesktop(text: string): { name: string | null; exec: string | null } {
  let group = "", name: string | null = null, exec: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const g = line.match(/^\[(.+)\]$/);
    if (g) { group = g[1]; continue; }
    if (group !== "Desktop Entry") continue;
    const m = line.match(/^(Name|Exec)=(.*)$/);
    if (m && m[1] === "Name") name ??= m[2].trim();
    if (m && m[1] === "Exec") exec ??= m[2].trim();
  }
  return { name, exec };
}

export const DESKTOP_DIRS = () => [
  "/usr/share/applications", "/usr/local/share/applications", join(process.env.HOME ?? "", ".local/share/applications"),
  "/var/lib/flatpak/exports/share/applications", "/var/lib/snapd/desktop/applications",
];

/** The known apps that a .desktop file names, by its Name key or by the program of its Exec key. */
export function desktopApps(dirs = DESKTOP_DIRS()): Found[] {
  const out: Found[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith(".desktop")); } catch { continue; }
    for (const n of names) {
      let d: ReturnType<typeof parseDesktop>;
      try { d = parseDesktop(readFileSync(join(dir, n), "utf8")); } catch { continue; }
      const prog = d.exec?.split(/\s+/)[0]?.replace(/^"|"$/g, "") ?? "";
      const app = (d.name ? appByName(d.name) : undefined) ?? (prog ? appByExe(basename(prog)) : undefined);
      if (!app) continue;
      out.push({ app, name: d.name ?? app.name, version: null, edition: editionOf(app.id, d.name ?? ""), path: join(dir, n), source: "desktop" });
    }
  }
  return out;
}

/** The known apps with a program on the PATH. The first program of an app with a version argument gives the version. */
export async function pathApps(path = process.env.PATH ?? ""): Promise<Found[]> {
  const out: Found[] = [];
  for (const app of KNOWN_APPS) {
    for (const exe of app.exes ?? []) {
      const p = onPath(exe, path);
      if (!p) continue;
      const version = app.versionArg && exe === app.exes![0] ? versionIn(await run(p, [app.versionArg], 15_000)) : null;
      out.push({ app, name: app.name, version, path: p, source: "path", exe: p });
      break;
    }
  }
  return out;
}

export async function probeLinux(): Promise<Found[]> {
  return [
    ...parseFlatpak((await run("flatpak", ["list", "--app", "--columns=application,version,name"])) ?? ""),
    ...parseSnap((await run("snap", ["list"])) ?? ""),
    ...desktopApps(),
  ];
}
