/**
 * The parts of extensions that people use together: rooms over the
 * WebSocket and over HTTP, the items of the @ menu and the lines that the
 * agent reads for them, and a zip artifact as a website.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { WebSocket } from "ws";
import { serve } from "../src/server/main.ts";
import { recordArtifact } from "../src/server/routes/changes.ts";
import { zipEntries, zipRead } from "../src/node/zip.ts";
import type { Actor } from "../src/server/app.ts";
import { contractProblem } from "./contract.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-rooms-test-"));
const port = 48000 + Math.floor(Math.random() * 1500);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, renderSlots: 1 });
const base = `http://127.0.0.1:${port}`;
const owner = s.login!;
const pid = s.app.projects()[0].id;
const ana = s.app.join("ana-host", "ana");

after(() => {
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown, token = owner): Promise<any> {
  const res = await fetch(base + path, {
    method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status });
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

/** A WebSocket of a room, with the frames that it got. */
async function joinWs(token: string, room: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/room?ext=h.board&project=${pid}&room=${room}&token=${token}`);
  const frames: any[] = [];
  ws.on("message", (m) => frames.push(JSON.parse(String(m))));
  await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
  const next = async (type: string) => {
    for (let i = 0; i < 100; i++) {
      const f = frames.find((x) => x.type === type);
      if (f) { frames.splice(frames.indexOf(f), 1); return f; }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no ${type} frame`);
  };
  return { ws, frames, next, put: (f: unknown) => ws.send(JSON.stringify(f)) };
}

test("two people in a room see each other's presence and entries, and a person who comes later reads the log", async () => {
  await call("POST", "/api/extensions/new", { name: "board", scope: "fleet", description: "a shared board" });
  const box = await joinWs(owner, "main");
  const w1 = await box.next("welcome");
  assert.deepEqual(w1.log, []);
  const an = await joinWs(ana.token, "main");
  const w2 = await an.next("welcome");
  assert.equal(w2.peers[0].name, w1.self.name);
  assert.equal((await box.next("join")).peer.name, "ana");
  an.put({ t: "presence", data: { x: 10, y: 20 } });
  assert.deepEqual((await box.next("presence")).data, { x: 10, y: 20 });
  box.put({ t: "append", data: { op: "rect", id: "r1" } });
  assert.equal((await box.next("appended")).seq, 1);
  assert.deepEqual((await an.next("append")).entry.data, { op: "rect", id: "r1" });
  an.put({ t: "send", data: { ping: true } });
  assert.deepEqual((await box.next("message")).data, { ping: true });
  // The agent adds to the board over HTTP, and each person in the room gets it.
  const e = await call("POST", `/api/extensions/h.board/rooms/main/append?project=${pid}`, { data: { op: "note", text: "from the agent" } });
  assert.equal(e.seq, 2);
  assert.equal((await box.next("append")).entry.data.text, "from the agent");
  assert.equal((await an.next("append")).entry.by, s.app.users().find((u) => u.id !== ana.id)!.name);
  const late = await joinWs(ana.token, "main");
  assert.deepEqual((await late.next("welcome")).log.map((x: any) => x.data.op), ["rect", "note"]);
  an.ws.close();
  assert.ok(await box.next("leave"));
  box.ws.close(); late.ws.close();
});

test("a compact keeps the entries after it, the log stays on disk, and a room can be removed", async () => {
  const r = "doc-1";
  for (const n of [1, 2, 3]) await call("POST", `/api/extensions/h.board/rooms/${r}/append?project=${pid}`, { data: { n } });
  await call("POST", `/api/extensions/h.board/rooms/${r}/compact?project=${pid}`, { data: { state: [1, 2] }, upto: 2 });
  const st = await call("GET", `/api/extensions/h.board/rooms/${r}?project=${pid}`);
  assert.deepEqual(st.log.map((x: any) => x.data), [{ state: [1, 2] }, { n: 3 }]);
  const list = await call("GET", `/api/extensions/h.board/rooms?project=${pid}`);
  assert.deepEqual(list.map((x: any) => x.name).sort(), ["doc-1", "main"]);
  await assert.rejects(call("POST", `/api/extensions/h.board/rooms/bad%20name/append?project=${pid}`, { data: 1 }), (e: any) => e.status === 400);
  await call("DELETE", `/api/extensions/h.board/rooms/${r}?project=${pid}`);
  assert.deepEqual((await call("GET", `/api/extensions/h.board/rooms?project=${pid}`)).map((x: any) => x.name), ["main"]);
});

test("an item of an extension is in the @ menu, and the agent reads its text and sees its image", async () => {
  const up = await fetch(`${base}/api/projects/${pid}/assets?name=frame-2.png`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: Buffer.from("not really a png") });
  const { hash } = await up.json() as { hash: string };
  await call("POST", "/api/extensions/h.board/items", { project: pid, items: [{ id: "frame-2", label: "frame 2", detail: "board main", text: "Frame 2 of the board: add to it with cograph ext room board main --append.", image: hash }] });
  await assert.rejects(call("POST", "/api/extensions/h.board/items", { project: pid, items: [{ id: "bad id!", label: "x", text: "x" }] }), (e: any) => e.status === 400);
  const items = await call("GET", `/api/projects/${pid}/ext-items`);
  assert.deepEqual(items.map((i: any) => [i.extName, i.label]), [["board", "frame 2"]]);
  const t = await call("POST", `/api/projects/${pid}/threads`, { title: "use the board" });
  let got: { text: string; images?: { path: string }[] } | null = null;
  s.app.onThreadMessage = (_t, text, _a, images) => { got = { text, images }; };
  try {
    await call("POST", `/api/threads/${t.id}/messages`, { text: "make @[frame 2] warmer", refs: [{ token: "@[frame 2]", kind: "ext", ext: "h.board", id: "frame-2" }] });
  } finally {
    s.app.onThreadMessage = null;
  }
  assert.match(got!.text, /@\[frame 2\]: frame 2, an item of the extension "board" \(fleet\)\. Its image is with this message\. Frame 2 of the board/);
  assert.equal(got!.images?.[0]?.path, s.app.store.pathOf(hash));
  // The image of an item is in use: the cleanup of the asset store keeps it.
  const used = (await call("GET", `/api/projects/${pid}/assets`)).find((a: any) => a.hash === hash);
  assert.deepEqual(used.branches, [{ branch: "extensions", path: "h.board/frame-2" }]);
  assert.deepEqual((await call("POST", `/api/projects/${pid}/cleanup`, { hashes: [hash] })).removed, []);
  await call("DELETE", `/api/extensions/h.board/items/frame-2?project=${pid}`);
  assert.deepEqual(await call("GET", `/api/projects/${pid}/ext-items`), []);
  assert.deepEqual((await call("GET", `/api/projects/${pid}/assets`)).find((a: any) => a.hash === hash).branches, []);
});

test("an asset has a small picture for the @ menu: a copy of an image, a frame of a video, and none for another file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cograph-thumb-"));
  const png = join(dir, "big.png"), mp4 = join(dir, "clip.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=640x360:d=1", "-frames:v", "1", png]);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=1", "-pix_fmt", "yuv420p", mp4]);
  const up = async (file: string, name: string) => (await (await fetch(`${base}/api/projects/${pid}/assets?name=${name}`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: readFileSync(file) })).json() as { hash: string }).hash;
  const thumb = (h: string) => fetch(`${base}/api/assets/${encodeURIComponent(h)}/thumb`, { headers: { authorization: `Bearer ${owner}` } });
  const img = await thumb(await up(png, "big.png"));
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/webp");
  const vid = await thumb(await up(mp4, "clip.mp4"));
  assert.equal(vid.status, 200);
  assert.equal(vid.headers.get("content-type"), "image/jpeg");
  writeFileSync(join(dir, "notes.txt"), "words");
  assert.equal((await thumb(await up(join(dir, "notes.txt"), "notes.txt"))).status, 404);
});

/** A zip of the files, with the deflated ones deflated, as common tools make it. */
function makeZip(files: Record<string, string>, deflate: string[] = []): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), packed = deflate.includes(name) ? deflateRawSync(data) : data, n = Buffer.from(name);
    const method = deflate.includes(name) ? 8 : 0, crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(packed.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(packed.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, packed); centrals.push(ch, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("the zip reader reads stored and deflated files", () => {
  const z = makeZip({ "site/index.html": "<h1>hi</h1>", "site/app.js": "console.log(1)".repeat(50) }, ["site/app.js"]);
  const entries = zipEntries(z);
  assert.deepEqual(entries.map((e) => [e.name, e.method]), [["site/index.html", 0], ["site/app.js", 8]]);
  assert.equal(zipRead(z, entries[1]).toString(), "console.log(1)".repeat(50));
  assert.throws(() => zipEntries(Buffer.from("not a zip at all, not at all")), /not a zip/);
});

test("a zip artifact shows as a website at a signed address, with a sandbox", async () => {
  const file = join(home, "site-v1.zip");
  writeFileSync(file, makeZip({ "cograph-site/index.html": "<link rel=stylesheet href=css/site.css><h1>cograph</h1>", "cograph-site/css/site.css": "h1{color:red}" }, ["cograph-site/css/site.css"]));
  const asker: Actor = { kind: "person", name: s.app.users()[0].name, userId: s.app.users()[0].id };
  const a = await recordArtifact(s.app, { projectId: pid, threadId: null, file, name: "site-v1.zip", of: null }, asker);
  const site = await call("GET", `/api/artifacts/${a.id}/site`);
  assert.equal(site.entry, "index.html");
  const page = await fetch(`${base}${site.url}index.html`);
  assert.match(await page.text(), /<h1>cograph<\/h1>/);
  assert.match(page.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts/);
  assert.equal(await (await fetch(`${base}${site.url}css/site.css`)).text(), "h1{color:red}");
  assert.equal((await fetch(`${base}${site.url}`)).status, 200);
  assert.equal((await fetch(`${base}/site/a.${a.id}~0000/index.html`)).status, 404);
});
