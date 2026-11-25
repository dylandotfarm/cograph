/**
 * The commands for the software of the fleet: `cograph probe` finds the
 * apps of this machine, and `cograph tools` lists the apps of all machines.
 * The worker uses InventoryFeed to send its inventory at the start and each hour.
 */
import * as z from "zod/mini";
import { ToolRow, type Inventory } from "../api/inventory.js";
import { errorMessage } from "../node/errors.js";
import { PROBE_EVERY_MS, probe } from "../node/probe.js";
import { api } from "./api.js";

/** `cograph probe [--fresh]`: print the inventory of this machine as JSON. */
export async function cmdProbe(fresh: boolean): Promise<number> {
  console.log(JSON.stringify(await probe({ fresh }), null, 2));
  return 0;
}

/** The text table of `cograph tools`: one line for each app on each machine. */
export function toolsTable(rows: ToolRow[]): string {
  if (!rows.length) return "no machine of the fleet has sent an inventory yet";
  const head = ["APP", "ID", "MACHINE", "VERSION", "ROUTES", "FREE"];
  const lines = rows.map((r) => [
    r.name + (r.edition ? ` (${r.edition})` : ""), r.app, `${r.machine} (${r.platform})`, r.version ?? "?",
    r.routes.join(",") || "-", r.instances ? `${r.instances.free}/${r.instances.max}` : "-",
  ]);
  const width = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)));
  return [head, ...lines].map((l) => l.map((c, i) => (i === l.length - 1 ? c : c.padEnd(width[i]))).join("  ")).join("\n");
}

/** `cograph tools [--app ID] [--json]`: the apps of the fleet. */
export async function cmdTools(app: string | undefined, json: boolean): Promise<number> {
  let rows = await api("GET", "/api/tools", z.array(ToolRow));
  if (app) rows = rows.filter((r) => r.app === app || r.name.toLowerCase() === app.toLowerCase());
  console.log(json ? JSON.stringify(rows, null, 2) : toolsTable(rows));
  return 0;
}

/**
 * The inventory of a worker for its claims. The probe runs in the background
 * at the start and each hour; the claim after the probe carries the result,
 * and the claims between carry none, so the server keeps the last one.
 */
export class InventoryFeed {
  private ready: Inventory | null = null;
  private running = false;
  private next = 0;

  constructor(private readonly everyMs = PROBE_EVERY_MS, private readonly run: () => Promise<Inventory> = () => probe()) {}

  /** The inventory to send with this claim, or undefined. It starts a probe when one is due. */
  take(): Inventory | undefined {
    if (!this.running && !this.ready && Date.now() >= this.next) {
      this.running = true;
      this.next = Date.now() + this.everyMs;
      this.run().then((inv) => { this.ready = inv; }, (e) => console.error(`the probe failed: ${errorMessage(e)}`)).finally(() => { this.running = false; });
    }
    return this.ready ?? undefined;
  }

  /** The server has the inventory that take gave. */
  sent() {
    this.ready = null;
  }
}
