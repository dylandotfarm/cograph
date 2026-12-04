/**
 * A remote render worker: the `cograph worker` command claims the jobs of a
 * server that does not render itself. The test checks each answer of the
 * routes of the worker against its schema, because the worker stops at an
 * answer that does not match.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { contractProblem, eventProblem } from "./contract.ts";
import { RENDERS } from "./timeout.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-worker-test-"));
const port = 44000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, localWorker: false, autoReview: false });
const base = `http://127.0.0.1:${port}`;
const owner = s.login!;
const eventProblems: string[] = [];
s.app.hub.subscribe((e) => { const p = eventProblem(e); if (p) eventProblems.push(p); });
let worker: ChildProcess | null = null;

after(() => {
  worker?.kill();
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${owner}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

/** Wait for the end of a render. A worker that stops on the way, for example at an answer that does not match its schema, fails the wait. */
async function waitRender(id: string, log: string[] = []): Promise<any> {
  for (let i = 0; i < 240; i++) {
    if (worker && worker.exitCode !== null) throw new Error(`the worker stopped: ${log.join("")}`);
    const r = await call("GET", `/api/renders/${id}`);
    if (["done", "failed", "cancelled"].includes(r.status)) return r;
    await new Promise((x) => setTimeout(x, 250));
  }
  throw new Error("the render did not finish");
}

/** Start `cograph worker` with the join token of the fleet. Its output goes into `log`, for the message of a failure. */
async function startWorker(log: string[]): Promise<ChildProcess> {
  const { token } = await call("GET", "/api/fleet");
  const w = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), "worker", "--server", base, "--token", token, "--name", "test"], {
    env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), "cograph-worker-home-")), COGRAPH_URL: "", COGRAPH_TOKEN: "" },
  });
  w.stdout?.on("data", (d) => log.push(String(d)));
  w.stderr?.on("data", (d) => log.push(String(d)));
  return w;
}

test("a worker claims a job, reports progress and fails it; the answers match their schemas", async () => {
  const [p] = await call("GET", "/api/projects");
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "probe" }), { job: null });
  const r = await call("POST", `/api/projects/${p.id}/renders`, { target: "shot:logo" });
  const { job } = await call("POST", "/api/worker/claim", { name: "probe", info: { cpus: 1 } });
  assert.equal(job.id, r.id);
  assert.equal(job.compareTo, null, "no approved render is before it");
  assert.deepEqual(await call("POST", `/api/worker/progress/${job.id}`, { progress: 0.5 }), { cancel: false });
  await call("POST", `/api/worker/fail/${job.id}`, { error: "the probe stops here" });
  assert.equal((await waitRender(job.id)).status, "failed");
});

test("a worker sends its inventory with a claim, the server keeps it, and GET /api/tools lists the apps of the fleet", async () => {
  const inventory = {
    host: "mac1", platform: "darwin", probed: new Date().toISOString(), fonts: ["Inter"], licenses: [],
    apps: [{ id: "com.adobe.AfterEffects", name: "After Effects", version: "26.0.1", edition: null, path: "/Applications/Adobe After Effects 2026/Adobe After Effects 2026.app", source: "system_profiler", routes: ["headless", "instance"], plugins: ["Keylight"] }],
    capacity: { memory: 64e9, freeMemory: 32e9, cpus: 12, cpuModel: "Apple M3 Max", gpus: ["Apple M3 Max"], instances: { "com.adobe.AfterEffects": 2 } },
  };
  await call("POST", "/api/worker/claim", { name: "mac1", info: { cpus: 12, platform: "darwin", tools: ["cograph-render", "ffmpeg"], inventory } });
  await call("POST", "/api/worker/claim", { name: "mac1", info: { cpus: 12, platform: "darwin", tools: ["cograph-render", "ffmpeg"] } });
  const w = (await call("GET", "/api/workers")).find((x: any) => x.id === "worker:mac1");
  assert.deepEqual(w.info.tools, ["cograph-render", "ffmpeg"], "the string list stays for the render jobs");
  assert.equal(w.info.inventory.apps[0].id, "com.adobe.AfterEffects", "a claim with no inventory keeps the last one");
  // The server probes its own machine at the start. The server needs ffmpeg, so the probe finds it.
  let tools: any[] = [];
  for (let i = 0; i < 100 && !tools.some((t) => t.app === "org.ffmpeg.ffmpeg"); i++) {
    tools = await call("GET", "/api/tools");
    await new Promise((r) => setTimeout(r, 100));
  }
  const ae = tools.find((t) => t.app === "com.adobe.AfterEffects");
  assert.deepEqual([ae.machine, ae.platform, ae.version, ae.routes, ae.instances, ae.plugins], ["mac1", "darwin", "26.0.1", ["headless", "instance"], { max: 2, free: 2 }, ["Keylight"]]);
  const ffmpeg = tools.find((t) => t.app === "org.ffmpeg.ffmpeg");
  assert.ok(ffmpeg, "the server row lists ffmpeg");
  assert.equal(ffmpeg.instances, null);
  assert.ok(!(await call("GET", "/api/workers")).some((x: any) => x.id.startsWith("server:")), "the server is not a worker, so the sidebar does not show it two times");
});

test("GET /api/machines puts the server, the clients and the workers of one host on one machine, and a WebSocket makes a client online", async () => {
  const { token } = await call("GET", "/api/fleet");
  const joined = await (await fetch(`${base}/api/join`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ host: "Studio.local" }) })).json();
  await call("POST", "/api/worker/claim", { name: "studio", info: { cpus: 8, platform: "linux" } });
  const machine = async () => (await call("GET", "/api/machines")).find((m: any) => m.key === "studio");
  let m = await machine();
  assert.deepEqual(m.roles.map((r: any) => [r.role, r.online]), [["worker", true], ["client", false]]);
  assert.equal(m.platform, "linux");
  const list = await call("GET", "/api/machines");
  assert.ok(list[0].roles.some((r: any) => r.role === "server" && r.online), "the server is the first machine, and it is online");
  assert.equal(list.filter((x: any) => x.roles.some((r: any) => r.role === "server")).length, 1, "the server row of the workers table joins the server machine");
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${joined.token}`);
  await new Promise((r) => ws.addEventListener("message", r, { once: true }));
  m = await machine();
  assert.equal(m.roles.find((r: any) => r.role === "client").online, true);
  ws.close();
  for (let i = 0; i < 50 && (await machine()).roles.find((r: any) => r.role === "client").online; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await machine()).roles.find((r: any) => r.role === "client").online, false, "a client with no open WebSocket is offline");
});

test("a person gives a machine a name, and an empty name gives it back the name of its host", async () => {
  await call("POST", "/api/worker/claim", { name: "render-box", info: { cpus: 4, platform: "linux" } });
  const named = await call("POST", "/api/machines/render-box/name", { name: "Big render box" });
  assert.equal(named.name, "Big render box");
  assert.equal((await call("GET", "/api/machines")).find((m: any) => m.key === "render-box").name, "Big render box");
  assert.equal((await call("POST", "/api/machines/render-box/name", { name: "" })).name, "render-box");
  await assert.rejects(call("POST", "/api/machines/no-such-box/name", { name: "x" }), /no machine no-such-box/);
});

test("the cograph worker renders a job, and the next job of the target compares with the approved render", RENDERS, async () => {
  const [p] = await call("GET", "/api/projects");
  const log: string[] = [];
  worker = await startWorker(log);
  const r = await call("POST", `/api/projects/${p.id}/renders`, { target: "shot:logo" });
  const done = await waitRender(r.id, log);
  worker.kill();
  worker = null;
  assert.equal(done.status, "done", log.join(""));
  assert.equal(done.worker, "worker:test");
  await call("POST", `/api/renders/${r.id}/approve`, { body: "good" });

  const r2 = await call("POST", `/api/projects/${p.id}/renders`, { target: "shot:logo" });
  const { job } = await call("POST", "/api/worker/claim", { name: "probe" });
  assert.equal(job.id, r2.id);
  assert.equal(job.compareTo?.renderId, r.id);
  assert.ok(job.compareTo.stats.frames.length > 0);
  await call("POST", `/api/worker/fail/${job.id}`, { error: "the probe stops here" });
});

test("a person merges main into a thread", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { kind: "general" });
  const r = await call("POST", `/api/threads/${t.id}/sync`);
  assert.equal(r.ok, true);
});

test("each event of the hub of the worker server matches its schema", () => {
  assert.deepEqual(eventProblems, []);
});
