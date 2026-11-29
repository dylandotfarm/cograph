/**
 * The routes of the clients and the fleet: who the caller is, joining, the
 * serve mode and the join token. The project agent changes these too, when a
 * person asks it in words.
 */
import { hostname } from "node:os";
import { HttpError } from "../app.js";
import { SERVE_MODES, type ServeMode } from "../fleet.js";
import { listMachines, renameMachine } from "../machines.js";
import { serverCommit, updateFleet, updateMachine } from "../update.js";
import type { Me } from "../../api/types.js";
import { bearer, hostOf, json, person, type Ctx, type Route } from "./common.js";

function isServeMode(v: unknown): v is ServeMode {
  return (SERVE_MODES as unknown[]).includes(v);
}

function me(c: Ctx): Me {
  const { app } = c.s;
  const u = c.actor.userId ? app.db.get<{ host: string | null }>("SELECT host FROM users WHERE id = ?", c.actor.userId) : null;
  return { ...c.actor, host: u?.host ?? null, server: { agents: app.config.agents, autoReview: app.config.autoReview, version: "0.1.0", host: hostname(), commit: serverCommit() } };
}

// A machine joins with the join token of the fleet and gets a login token of its own.
async function join(c: Ctx) {
  if (!c.s.fleet.isToken(bearer(c.req, c.url))) throw new HttpError(401, "that is not the join token of this fleet");
  const b = await json(c);
  const host = typeof b.host === "string" && b.host.trim() ? b.host.trim() : await hostOf(c.req);
  return c.s.app.join(host);
}

async function setMode(c: Ctx) {
  person(c.actor);
  const b = await json(c);
  if (!isServeMode(b.mode)) throw new HttpError(400, `the mode must be ${SERVE_MODES.join(", ")}`);
  return c.s.fleet.setMode(b.mode);
}

export const fleetRoutes: Route[] = [
  ["GET", "/api/me", me],
  ["POST", "/api/me/name", async (c) => {
    person(c.actor);
    const b = await json(c);
    return c.s.app.renameClient(c.actor.userId!, String(b.name ?? "").trim());
  }],
  ["GET", "/api/users", (c) => { person(c.actor); return c.s.app.users(); }],
  ["GET", "/api/machines", (c) => { person(c.actor); return listMachines(c.s.app); }],
  ["POST", "/api/machines/:key/name", async (c) => {
    person(c.actor);
    const b = await json(c);
    renameMachine(c.s.app, c.params[0], String(b.name ?? "").trim());
    return listMachines(c.s.app).find((m) => m.key === c.params[0])!;
  }],
  // Pull and build cograph on a machine, then start it again. The answer comes before the update ends; a "clients" event tells each change.
  ["POST", "/api/machines/:key/update", (c) => { person(c.actor); return updateMachine(c.s, c.params[0]); }],
  ["POST", "/api/fleet/update", (c) => { person(c.actor); return updateFleet(c.s); }],
  ["POST", "/api/join", join, true],
  ["GET", "/api/fleet", async (c) => { person(c.actor); return c.s.fleet.info(); }],
  ["POST", "/api/fleet/token", async (c) => {
    person(c.actor);
    const b = await json(c);
    c.s.fleet.setToken(typeof b.token === "string" ? b.token : null);
    return c.s.fleet.info();
  }],
  ["POST", "/api/fleet/mode", setMode],
];
