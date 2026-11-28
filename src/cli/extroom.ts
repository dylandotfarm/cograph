/**
 * `cograph ext room`, `cograph ext items` and `cograph ext bundle`: the
 * parts of `cograph ext` that join an agent to the panels that people have
 * open.
 *
 * - room: read the log of a room, or write to it. A person with the room
 *   open sees an entry at once, so an agent can add work to a board.
 * - items: the items that the extension gives to the @ menu of the chat.
 * - bundle: bundle the script of a panel and the npm packages that it
 *   imports into one file, with esbuild. `yjs` is the Yjs of cograph
 *   (/ext-sdk/yjs.js), so a package such as y-codemirror uses the same Yjs
 *   as cograph.sharedDoc.
 */
import * as z from "zod/mini";
import { dirname, join, resolve } from "node:path";
import { ExtInfo, ExtItemIn, RoomEntryOut, RoomInfo, RoomState } from "../api/extensions.js";
import { api, die } from "./api.js";

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function project(): string {
  return process.env.COGRAPH_PROJECT_ID ? `?project=${encodeURIComponent(process.env.COGRAPH_PROJECT_ID)}` : "";
}

function jsonFlag(v: unknown, name: string): unknown {
  try { return JSON.parse(String(v)); } catch { die(`--${name} is not JSON`); }
}

/** `cograph ext room <name> [<room>] [--append J | --send J | --compact J]` */
export async function cmdRoom(e: ExtInfo, room: string | undefined, flags: Record<string, unknown>): Promise<number> {
  const base = `/api/extensions/${e.key}/rooms`;
  if (!room) {
    const rooms = await api("GET", `${base}${project()}`, z.array(RoomInfo));
    if (!rooms.length) console.log(`the extension ${e.name} has no rooms in this project`);
    for (const r of rooms) console.log(`${r.name}  ${r.entries} entries, ${r.bytes} bytes, ${r.updated.slice(0, 16)}${r.people.length ? `, open: ${r.people.join(", ")}` : ""}`);
    return 0;
  }
  const path = `${base}/${encodeURIComponent(room)}`;
  for (const verb of ["append", "send", "compact"] as const) {
    if (flags[verb] === undefined) continue;
    const data = jsonFlag(flags[verb], verb);
    if (verb === "send") await api("POST", `${path}/send${project()}`, z.object({ ok: z.literal(true) }), { data });
    else console.log(`entry ${(await api("POST", `${path}/${verb}${project()}`, RoomEntryOut, { data })).seq}`);
    return 0;
  }
  const r = await api("GET", `${path}${project()}`, RoomState);
  console.log(JSON.stringify({ seq: r.seq, peers: r.peers.map((p) => ({ name: p.name, presence: p.presence })), log: r.log }, null, 2));
  return 0;
}

/** `cograph ext items <name> [--set '<json list>'] [--replace]` */
export async function cmdItems(e: ExtInfo, flags: Record<string, unknown>): Promise<number> {
  if (flags.set !== undefined) {
    const items = jsonFlag(flags.set, "set");
    const out = await api("POST", `/api/extensions/${e.key}/items`, z.array(ExtItemIn), { project: process.env.COGRAPH_PROJECT_ID, items: Array.isArray(items) ? items : [items], replace: flags.replace === true });
    console.log(`${e.name} gives ${out.length} items to the @ menu`);
    return 0;
  }
  const pid = process.env.COGRAPH_PROJECT_ID;
  if (!pid) die("this command works inside a cograph thread (COGRAPH_PROJECT_ID is not set)");
  const all = await api("GET", `/api/projects/${pid}/ext-items`, z.array(z.object({ ext: z.string(), id: z.string(), label: z.string(), text: z.string() })));
  for (const i of all.filter((x) => x.ext === e.key || x.ext.endsWith(`.${e.name}`))) console.log(`${i.id}  ${i.label}\n    ${i.text.slice(0, 200)}`);
  return 0;
}

/** `cograph ext bundle <name> <entry> [-o <out>]`: one script for the panel, with its npm packages. */
export async function cmdBundle(e: ExtInfo, entry: string | undefined, flags: Record<string, unknown>): Promise<number> {
  if (!entry) die("usage: cograph ext bundle <name> <entry.js> [-o bundle.js]");
  const { build } = await import("esbuild");
  const src = resolve(e.dir, entry);
  const out = resolve(e.dir, str(flags.o) ?? join(dirname(entry), "bundle.js"));
  await build({
    entryPoints: [src], bundle: true, format: "iife", target: "es2022", outfile: out, logLevel: "warning", absWorkingDir: e.dir,
    // The Yjs of cograph: the panel loads /ext-sdk/yjs.js, which sets the global Y.
    plugins: [{ name: "cograph-yjs", setup(b) {
      b.onResolve({ filter: /^yjs$/ }, () => ({ path: "yjs", namespace: "cograph-yjs" }));
      b.onLoad({ filter: /.*/, namespace: "cograph-yjs" }, () => ({ contents: "module.exports = window.Y;", loader: "js" }));
    } }],
  }).catch((err: unknown) => die(err instanceof Error ? err.message : String(err)));
  console.log(`${out}\nLoad /ext-sdk/yjs.js before it when it imports yjs. Run \`cograph ext check ${e.name}\` next.`);
  return 0;
}
