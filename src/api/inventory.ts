/**
 * The software inventory of a machine, and the apps of the fleet.
 *
 * `cograph probe` makes an Inventory. A worker sends it in `info.inventory`
 * with /api/worker/claim, and the server keeps it in the `workers` table.
 * GET /api/tools gives the apps of all machines as ToolRow rows.
 */
import * as z from "zod/mini";

const str = z.string();
const num = z.number();
const strOrNull = z.nullable(z.string());

/** How an agent controls an app: route 2, 3 or 4 of the research note. Route 1 (files) needs no app. */
export const ToolRoute = z.enum(["headless", "instance", "computer"]);
export type ToolRoute = z.infer<typeof ToolRoute>;

export const InventoryApp = z.object({
  /** The app ID of the table in src/node/apps.ts. */
  id: str,
  name: str,
  version: strOrNull,
  /** For example "studio" or "free" for DaVinci Resolve. */
  edition: strOrNull,
  path: strOrNull,
  /** Where the probe found the app: "system_profiler", "registry", "flatpak", "path", … */
  source: str,
  routes: z.array(ToolRoute),
  /** The plug-ins, add-ons and script panels of the app. */
  plugins: z.array(str),
});
export type InventoryApp = z.infer<typeof InventoryApp>;

export const License = z.object({ vendor: str, product: str, detail: str });
export type License = z.infer<typeof License>;

export const Capacity = z.object({
  /** Bytes. */
  memory: num,
  freeMemory: num,
  cpus: num,
  cpuModel: str,
  gpus: z.array(str),
  /** The maximum number of instances of each app ID that the worker allows. */
  instances: z.record(z.string(), num),
});
export type Capacity = z.infer<typeof Capacity>;

export const Inventory = z.object({
  host: str,
  platform: str,
  probed: str,
  apps: z.array(InventoryApp),
  /** The installed font families. */
  fonts: z.array(str),
  licenses: z.array(License),
  capacity: Capacity,
});
export type Inventory = z.infer<typeof Inventory>;

/** One app on one machine, from GET /api/tools. */
export const ToolRow = z.object({
  app: str,
  name: str,
  machine: str,
  platform: str,
  version: strOrNull,
  edition: strOrNull,
  routes: z.array(ToolRoute),
  plugins: z.array(str),
  /** The instances that the machine allows, and the free ones. Null for an app with no instance route. */
  instances: z.nullable(z.object({ max: num, free: num })),
  last_seen: str,
});
export type ToolRow = z.infer<typeof ToolRow>;

/** What a machine does in the fleet. A machine can do more than one thing. */
export const MachineRole = z.enum(["server", "client", "worker"]);
export type MachineRole = z.infer<typeof MachineRole>;

/**
 * The last update of a machine from the fleet page. `waiting`: a worker gets
 * the request with its next poll. `updating`: it pulls and builds cograph.
 * `restarting`: it starts again with the new build. `done` and `failed` end it.
 */
export const UpdateState = z.enum(["waiting", "updating", "restarting", "done", "failed"]);
export type UpdateState = z.infer<typeof UpdateState>;

export const MachineUpdate = z.object({
  state: UpdateState,
  message: str,
  /** When the state changed. */
  at: str,
});
export type MachineUpdate = z.infer<typeof MachineUpdate>;

/** One machine of the fleet, from GET /api/machines: the server, the clients and the workers on one host. */
export const Machine = z.object({
  /** The host name in lower case, with the rule of cleanName in src/server/app.ts. */
  key: str,
  name: str,
  /** True when one role of the machine is online. */
  online: z.boolean(),
  roles: z.array(z.object({
    role: MachineRole,
    online: z.boolean(),
    /** When the server last had news of a worker. Null for the server and for a client. */
    seen: strOrNull,
    /** The names of the clients on the machine, for the client role. */
    names: z.array(str),
  })),
  platform: strOrNull,
  /** When the machine last sent its inventory. */
  probed: strOrNull,
  capacity: z.nullable(Capacity),
  apps: z.array(InventoryApp),
  /** The commit of cograph that the machine runs, or null when it did not say. */
  commit: strOrNull,
  /** True when the fleet page can update cograph on the machine: the server, or a worker that runs a cograph that updates itself. */
  canUpdate: z.boolean(),
  update: z.nullable(MachineUpdate),
});
export type Machine = z.infer<typeof Machine>;
