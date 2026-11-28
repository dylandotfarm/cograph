/**
 * The rooms of extensions over HTTP, for actions and agents: list the rooms,
 * read one, append an entry, send a message, compact the log, remove a room.
 * The people with the room open get each change at once.
 */
import type { Ok } from "../../api/types.js";
import type { RoomInfo, RoomState, RoomEntryOut } from "../../api/extensions.js";
import { locate } from "../ext/registry.js";
import { append, compact, listRooms, peers, removeRoom, room, send } from "../ext/rooms.js";
import { json, type Ctx, type Route } from "./common.js";

/** The extension and the project of a room request: the project of the query, or of the thread of an agent. */
function where(c: Ctx) {
  const loc = locate(c.s.app, c.params[0]);
  const agentThread = c.actor.kind === "agent" && c.actor.threadId ? c.s.app.thread(c.actor.threadId) : null;
  const projectId = c.url.searchParams.get("project") || agentThread?.project_id || loc.projectId;
  return { loc, projectId };
}

function target(c: Ctx) {
  const { loc, projectId } = where(c);
  return room(c.s.app, loc, projectId, c.params[1]);
}

export const roomRoutes: Route[] = [
  ["GET", "/api/extensions/:key/rooms", (c): RoomInfo[] => { const w = where(c); return listRooms(c.s.app, w.loc, w.projectId); }],
  ["GET", "/api/extensions/:key/rooms/:room", (c): RoomState => { const r = target(c); return { log: r.log, seq: r.seq, peers: peers(r) }; }],
  ["POST", "/api/extensions/:key/rooms/:room/append", async (c): Promise<RoomEntryOut> => append(target(c), c.actor.name, (await json(c)).data)],
  ["POST", "/api/extensions/:key/rooms/:room/send", async (c): Promise<Ok> => { send(target(c), (await json(c)).data, null, c.actor.name); return { ok: true }; }],
  ["POST", "/api/extensions/:key/rooms/:room/compact", async (c): Promise<RoomEntryOut> => {
    const r = target(c);
    const b = await json(c);
    return compact(r, c.actor.name, b.data, typeof b.upto === "number" ? b.upto : r.seq);
  }],
  ["DELETE", "/api/extensions/:key/rooms/:room", (c): Ok => { const w = where(c); removeRoom(c.s.app, w.loc, w.projectId, c.params[1]); return { ok: true }; }],
];
