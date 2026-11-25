/**
 * The routes of the clients and the fleet: who the caller is, joining, the
 * serve mode, the join token and the fleet chat.
 */
import { hostname } from "node:os";
import { HttpError } from "../app.js";
import { SERVE_MODES, type ServeMode } from "../fleet.js";
import type { FleetChatLog, Me, Ok } from "../../api/types.js";
import { bearer, hostOf, json, person, type Ctx, type Route } from "./common.js";

function isServeMode(v: unknown): v is ServeMode {
  return (SERVE_MODES as unknown[]).includes(v);
}

function me(c: Ctx): Me {
  const { app } = c.s;
  const u = c.actor.userId ? app.db.get<{ host: string | null }>("SELECT host FROM users WHERE id = ?", c.actor.userId) : null;
  return { ...c.actor, host: u?.host ?? null, server: { agents: app.config.agents, autoReview: app.config.autoReview, version: "0.1.0", host: hostname() } };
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

async function chat(c: Ctx): Promise<Ok> {
  person(c.actor);
  const b = await json(c);
  const text = String(b.text ?? "").trim();
  if (!text) throw new HttpError(400, "write a message");
  c.s.fleetChat.send(text, c.actor);
  return { ok: true };
}

export const fleetRoutes: Route[] = [
  ["GET", "/api/me", me],
  ["POST", "/api/me/name", async (c) => {
    person(c.actor);
    const b = await json(c);
    return c.s.app.renameClient(c.actor.userId!, String(b.name ?? "").trim());
  }],
  ["GET", "/api/users", (c) => { person(c.actor); return c.s.app.users(); }],
  ["POST", "/api/join", join, true],
  ["GET", "/api/fleet", async (c) => { person(c.actor); return c.s.fleet.info(); }],
  ["POST", "/api/fleet/token", async (c) => {
    person(c.actor);
    const b = await json(c);
    c.s.fleet.setToken(typeof b.token === "string" ? b.token : null);
    return c.s.fleet.info();
  }],
  ["POST", "/api/fleet/mode", setMode],
  ["GET", "/api/fleet/chat", (c): FleetChatLog => { person(c.actor); return { messages: c.s.fleetChat.messages(), busy: c.s.fleetChat.busy }; }],
  ["POST", "/api/fleet/chat", chat],
  ["POST", "/api/fleet/chat/interrupt", async (c): Promise<Ok> => { person(c.actor); await c.s.fleetChat.interrupt(); return { ok: true }; }],
];
