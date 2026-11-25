/**
 * `cograph probe`: find the creative software on this machine.
 *
 * Each OS has its own probe module. This module merges what they find, adds
 * the programs on the PATH, the routes, the plug-ins, the fonts, the licenses
 * and the capacity, and gives one Inventory. Section 5 of
 * docs/research/creative-tool-control.md is the plan.
 */
import { cpus, freemem, hostname, totalmem } from "node:os";
import { join } from "node:path";
import type { Inventory, InventoryApp } from "../api/inventory.js";
import { routesOn } from "./apps.js";
import { systemFontFamilies } from "./fonts.js";
import { mergeFound, type Found } from "./probe-common.js";
import { gpus, instanceLimits, licenses, pluginsOf } from "./probe-extras.js";
import { pathApps, probeLinux } from "./probe-linux.js";
import { probeMacos } from "./probe-macos.js";
import { probeWindows } from "./probe-windows.js";

/** A worker and the server probe their machine at the start and then each hour. */
export const PROBE_EVERY_MS = 3600_000;

/** The folder of the worker on each machine: its asset cache, its config and the cache of the probe. */
export function workerHome(): string {
  return join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".cograph-worker");
}

export interface ProbeOptions {
  platform?: NodeJS.Platform;
  /** Run system_profiler again, and do not use its cache. */
  fresh?: boolean;
  /** The config of the worker, with the `instances` object. */
  configFile?: string;
  cacheDir?: string;
}

/** The age at which the probe runs system_profiler again: it takes up to a minute. */
const PROFILER_CACHE_MS = 6 * 3600_000;

/** The apps of the probe of one OS, with the programs on the PATH. */
async function foundApps(platform: NodeJS.Platform, o: ProbeOptions): Promise<Found[]> {
  const cacheDir = o.cacheDir ?? join(workerHome(), "probe");
  const own = platform === "darwin" ? await probeMacos({ cacheDir, cacheMaxAgeMs: o.fresh ? 0 : PROFILER_CACHE_MS })
    : platform === "win32" ? await probeWindows()
    : await probeLinux();
  return mergeFound([...own, ...(await pathApps())]);
}

/** An app of the inventory: its routes on this OS, and its plug-ins. */
export async function inventoryApp(f: Found, platform: NodeJS.Platform): Promise<InventoryApp> {
  return {
    id: f.app.id,
    name: f.app.name,
    version: f.version,
    edition: f.edition ?? null,
    path: f.path,
    source: f.source,
    routes: routesOn(f.app, platform, !!f.exe),
    plugins: await pluginsOf(f, platform),
  };
}

export async function probe(o: ProbeOptions = {}): Promise<Inventory> {
  const platform = o.platform ?? process.platform;
  const found = await foundApps(platform, o);
  const apps: InventoryApp[] = [];
  for (const f of found) apps.push(await inventoryApp(f, platform));
  apps.sort((a, b) => a.name.localeCompare(b.name));
  return {
    host: hostname(),
    platform,
    probed: new Date().toISOString(),
    apps,
    fonts: systemFontFamilies(),
    licenses: await licenses(platform),
    capacity: {
      memory: totalmem(),
      freeMemory: freemem(),
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model.trim() ?? "",
      gpus: await gpus(platform),
      instances: instanceLimits(apps, o.configFile ?? join(workerHome(), "config.json")),
    },
  };
}
