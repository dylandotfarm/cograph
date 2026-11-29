/**
 * The update of the fleet: a checkout pulls and builds, the launcher starts
 * cograph again after RESTART_CODE, and the server and the workers report the
 * state of an update to the fleet page.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { machineKeyOf } from "../src/server/machines.ts";
import { RESTART_CODE, updateCheckout } from "../src/node/update.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sendResult } from "../src/cli/workerupdate.ts";
import { contractProblem } from "./contract.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();

/** A remote with one commit, and a clone of it. The build writes the file `built`, or fails when the file `fail` is in the commit. */
function checkout(): { remote: string; clone: string; work: string } {
  const dir = mkdtempSync(join(tmpdir(), "cograph-update-test-"));
  const work = join(dir, "work"), remote = join(dir, "remote.git"), clone = join(dir, "clone");
  mkdirSync(work);
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  git(dir, "init", "-q", "-b", "main", work);
  const build = "const fs = require('fs'); if (fs.existsSync('fail')) process.exit(1); fs.writeFileSync('built', require('child_process').execSync('git rev-parse HEAD').toString())";
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "x", private: true, scripts: { build: `node -e "${build}"` } }));
  writeFileSync(join(work, ".gitignore"), "built\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "one");
  git(work, "remote", "add", "origin", remote);
  git(work, "push", "-q", "-u", "origin", "main");
  git(dir, "clone", "-q", remote, clone);
  return { remote, clone, work };
}

function push(work: string, file: string) {
  writeFileSync(join(work, file), "x");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", file);
  git(work, "push", "-q");
}

test("an update pulls new commits and builds them; a checkout that is up to date needs no restart", async () => {
  const { clone, work } = checkout();
  const head = git(clone, "rev-parse", "--short=12", "HEAD");
  assert.deepEqual(await updateCheckout(head, clone), { from: head, to: head, restart: false });
  push(work, "two");
  const r = await updateCheckout(head, clone);
  assert.equal(r.from, head);
  assert.equal(r.to, git(clone, "rev-parse", "--short=12", "HEAD"));
  assert.notEqual(r.to, head);
  assert.equal(r.restart, true);
  assert.equal(readFileSync(join(clone, "built"), "utf8").trim(), git(clone, "rev-parse", "HEAD"), "the build ran on the new commit");
  // A process that runs an older commit than the checkout needs a restart, also when the pull gets nothing.
  assert.equal((await updateCheckout(head, clone)).restart, true);
});

test("an update after a pull by hand builds the checkout, so the restart does not run an old build", async () => {
  const { clone, work } = checkout();
  const head = git(clone, "rev-parse", "--short=12", "HEAD");
  push(work, "two");
  git(clone, "pull", "-q", "--ff-only");
  assert.ok(!existsSync(join(clone, "built")), "a pull by hand does not build");
  const r = await updateCheckout(head, clone);
  assert.equal(r.from, r.to, "the pull got nothing new");
  assert.equal(r.restart, true);
  assert.equal(readFileSync(join(clone, "built"), "utf8").trim(), git(clone, "rev-parse", "HEAD"));
});

test("a worker sends its result again when the server is away for one try", async () => {
  const out = mkdtempSync(join(tmpdir(), "cograph-result-test-"));
  writeFileSync(join(out, "manifest.json"), "{}");
  const sizes: number[] = [];
  const stub = createServer((req, res) => {
    let n = 0;
    req.on("data", (d: Buffer) => { n += d.length; });
    req.on("end", () => {
      sizes.push(n);
      if (sizes.length === 1) { res.writeHead(503); res.end("away"); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  const old = { url: process.env.COGRAPH_URL, token: process.env.COGRAPH_TOKEN };
  process.env.COGRAPH_URL = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  process.env.COGRAPH_TOKEN = "cgu_test";
  try {
    await sendResult("r1", out, 3, 10);
  } finally {
    process.env.COGRAPH_URL = old.url ?? "";
    process.env.COGRAPH_TOKEN = old.token ?? "";
    stub.close();
  }
  assert.equal(sizes.length, 2);
  assert.ok(sizes[1] > 0 && sizes[1] === sizes[0], "the second try sends the whole package again");
});

test("an update with a build that fails puts the checkout back on the commit before; local changes stop an update", async () => {
  const { clone, work } = checkout();
  const head = git(clone, "rev-parse", "HEAD");
  push(work, "fail");
  await assert.rejects(updateCheckout(null, clone), /npm run build failed/);
  assert.equal(git(clone, "rev-parse", "HEAD"), head);
  writeFileSync(join(clone, "package.json"), "{}");
  await assert.rejects(updateCheckout(null, clone), /local changes/);
});

test("the launcher starts cograph again after the exit code of a restart", () => {
  const root = mkdtempSync(join(tmpdir(), "cograph-launcher-test-"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "dist", "cli"), { recursive: true });
  copyFileSync(join(process.cwd(), "bin", "cograph"), join(root, "bin", "cograph"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  // The fake cograph exits with RESTART_CODE the first time, and with 3 the second time.
  const count = join(root, "count");
  writeFileSync(join(root, "dist", "cli", "index.js"), [
    "import { existsSync, writeFileSync } from 'node:fs';",
    `const f = ${JSON.stringify(count)};`,
    "const again = existsSync(f);",
    "writeFileSync(f, 'x');",
    "console.log(`run supervised=${process.env.COGRAPH_SUPERVISED}`);",
    `process.exit(again ? 3 : ${RESTART_CODE});`,
  ].join("\n"));
  const r = spawnSync(process.execPath, [join(root, "bin", "cograph"), "worker"], { encoding: "utf8", env: { ...process.env, COGRAPH_SUPERVISED: "" } });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout.match(/run supervised=1/g)?.length, 2, r.stdout);
  assert.match(r.stdout, /starting again/);
});

const home = mkdtempSync(join(tmpdir(), "cograph-update-server-"));
const port = 46000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, localWorker: false, autoReview: false });
const base = `http://127.0.0.1:${port}`;
after(() => { s.server.close(); s.app.db.close(); });

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${s.login}`, "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

const machine = async (key: string) => (await call("GET", "/api/machines")).find((m: any) => m.key === key);

async function waitState(key: string, state: string): Promise<any> {
  for (let i = 0; i < 200; i++) {
    const m = await machine(key);
    if (m.update?.state === state) return m.update;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`the update of ${key} did not get to ${state}: ${JSON.stringify((await machine(key)).update)}`);
}

test("a worker gets an update request with its next claim, and reports each step", async () => {
  await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "aaaaaaaaaaaa", canUpdate: true } });
  let m = await machine("rtest-box");
  assert.equal(m.commit, "aaaaaaaaaaaa");
  assert.equal(m.canUpdate, true);
  assert.equal((await call("POST", "/api/machines/rtest-box/update")).state, "waiting");
  // An older worker does not say canUpdate, so it gets no request.
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "rtest-box", info: {} }), { job: null });
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "aaaaaaaaaaaa", canUpdate: true } }), { job: null, update: true });
  assert.equal((await machine("rtest-box")).update.state, "updating");
  await call("POST", "/api/worker/updated", { name: "rtest-box", to: "bbbbbbbbbbbb", restart: true });
  assert.equal((await machine("rtest-box")).update.state, "restarting");
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "bbbbbbbbbbbb", canUpdate: true } }), { job: null });
  m = await machine("rtest-box");
  assert.deepEqual([m.update.state, m.update.message, m.commit], ["done", "runs bbbbbbbbbbbb", "bbbbbbbbbbbb"]);
  await call("POST", "/api/machines/rtest-box/update");
  await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "bbbbbbbbbbbb", canUpdate: true } });
  await call("POST", "/api/worker/updated", { name: "rtest-box", error: "git pull --ff-only failed" });
  assert.deepEqual([(await machine("rtest-box")).update.state, (await machine("rtest-box")).update.message], ["failed", "git pull --ff-only failed"]);
  // A worker that stops during its update sends no report. Its next claim ends the update, so the button works again.
  await call("POST", "/api/machines/rtest-box/update");
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "bbbbbbbbbbbb", canUpdate: true } }), { job: null, update: true });
  assert.deepEqual(await call("POST", "/api/worker/claim", { name: "rtest-box", info: { commit: "bbbbbbbbbbbb", canUpdate: true } }), { job: null });
  m = await machine("rtest-box");
  assert.deepEqual([m.update.state, m.update.message], ["failed", "the worker stopped before the update was done"]);
});

test("a machine with only a client, or a worker that cannot update itself, has no update", async () => {
  const { token } = await call("GET", "/api/fleet");
  await fetch(`${base}/api/join`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ host: "rtest-laptop" }) });
  assert.equal((await machine("rtest-laptop")).canUpdate, false);
  await assert.rejects(call("POST", "/api/machines/rtest-laptop/update"), /runs no cograph process/);
  await call("POST", "/api/worker/claim", { name: "rtest-old", info: { cpus: 2 } });
  assert.equal((await machine("rtest-old")).canUpdate, false);
});

test("the fleet update asks each online worker, then pulls and builds the server and starts it again", async () => {
  const { clone, work } = checkout();
  s.fleet.checkout = clone;
  push(work, "two");
  await call("POST", "/api/worker/claim", { name: "rtest-fresh", info: { commit: "aaaaaaaaaaaa", canUpdate: true } });
  const key = machineKeyOf(hostname());
  assert.equal((await machine(key)).canUpdate, true);

  // Not under the launcher: the server builds, and a person starts it again.
  assert.equal((await call("POST", "/api/fleet/update")).state, "updating");
  assert.equal((await machine("rtest-fresh")).update.state, "waiting");
  assert.match((await waitState(key, "done")).message, /Start cograph again/);
  assert.ok(existsSync(join(clone, "built")));

  // Under the launcher: the server starts again.
  push(work, "three");
  let restarted = 0;
  s.fleet.restart = () => { restarted++; };
  process.env.COGRAPH_SUPERVISED = "1";
  try {
    await call("POST", `/api/machines/${key}/update`);
    await waitState(key, "restarting");
    for (let i = 0; i < 40 && !restarted; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(restarted, 1);
  } finally {
    delete process.env.COGRAPH_SUPERVISED;
  }
});
