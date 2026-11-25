/**
 * The software of the fleet. Each worker sends its inventory with
 * /api/worker/claim, the server probes its own machine, and the `workers`
 * table keeps the last inventory of each machine in `info.inventory`.
 */
import { hostname } from "node:os";
import { checkAnswer } from "../api/check.js";
import { Inventory, type ToolRow } from "../api/inventory.js";
import type { CatalogSkill } from "../api/types.js";
import { PROBE_EVERY_MS, probe } from "../node/probe.js";
import { canonicalAppId } from "../node/apps.js";
import { errorMessage } from "../node/errors.js";
import { cleanName, type App } from "./app.js";
import { now, type WorkerRow } from "./db.js";

/** The id of the row of the server machine in the `workers` table. */
export function serverMachineId(): string {
  return `server:${cleanName(hostname()) || "server"}`;
}

/**
 * Write the info of a machine. A claim without an inventory keeps the
 * inventory that the machine sent before: a worker sends it only at the start
 * and each hour, not at each claim.
 */
export function saveMachine(app: App, id: string, info: Record<string, unknown>) {
  const old = app.db.get<WorkerRow>("SELECT * FROM workers WHERE id = ?", id);
  let merged = info;
  if (info.inventory === undefined && old) {
    const before: unknown = JSON.parse(old.info);
    const inv = (before as { inventory?: unknown }).inventory;
    if (inv !== undefined) merged = { ...info, inventory: inv };
  }
  app.db.run("INSERT INTO workers (id, name, info, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET info = excluded.info, last_seen = excluded.last_seen", id, id, JSON.stringify(merged), now());
}

/** Probe this machine and keep the result as the row of the server. */
export async function probeServer(app: App): Promise<void> {
  const inventory = await probe();
  saveMachine(app, serverMachineId(), { platform: inventory.platform, cpus: inventory.capacity.cpus, inventory });
}

/** Probe the server machine now and each hour, as a worker does. A probe that fails does not stop the server. */
export function startServerProbe(app: App): () => void {
  const once = () => probeServer(app).catch((e) => console.error(`cograph: the probe of this machine failed: ${errorMessage(e)}`));
  void once();
  const timer = setInterval(once, PROBE_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** The inventory of a row of the `workers` table, or null when it has none or it does not match the schema. */
export function inventoryOf(w: WorkerRow): Inventory | null {
  const info: unknown = JSON.parse(w.info);
  const inv = (info as { inventory?: unknown }).inventory;
  if (inv === undefined) return null;
  const r = checkAnswer(Inventory, inv);
  return r.ok ? r.data : null;
}

/** Each app of each machine of the fleet, by app name, then by machine. */
export function fleetTools(app: App): ToolRow[] {
  const rows: ToolRow[] = [];
  for (const w of app.db.all<WorkerRow>("SELECT * FROM workers ORDER BY last_seen DESC")) {
    const inv = inventoryOf(w);
    if (!inv) continue;
    const machine = w.id.replace(/^(worker|server):/, "");
    for (const a of inv.apps) {
      const max = inv.capacity.instances[a.id];
      rows.push({
        app: a.id, name: a.name, machine, platform: inv.platform, version: a.version, edition: a.edition, routes: a.routes, plugins: a.plugins,
        // The worker runs no app instances yet (step 5 of the plan), so each instance that it allows is free.
        instances: a.routes.includes("instance") && max !== undefined ? { max, free: max } : null,
        last_seen: w.last_seen,
      });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.machine.localeCompare(b.machine));
}

/** The apps of the fleet, or null when no machine has sent an inventory yet. */
export function fleetToolsOrNull(app: App): ToolRow[] | null {
  const hasInventory = app.db.all<WorkerRow>("SELECT * FROM workers").some((w) => inventoryOf(w) !== null);
  return hasInventory ? fleetTools(app) : null;
}

/**
 * Whether the fleet can run a skill now: one route of the skill works. A
 * skill may name an app by its bundle ID or flatpak ID too. The
 * file route needs no app. The headless and computer routes need a machine
 * with an app of the skill and that route. The instance route also needs a
 * free instance. Null when there is no inventory to say.
 */
export function canRunOn(skill: Pick<CatalogSkill, "apps" | "routes">, tools: ToolRow[] | null): boolean | null {
  if (!tools) return null;
  const want = new Set(skill.apps.map((a) => canonicalAppId(a).toLowerCase()));
  const hasApp = (t: ToolRow) => want.has(t.app.toLowerCase());
  return skill.routes.some((r) => {
    if (r === "file") return true;
    return tools.some((t) => hasApp(t) && t.routes.includes(r) && (r !== "instance" || (t.instances?.free ?? 0) > 0));
  });
}
