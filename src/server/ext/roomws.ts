/**
 * The WebSocket of a room: /ws/room?ext=<key>&project=<id>&room=<name>.
 * The client opens one for each room that a panel joins, and passes the
 * frames to the panel and back.
 *
 * A frame from the client is { t, data, upto? }: t is "send" (a message for
 * the others now), "append" (an entry of the log), "presence" (the cursor or
 * the selection of the person) or "compact" (one entry in place of the log up
 * to `upto`). The server answers an append with { type: "appended", seq }.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { App } from "../app.js";
import { errorMessage } from "../../node/errors.js";
import { bearer } from "../routes/common.js";
import { locate } from "./registry.js";
import { append, compact, joinRoom, leave, room, send, setPresence, type Member } from "./rooms.js";

const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

interface Frame { t?: unknown; data?: unknown; upto?: unknown }

function handle(r: ReturnType<typeof room>, m: Member, f: Frame, ws: WebSocket) {
  try {
    if (f.t === "send") send(r, f.data, m, m.peer.name);
    else if (f.t === "presence") setPresence(r, m, f.data);
    else if (f.t === "append") ws.send(JSON.stringify({ type: "appended", seq: append(r, m.peer.name, f.data, m).seq }));
    else if (f.t === "compact") compact(r, m.peer.name, f.data, typeof f.upto === "number" ? f.upto : r.seq, m);
  } catch (e) {
    ws.send(JSON.stringify({ type: "error", message: errorMessage(e) }));
  }
}

/** Take the upgrade of a WebSocket of a room. False when the path is not /ws/room. */
export function roomUpgrade(app: App, req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname !== "/ws/room") return false;
  const actor = app.actorFor(bearer(req, url));
  let target: ReturnType<typeof room>;
  try {
    if (!actor) throw new Error("log in");
    const loc = locate(app, url.searchParams.get("ext") ?? "");
    target = room(app, loc, url.searchParams.get("project") || loc.projectId, url.searchParams.get("room") ?? "");
  } catch (e) {
    socket.write(`HTTP/1.1 ${actor ? 400 : 401} Bad Request\r\n\r\n${errorMessage(e)}`);
    socket.destroy();
    return true;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const m = joinRoom(target, actor!.name, (frame) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame)); });
    ws.on("message", (raw) => {
      let f: Frame;
      try { f = JSON.parse(String(raw)) as Frame; } catch { return; }
      handle(target, m, f, ws);
    });
    const ping = setInterval(() => { if (ws.readyState === ws.OPEN) ws.ping(); }, 20_000);
    ws.on("close", () => { clearInterval(ping); leave(target, m); });
  });
  return true;
}
