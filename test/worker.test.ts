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

test("the cograph worker renders a job, and the next job of the target compares with the approved render", async () => {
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
