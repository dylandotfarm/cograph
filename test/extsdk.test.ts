/**
 * The SDK of extension panels, with a stand-in for the window of a frame:
 * the type file names each part of the SDK, the SDK asks for the context at
 * once, and a call goes to the client and comes back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE, extensionPrompt } from "../src/server/ext/agenttools.ts";
import { SDK_TYPES } from "../src/server/ext/create.ts";

type Handler = (e: { source: unknown; data: unknown }) => void;
const posted: unknown[] = [];
const handlers: Handler[] = [];
const parent = { postMessage: (m: unknown) => { posted.push(m); } };
const fakeWindow = { parent, addEventListener: (type: string, f: Handler) => { if (type === "message") handlers.push(f); } };
Object.assign(globalThis, { window: fakeWindow, document: { documentElement: { style: { setProperty: () => {} } } } });
await import("../src/extsdk/cograph.ts");
const sdk = (fakeWindow as unknown as { cograph: Record<string, unknown> }).cograph;
const send = (data: unknown) => { for (const f of handlers) f({ source: parent, data }); };

test("the type file of the SDK names each part of the SDK, and no part that it does not have", () => {
  const dts = readFileSync(SDK_TYPES, "utf8");
  const declared = new Set([...dts.matchAll(/^ {2}(?:const|function) (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual([...declared].sort(), Object.keys(sdk).sort());
});

test("the SDK asks for the context, and a call goes to the client and comes back", async () => {
  assert.deepEqual(posted[0], { cograph: 1, method: "hello", args: {} });
  send({ cograph: 1, context: { apiVersion: 1, me: { name: "box", kind: "person" }, project: { id: "p1", name: "demo" }, thread: null, extension: { key: "h.fx", name: "fx", title: "fx", scope: "user", base: "/ext/x/" }, panel: { id: "main", title: "fx" }, view: "project", origin: "http://h", token: "cgu_t", tokens: {} } });
  const ctx = await (sdk.ready as Promise<{ project: { id: string } }>);
  assert.equal(ctx.project.id, "p1");
  const files = sdk.files as { list: () => Promise<string[]> };
  const pending = files.list();
  const call = posted.at(-1) as { id: number; method: string; args: { method: string; path: string } };
  assert.equal(call.method, "api");
  assert.deepEqual(call.args, { method: "GET", path: "/api/projects/p1/files" });
  send({ cograph: 1, id: call.id, ok: true, value: { files: ["cograph.json"] } });
  assert.deepEqual(await pending, ["cograph.json"]);
  const url = sdk.url as (p: string) => string;
  assert.equal(url("/api/renders/r1/file/video.mp4"), "http://h/api/renders/r1/file/video.mp4?token=cgu_t");
  const failing = (sdk.api as { get: (p: string) => Promise<unknown> }).get("/api/nope");
  const bad = posted.at(-1) as { id: number };
  send({ cograph: 1, id: bad.id, ok: false, error: "no route", status: 404 });
  await assert.rejects(failing, (e: unknown) => e instanceof Error && e.message === "no route" && (e as { status?: number }).status === 404);
  // In the project view there is no thread, so a call that needs one fails at once.
  assert.throws(() => (sdk.space as { list: () => unknown }).list(), /no thread/);
});

test("the project agent reads the guide, and the guide is in the package", () => {
  assert.ok(extensionPrompt().some((l) => l.includes(GUIDE)));
  assert.match(readFileSync(GUIDE, "utf8"), /^# Write a cograph extension/);
  assert.ok(readFileSync(join(GUIDE, "..", "cograph.css"), "utf8").includes("--danger-text"));
});
