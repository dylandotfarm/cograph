/**
 * Update cograph on the machines of the fleet from the fleet page.
 *
 * The server pulls and builds its own checkout, then starts again (see
 * src/node/update.ts). A render worker gets the request with its next poll of
 * /api/worker/claim, updates its own checkout, reports the result, and starts
 * again. A client runs no cograph process, so it has nothing to update; a
 * browser loads the new client when the server starts again.
 */
import { hostname } from "node:os";
import { checkAnswer } from "../api/check.js";
import { MachineUpdate, type UpdateState } from "../api/inventory.js";
import { errorMessage } from "../node/errors.js";
import { checkoutCommit, supervised, updateCheckout } from "../node/update.js";
import { HttpError, type App } from "./app.js";
import { listMachines, machineKeyOf } from "./machines.js";
import type { CoreServices } from "./routes/common.js";

/** The commit of cograph that this server runs. It is the same for each server of this process: they run one checkout. */
let running: string | null = null;

export function serverCommit(): string | null {
  return running;
}

/** The setting that holds the update state of the server, or of the workers of one machine. */
function stateKey(who: "server" | { worker: string }): string {
  return who === "server" ? "update:server" : `update:worker:${who.worker}`;
}

/** The last update of the server, or of the workers of the machine `key`. */
export function updateOf(app: App, who: "server" | { worker: string }): MachineUpdate | null {
  const raw = app.db.setting(stateKey(who));
  if (!raw) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  const r = checkAnswer(MachineUpdate, data);
  return r.ok ? r.data : null;
}

function setUpdate(app: App, who: "server" | { worker: string }, state: UpdateState, message: string) {
  const u: MachineUpdate = { state, message, at: new Date().toISOString() };
  app.db.setSetting(stateKey(who), JSON.stringify(u));
  app.hub.emit({ type: "clients" });
}

/**
 * Read the commit that the server runs, and end an update that the last
 * process started: it restarted into this process, or it stopped before the end.
 */
export async function startUpdates(s: CoreServices) {
  running = await checkoutCommit();
  const u = updateOf(s.app, "server");
  if (u?.state === "restarting") setUpdate(s.app, "server", "done", `runs ${running ?? "a build that is not a git checkout"}`);
  else if (u?.state === "updating") setUpdate(s.app, "server", "failed", "the server stopped before the update was done");
}

/** Pull and build the checkout of the server, then start the server again. The request returns before the pull ends. */
export function updateServer(s: CoreServices): MachineUpdate {
  const { app, fleet } = s;
  if (fleet.updating) throw new HttpError(409, "the server updates already");
  fleet.updating = true;
  setUpdate(app, "server", "updating", "pulls and builds cograph");
  updateCheckout(running, fleet.checkout)
    .then((r) => {
      if (!r.restart) return setUpdate(app, "server", "done", `already up to date at ${r.to}`);
      if (!supervised() || !fleet.restart) return setUpdate(app, "server", "done", `built ${r.to}. Start cograph again to run it: this server did not start from bin/cograph`);
      setUpdate(app, "server", "restarting", `starts again with ${r.to}`);
      // Give the answer and the event time to reach the clients.
      setTimeout(() => fleet.restart?.(), 500);
    })
    .catch((e: unknown) => setUpdate(app, "server", "failed", errorMessage(e)))
    .finally(() => { fleet.updating = false; });
  return updateOf(app, "server")!;
}

/** Ask the workers of a machine to update with their next poll. */
function requestWorker(app: App, key: string): MachineUpdate {
  setUpdate(app, { worker: key }, "waiting", "updates when the worker asks for its next job");
  return updateOf(app, { worker: key })!;
}

/** Update cograph on one machine of the fleet. */
export function updateMachine(s: CoreServices, key: string): MachineUpdate {
  const m = listMachines(s.app).find((x) => x.key === key);
  if (!m) throw new HttpError(404, `the fleet has no machine ${key}`);
  if (!m.canUpdate) throw new HttpError(400, `${m.name} runs no cograph process that can update itself. Update cograph there by hand: git pull, then npm run build`);
  // A worker on the server machine shares the checkout of the server, so it does not pull at the same time.
  return key === machineKeyOf(hostname()) ? updateServer(s) : requestWorker(s.app, key);
}

/** Update each online worker that can update itself, then the server. */
export function updateFleet(s: CoreServices): MachineUpdate {
  const serverKey = machineKeyOf(hostname());
  for (const m of listMachines(s.app)) {
    const worker = m.roles.find((r) => r.role === "worker");
    if (m.key !== serverKey && m.canUpdate && worker?.online) requestWorker(s.app, m.key);
  }
  return updateServer(s);
}

/** The answer to a claim of a worker: true when the worker must update now. */
export function workerShouldUpdate(app: App, name: string, info: { commit?: unknown; canUpdate?: unknown }): boolean {
  const key = machineKeyOf(name);
  const u = updateOf(app, { worker: key });
  if (!u) return false;
  if (u.state === "restarting" && typeof info.commit === "string") setUpdate(app, { worker: key }, "done", `runs ${info.commit}`);
  // A worker does not ask for a job while it updates. A claim now means that it stopped, or crashed, before its report.
  if (u.state === "updating") setUpdate(app, { worker: key }, "failed", "the worker stopped before the update was done");
  if (u.state !== "waiting" || info.canUpdate !== true) return false;
  setUpdate(app, { worker: key }, "updating", "pulls and builds cograph");
  return true;
}

/** A worker reports the end of its update. */
export function workerUpdated(app: App, name: string, b: Record<string, unknown>) {
  const key = machineKeyOf(name);
  const to = typeof b.to === "string" ? b.to : "?";
  if (typeof b.error === "string") setUpdate(app, { worker: key }, "failed", b.error);
  else if (b.restart === true) setUpdate(app, { worker: key }, "restarting", `starts again with ${to}`);
  else if (b.restart === "manual") setUpdate(app, { worker: key }, "done", `built ${to}. Start the worker again to run it: it did not start from bin/cograph`);
  else setUpdate(app, { worker: key }, "done", `already up to date at ${to}`);
}
