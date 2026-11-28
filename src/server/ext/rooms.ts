/**
 * Rooms: the real-time part of extensions. A room belongs to one extension
 * and one project, and has a name (a document, a board). The people in a room
 * see each other (presence: a cursor, a selection), send messages that only
 * the people in the room get now, and append entries to the log of the room,
 * which the server keeps on disk. A person who comes later reads the log. A
 * log can be compacted into one entry, for example the state of a shared
 * document.
 *
 * Panels join a room through a WebSocket of the client. Actions and agents
 * read and write a room through the HTTP API, so an agent can add work to a
 * board that people have open.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../app.js";
import { HttpError } from "../app.js";
import { now } from "../db.js";
import type { ExtLoc } from "./registry.js";

export const ROOM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_ENTRY = 1024 * 1024;
const MAX_LOG = 32 * 1024 * 1024;
const COLORS = ["#ff48b0", "#82d8d5", "#ffe800", "#62a8e5", "#f15060", "#b48cff", "#7ee081", "#ff9f43"];

/** One entry of the log of a room. */
export interface RoomEntry { seq: number; at: string; by: string; data: unknown }

/** One person in a room, as the others see them. */
export interface Peer { id: string; name: string; color: string; presence: unknown }

/** A connection to a room: a WebSocket of a panel. */
export interface Member { peer: Peer; deliver(frame: unknown): void }

interface Room { file: string; log: RoomEntry[]; seq: number; bytes: number; members: Set<Member> }

const rooms = new Map<string, Room>();

/** The extension of a room: a user or fleet extension by its key, a project extension by its project and name (main and each thread share it). */
function extId(loc: ExtLoc): string {
  return loc.scope === "project" ? `p.${loc.projectId}.${loc.name}` : loc.key;
}

/** The folder of the rooms of one extension in one project. */
export function roomsDir(app: App, loc: ExtLoc, projectId: string | null): string {
  const id = createHash("sha256").update(`${extId(loc)}|${projectId ?? "-"}`).digest("hex").slice(0, 24);
  return join(app.config.home, "ext-rooms", id);
}

function checkName(name: string) {
  if (!ROOM_NAME_RE.test(name)) throw new HttpError(400, `"${name}" cannot be the name of a room: use letters, digits, ".", "_" and "-" (64 at most)`);
}

/** The room, loaded from disk at its first use. */
export function room(app: App, loc: ExtLoc, projectId: string | null, name: string): Room {
  checkName(name);
  const dir = roomsDir(app, loc, projectId);
  const file = join(dir, `${name}.jsonl`);
  const key = file;
  let r = rooms.get(key);
  if (r) return r;
  const log: RoomEntry[] = [];
  let bytes = 0;
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { log.push(JSON.parse(line) as RoomEntry); bytes += line.length; } catch { /* a line that a crash cut off */ }
    }
  }
  r = { file, log, seq: log.at(-1)?.seq ?? 0, bytes, members: new Set() };
  rooms.set(key, r);
  return r;
}

function broadcast(r: Room, frame: unknown, except?: Member) {
  for (const m of r.members) if (m !== except) m.deliver(frame);
}

/** Append an entry to the log, and give it to the others in the room. */
export function append(r: Room, by: string, data: unknown, from?: Member): RoomEntry {
  const text = JSON.stringify(data ?? null);
  if (text.length > MAX_ENTRY) throw new HttpError(413, "an entry of a room is at most 1 MB");
  if (r.bytes + text.length > MAX_LOG) throw new HttpError(413, "the log of the room is full (32 MB): compact it into one entry");
  const entry: RoomEntry = { seq: ++r.seq, at: now(), by, data: JSON.parse(text) };
  const line = JSON.stringify(entry);
  mkdirSync(join(r.file, ".."), { recursive: true });
  appendFileSync(r.file, line + "\n");
  r.log.push(entry);
  r.bytes += line.length;
  broadcast(r, { type: "append", from: from?.peer.id ?? null, entry }, from);
  return entry;
}

/** Put one entry in place of the entries up to `upto`: the state that they make. The entries after it stay. */
export function compact(r: Room, by: string, data: unknown, upto: number, from?: Member): RoomEntry {
  const text = JSON.stringify(data ?? null);
  if (text.length > MAX_LOG) throw new HttpError(413, "the state is too large");
  const keep = r.log.filter((e) => e.seq > upto);
  const entry: RoomEntry = { seq: Math.min(upto, r.seq), at: now(), by, data: JSON.parse(text) };
  r.log = [entry, ...keep];
  const lines = r.log.map((e) => JSON.stringify(e));
  mkdirSync(join(r.file, ".."), { recursive: true });
  writeFileSync(r.file, lines.join("\n") + "\n");
  r.bytes = lines.reduce((n, l) => n + l.length, 0);
  broadcast(r, { type: "compact", from: from?.peer.id ?? null, entry }, from);
  return entry;
}

/** Give a message to the others in the room now. It is not kept. */
export function send(r: Room, data: unknown, from: Member | null, by: string) {
  broadcast(r, { type: "message", from: from?.peer.id ?? null, by, data }, from ?? undefined);
}

export function peers(r: Room): Peer[] {
  return [...r.members].map((m) => m.peer);
}

/** A new person in the room: a peer with a color, the welcome with the log, and a join for the others. */
export function joinRoom(r: Room, name: string, deliver: (frame: unknown) => void): Member {
  const color = COLORS[parseInt(createHash("sha256").update(name).digest("hex").slice(0, 6), 16) % COLORS.length];
  const m: Member = { peer: { id: randomBytes(6).toString("hex"), name, color, presence: null }, deliver };
  deliver({ type: "welcome", self: m.peer, peers: peers(r), log: r.log, seq: r.seq });
  r.members.add(m);
  broadcast(r, { type: "join", peer: m.peer }, m);
  return m;
}

export function leave(r: Room, m: Member) {
  if (!r.members.delete(m)) return;
  broadcast(r, { type: "leave", id: m.peer.id });
}

export function setPresence(r: Room, m: Member, data: unknown) {
  m.peer.presence = data ?? null;
  broadcast(r, { type: "presence", id: m.peer.id, data: m.peer.presence }, m);
}

/** The rooms of one extension in one project: the documents, the boards. */
export function listRooms(app: App, loc: ExtLoc, projectId: string | null): { name: string; entries: number; bytes: number; updated: string; people: string[] }[] {
  const dir = roomsDir(app, loc, projectId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => {
    const r = room(app, loc, projectId, f.slice(0, -6));
    return { name: f.slice(0, -6), entries: r.log.length, bytes: r.bytes, updated: statSync(r.file).mtime.toISOString(), people: peers(r).map((p) => p.name) };
  }).sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Remove a room and its log. The people in it get a frame that says so. */
export function removeRoom(app: App, loc: ExtLoc, projectId: string | null, name: string) {
  const r = room(app, loc, projectId, name);
  broadcast(r, { type: "removed" });
  rmSync(r.file, { force: true });
  rooms.delete(r.file);
}

/** Forget the rooms in memory: the server stops. The logs stay on disk. */
export function forgetRooms() {
  rooms.clear();
}
