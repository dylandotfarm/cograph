/**
 * Rooms in the SDK: `cograph.room(name)` joins a room of the extension in
 * the project, and `cograph.sharedDoc(name)` gives a Yjs document that each
 * person in the room edits at the same time. The log of the room keeps the
 * updates of the document, so a person who opens it later gets it all.
 */
import type * as YT from "yjs";
import { call, report, roomFrames } from "./core.js";

export interface RoomPeer { id: string; name: string; color: string; presence: unknown }
export interface RoomEntry { seq: number; at: string; by: string; data: unknown }
type Handler = (a: unknown, b?: unknown) => void;

interface Frame { type?: string; self?: RoomPeer; peers?: RoomPeer[]; log?: RoomEntry[]; seq?: number; peer?: RoomPeer; id?: string; data?: unknown; from?: string | null; by?: string; entry?: RoomEntry; message?: string }

export class Room {
  self: RoomPeer = { id: "", name: "", color: "", presence: null };
  readonly peers = new Map<string, RoomPeer>();
  log: RoomEntry[] = [];
  seq = 0;
  private handlers = new Map<string, Set<Handler>>();

  constructor(private readonly id: number, readonly name: string) {}

  private frame(f: Record<string, unknown>) { void call("room.send", { id: this.id, frame: f }); }
  private emit(type: string, a?: unknown, b?: unknown) {
    for (const f of this.handlers.get(type) ?? []) { try { f(a, b); } catch (e) { report("error", e); } }
  }

  /** A message for the others in the room now. It is not kept. */
  send(data: unknown) { this.frame({ t: "send", data }); }
  /** An entry of the log: the others get it now, and a person who comes later reads it. */
  append(data: unknown) {
    this.log.push({ seq: -1, at: new Date().toISOString(), by: this.self.name, data });
    this.frame({ t: "append", data });
  }
  /** What the others see of you: a cursor, a selection, a tool. */
  presence(data: unknown) { this.self.presence = data; this.frame({ t: "presence", data }); }
  /** One entry in place of the log up to now: the state that the log makes. */
  compact(data: unknown) { this.log = [{ seq: this.seq, at: new Date().toISOString(), by: this.self.name, data }]; this.frame({ t: "compact", data, upto: this.seq }); }
  /** Listen: "join", "leave", "presence", "message", "append", "compact", "removed", "closed", "error". */
  on(type: string, f: Handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(f);
    return () => this.handlers.get(type)?.delete(f);
  }
  leave() { roomFrames.delete(this.id); void call("room.leave", { id: this.id }); }

  /** A frame of the server. The welcome comes first, with the log. */
  handle(f: Frame) {
    const peer = (id?: string | null) => (id ? this.peers.get(id) : undefined);
    switch (f.type) {
      case "welcome":
        this.self = f.self!; this.log = f.log ?? []; this.seq = f.seq ?? 0;
        for (const p of f.peers ?? []) this.peers.set(p.id, p);
        return this.emit("welcome");
      case "join": this.peers.set(f.peer!.id, f.peer!); return this.emit("join", f.peer);
      case "leave": { const p = peer(f.id); this.peers.delete(f.id ?? ""); return this.emit("leave", p); }
      case "presence": { const p = peer(f.id); if (p) p.presence = f.data; return this.emit("presence", p); }
      case "message": return this.emit("message", f.data, peer(f.from) ?? { name: f.by });
      case "append": this.log.push(f.entry!); this.seq = Math.max(this.seq, f.entry!.seq); return this.emit("append", f.entry, peer(f.from));
      case "appended": this.seq = Math.max(this.seq, f.seq ?? 0); return;
      case "compact": this.log = [f.entry!, ...this.log.filter((e) => e.seq > f.entry!.seq)]; return this.emit("compact", f.entry);
      case "error": report("error", `room ${this.name}: ${f.message}`); return this.emit("error", f.message);
      default: return this.emit(f.type ?? "frame", f);
    }
  }
}

/** Join a room of this extension in the project. The answer comes with the log and the people in the room. */
export async function joinRoom(name: string): Promise<Room> {
  const id = await call("room.join", { name }) as number;
  const r = new Room(id, name);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the room ${name} did not answer`)), 15_000);
    roomFrames.set(id, (f) => {
      r.handle(f as Frame);
      if ((f as Frame).type === "welcome") { clearTimeout(timer); resolve(r); }
      if ((f as Frame).type === "closed") { clearTimeout(timer); reject(new Error(`the room ${name} closed`)); }
    });
  });
}

function toBase64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b: string): Uint8Array {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

/** The log of a room has this many entries before the first person in the room compacts it. */
const COMPACT_AT = 400;

/**
 * A Yjs document that each person in the room edits at the same time. Load
 * /ext-sdk/yjs.js before the SDK: it sets `Y`. An entry of the log is
 * { y: <a Yjs update, base64> }; an action can read and write the same
 * entries over the HTTP API.
 */
export async function sharedDoc(name: string): Promise<{ doc: YT.Doc; room: Room; Y: typeof YT }> {
  const Y = (window as unknown as { Y?: typeof YT }).Y;
  if (!Y) throw new Error("load /ext-sdk/yjs.js before /ext-sdk/cograph.js to use a shared document");
  const room = await joinRoom(name);
  const doc = new Y.Doc();
  const remote = {};
  const apply = (data: unknown) => {
    const y = (data as { y?: unknown } | null)?.y;
    if (typeof y === "string") Y.applyUpdate(doc, fromBase64(y), remote);
  };
  for (const e of room.log) apply(e.data);
  room.on("append", (e) => apply((e as RoomEntry).data));
  doc.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin === remote) return;
    room.append({ y: toBase64(u) });
    // The person with the first id compacts, so two people do not do it at the same time.
    const first = [room.self.id, ...room.peers.keys()].sort()[0] === room.self.id;
    if (first && room.log.length > COMPACT_AT) room.compact({ y: toBase64(Y.encodeStateAsUpdate(doc)) });
  });
  return { doc, room, Y };
}
