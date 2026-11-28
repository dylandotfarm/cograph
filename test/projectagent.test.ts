/**
 * The project agent with agents off: its chat routes, and the work of its
 * tools, called with no agent session.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../src/server/main.ts";
import * as ops from "../src/server/projectops.ts";
import { recordChange } from "../src/server/changes.ts";
import type { Actor } from "../src/server/app.ts";
import { contractProblem, eventProblem } from "./contract.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-pa-test-"));
const port = 44000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, renderSlots: 1 });
const base = `http://127.0.0.1:${port}`;
const eventProblems: string[] = [];
s.app.hub.subscribe((e) => { const p = eventProblem(e); if (p) eventProblems.push(p); });
const owner = s.app.users()[0];
const asker: Actor = { kind: "person", name: owner.name, userId: owner.id };
const pid = s.app.projects()[0].id;
const ctx: ops.OpsCtx = { s, projectId: pid, asker };

after(() => {
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${s.login}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

test("the chat of the project agent is empty at first, and a message needs agents", async () => {
  assert.deepEqual(await call("GET", `/api/projects/${pid}/agent`), { messages: [], busy: false });
  await assert.rejects(call("POST", `/api/projects/${pid}/agent`, { text: "what waits in the merge queue?" }), (e: { status?: number }) => e.status === 503);
  await assert.rejects(call("POST", `/api/projects/${pid}/agent`, { text: "  " }), (e: { status?: number }) => e.status === 400);
  await assert.rejects(call("GET", "/api/projects/nope/agent"), (e: { status?: number }) => e.status === 404);
});

test("the project agent finds a thread by the start of its id or by its title, and reads its chat", async () => {
  const t = await ops.makeThread(ctx, { title: "Title card", kind: "shot" });
  assert.equal(ops.threadIn(s.app, pid, t.id.slice(0, 6)).id, t.id);
  assert.equal(ops.threadIn(s.app, pid, "title CARD").id, t.id);
  assert.throws(() => ops.threadIn(s.app, pid, "no such thread"), /no thread/);
  const row = ops.listThreads(s.app, pid).find((x) => x.id === t.id.slice(0, 8));
  assert.equal(row?.title, "Title card");
  assert.equal(row?.kind, "shot");
  const read = ops.readThread(s.app, pid, t.id);
  assert.equal(read.thread.id, t.id);
  assert.match(read.log[0], /started the thread on branch cograph\//);
  // With agents off, a message to a thread fails, as it does from the client.
  assert.throws(() => ops.messageThread(ctx, t.id, "slower, please"), /agents are off/);
});

test("a new thread from the project agent gets a title from its first message", async () => {
  const t = await ops.makeThread(ctx, { prompt: "Make a sting for the eel brand with a blue wave" });
  assert.equal(t.title, "Make a sting for the eel brand with");
  assert.equal(t.created_by, owner.name);
});

test("the project agent settles a thread into the merge queue, and archives a thread", async () => {
  const t = await ops.makeThread(ctx, { title: "Settle me" });
  const r = await ops.settle(ctx, t.id);
  assert.equal(r.merge?.status, "nothing");
  const row = ops.mergeQueue(s.app, pid).find((m) => m.thread === t.id.slice(0, 8));
  assert.equal(row?.title, "Settle me");
  assert.equal(row?.reason, "the branch has no commits that main does not have");
  await assert.rejects(ops.settle(ctx, t.id), /settled/);
  await assert.rejects(ops.retryMerge(ctx, row!.id), /the merge is nothing/);
  await assert.rejects(ops.retryMerge(ctx, ""), /not a merge id/);
  const a = await ops.makeThread(ctx, { title: "Archive me" });
  await ops.archive(ctx, a.id);
  assert.equal(s.app.thread(a.id).state, "archived");
  assert.match(ops.readThread(s.app, pid, a.id).log.at(-1)!, /archived the thread through the project agent/);
});

test("the project agent reads the change log of the project and of one thread", async () => {
  const a = await ops.makeThread(ctx, { title: "Log A" });
  const b = await ops.makeThread(ctx, { title: "Log B" });
  recordChange(s.app, pid, a.id, { id: randomUUID(), reason: "make the logo bigger", files: [{ path: "shots/logo.json", before: null, after: "abc" }] }, asker);
  recordChange(s.app, pid, b.id, { id: randomUUID(), reason: "slow the fade", files: [{ path: "shots/fade.json", before: "x", after: "y" }] }, asker);
  const all = ops.changeLog(s.app, pid);
  assert.equal(all[0].reason, "slow the fade");
  assert.ok(all.some((x) => x.reason === "make the logo bigger"));
  const onlyA = ops.changeLog(s.app, pid, "Log A");
  assert.deepEqual(onlyA.map((x) => [x.thread, x.reason, x.files]), [[a.id.slice(0, 8), "make the logo bigger", ["shots/logo.json"]]]);
  assert.equal(ops.changeLog(s.app, pid, undefined, 1).length, 1);
  assert.throws(() => ops.changeLog(s.app, pid, "no such thread"), /no thread/);
});

test("the project agent lists the unused assets and removes only them", async () => {
  const file = join(home, "spare.bin");
  writeFileSync(file, "spare bytes");
  const up = await fetch(`${base}/api/projects/${pid}/assets?name=spare.bin`, { method: "POST", headers: { authorization: `Bearer ${s.login}` }, body: "spare bytes" });
  const { hash } = await up.json() as { hash: string };
  const before = await ops.assets(s.app, pid);
  assert.ok(before.unused.some((a) => a.hash === hash));
  const used = before.used[0]?.hash;
  const r = await ops.cleanAssets(ctx, used ? [hash, used] : [hash]);
  assert.deepEqual(r.removed, [hash]);
  if (used) assert.deepEqual(r.kept, [used]);
  assert.ok(!(await ops.assets(s.app, pid)).unused.some((a) => a.hash === hash));
});

test("the project agent exports a shot of main as an artifact, and delivers only files of its own folder", async () => {
  const a = await ops.exportArtifact(ctx, { kind: "lottie", target: "shot:title", request: "the title shot for the web" });
  assert.equal(a.name, "title.lottie.json");
  assert.equal(a.thread_id, null);
  assert.equal(a.author, "project agent");
  assert.ok(ops.approvedWork(s.app, pid).artifacts.some((x) => x.name === "title.lottie.json" && x.thread === null));
  writeFileSync(join(ops.scratchDir(s.app, pid), "notes.txt"), "the notes");
  const d = await ops.deliverFile(ctx, "notes.txt", { of: "shot:logo", request: "notes" });
  assert.equal(d.of, "shot:logo");
  await assert.rejects(ops.deliverFile(ctx, join(home, "spare.bin"), {}), /deliver only a file in/);
  await assert.rejects(ops.deliverFile(ctx, "notes.txt", { of: "shot:nope" }), /no shot "nope" in main/);
  await assert.rejects(ops.exportArtifact(ctx, { kind: "lottie", target: "edit" }), /Lottie needs a shot/);
});

test("a new name of a client shows on its past messages to the project agent", async () => {
  s.app.db.insert("project_messages", { project_id: pid, kind: "user", author: owner.name, data: JSON.stringify({ text: "hello" }), created: new Date().toISOString() });
  s.app.renameClient(owner.id, "renamed-owner");
  const log = await call("GET", `/api/projects/${pid}/agent`) as { messages: { author: string }[] };
  assert.equal(log.messages.at(-1)?.author, "renamed-owner");
  s.app.renameClient(owner.id, owner.name);
});

test("each event of the hub matches its schema", () => {
  assert.deepEqual(eventProblems, []);
});

test("a deleted project stops the chat of its project agent", async () => {
  const p = await s.app.createProject("short-lived", "empty", asker);
  s.app.db.insert("project_messages", { project_id: p.id, kind: "user", author: owner.name, data: JSON.stringify({ text: "hello" }), created: new Date().toISOString() });
  await s.app.deleteProject(p.id);
  assert.equal(s.app.db.get("SELECT 1 FROM project_messages WHERE project_id = ?", p.id), undefined);
  assert.equal(s.projectAgents.busy(p.id), false);
});
