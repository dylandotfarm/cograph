/**
 * The machines of the fleet. A machine is one host: the server, a client
 * that joined from a browser or a terminal, a render worker, or more than one
 * of them. GET /api/machines lists each machine with its roles, its status
 * and its last inventory.
 */
import { hostname } from "node:os";
import type { Capacity, InventoryApp, Machine, MachineRole } from "../api/inventory.js";
import { cleanName, HttpError, type App } from "./app.js";
import type { WorkerRow } from "./db.js";
import { inventoryOf } from "./tools.js";
import { serverCommit, updateOf } from "./update.js";

/** An idle worker asks for a job each 3 seconds. A worker that the server did not see for a minute is gone, or busy with a long render. */
export const WORKER_FRESH_MS = 60_000;

/** The key of a host name: the rule of cleanName, in lower case. */
export function machineKeyOf(name: string): string {
  return cleanName(name).toLowerCase();
}

/** The setting that holds the name a person gave to a machine. */
function nameKey(key: string): string {
  return `machine-name:${key}`;
}

/** Give a machine a name of its own. An empty name gives the machine back the name of its host. */
export function renameMachine(app: App, key: string, name: string) {
  if (!listMachines(app).some((m) => m.key === key)) throw new HttpError(404, `the fleet has no machine ${key}`);
  if (name.length > 64) throw new HttpError(400, "a machine name may have 64 characters or less");
  app.db.setSetting(nameKey(key), name);
  app.hub.emit({ type: "clients" });
}

/** Count an open WebSocket of a client. The hub tells the clients when the client comes online. */
export function clientOpen(app: App, userId: string) {
  const n = app.online.get(userId) ?? 0;
  app.online.set(userId, n + 1);
  if (n === 0) app.hub.emit({ type: "clients" });
}

/** Count a WebSocket of a client that closed. The hub tells the clients when the client goes offline. */
export function clientClose(app: App, userId: string) {
  const n = (app.online.get(userId) ?? 1) - 1;
  if (n > 0) { app.online.set(userId, n); return; }
  app.online.delete(userId);
  app.hub.emit({ type: "clients" });
}

/** A machine while the list is made. */
interface Draft {
  machine: Machine;
  /** The time of the inventory in `machine`, to keep the newest. */
  probedAt: number;
}

function draftOf(out: Map<string, Draft>, name: string): Draft {
  const key = machineKeyOf(name) || "unknown";
  let d = out.get(key);
  if (!d) {
    d = { machine: { key, name: cleanName(name) || name, online: false, roles: [], platform: null, probed: null, capacity: null, apps: [], commit: null, canUpdate: false, update: null }, probedAt: -1 };
    out.set(key, d);
  }
  return d;
}

function addRole(d: Draft, role: MachineRole, online: boolean, seen: string | null, name?: string) {
  let r = d.machine.roles.find((x) => x.role === role);
  if (!r) { r = { role, online: false, seen: null, names: [] }; d.machine.roles.push(r); }
  r.online ||= online;
  if (seen && (!r.seen || seen > r.seen)) r.seen = seen;
  if (name && !r.names.includes(name)) r.names.push(name);
  d.machine.online ||= online;
}

/** Keep the inventory of a row of the `workers` table when it is newer than the one the machine has. */
function addInventory(d: Draft, w: WorkerRow) {
  const inv = inventoryOf(w);
  const info: unknown = JSON.parse(w.info);
  const { platform, commit, canUpdate } = info as { platform?: unknown; commit?: unknown; canUpdate?: unknown };
  if (!d.machine.platform && typeof platform === "string") d.machine.platform = platform;
  // The rows come newest first, so the first worker row that says it gives the commit.
  if (!w.id.startsWith("server:") && !d.machine.commit && typeof commit === "string") {
    d.machine.commit = commit;
    d.machine.canUpdate ||= canUpdate === true;
  }
  if (!inv) return;
  const at = new Date(inv.probed).getTime() || 0;
  if (at <= d.probedAt) return;
  d.probedAt = at;
  const capacity: Capacity = inv.capacity;
  const apps: InventoryApp[] = [...inv.apps].sort((a, b) => a.name.localeCompare(b.name));
  Object.assign(d.machine, { platform: inv.platform, probed: inv.probed, capacity, apps });
}

/** Each machine of the fleet. The server is first; the online machines come next, then the others by name. */
export function listMachines(app: App, at = Date.now()): Machine[] {
  const out = new Map<string, Draft>();
  const server = draftOf(out, hostname());
  addRole(server, "server", true, null);
  for (const w of app.db.all<WorkerRow>("SELECT * FROM workers ORDER BY last_seen DESC")) {
    const isServer = w.id.startsWith("server:");
    const d = isServer ? server : draftOf(out, w.id.replace(/^worker:/, ""));
    if (!isServer) addRole(d, "worker", at - new Date(w.last_seen).getTime() < WORKER_FRESH_MS, w.last_seen);
    addInventory(d, w);
  }
  for (const u of app.users()) {
    if (!u.host) continue;
    addRole(draftOf(out, u.host), "client", app.online.has(u.id), null, u.name);
  }
  for (const d of out.values()) {
    d.machine.name = app.db.setting(nameKey(d.machine.key)) || d.machine.name;
    if (d.machine.roles.some((r) => r.role === "worker")) d.machine.update = updateOf(app, { worker: d.machine.key });
  }
  Object.assign(server.machine, { commit: serverCommit(), canUpdate: true, update: updateOf(app, "server") });
  return [...out.values()].map((d) => d.machine).sort((a, b) =>
    Number(b === server.machine) - Number(a === server.machine) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}
