/**
 * Secrets: the scopes and which one wins, who may set them, the names that an
 * agent sees, the environment of an action, and the redaction of values.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { redact, secretEnv } from "../src/server/secrets.ts";
import { contractProblem } from "./contract.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-secrets-test-"));
const port = 49500 + Math.floor(Math.random() * 400);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, renderSlots: 1 });
const base = `http://127.0.0.1:${port}`;
const owner = s.login!;
const pid = s.app.projects()[0].id;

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

function cli(t: { id: string; worktree: string; project_id: string; token: string }, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), ...args], {
      cwd: t.worktree, encoding: "utf8",
      env: { ...process.env, COGRAPH_URL: base, COGRAPH_TOKEN: t.token, COGRAPH_THREAD_ID: t.id, COGRAPH_PROJECT_ID: t.project_id },
    }, (err, stdout, stderr) => (err ? reject(new Error(`${stderr}${stdout}`)) : resolve(stdout)));
  });
}

test("a thread secret goes before a project secret, which goes before a fleet secret", async () => {
  const t = await call("POST", `/api/projects/${pid}/threads`, { title: "gen ai" });
  await call("POST", "/api/secrets", { scope: "fleet", name: "MODAL_TOKEN_ID", value: "ak-fleet-1234" });
  await call("POST", "/api/secrets", { scope: "project", project: pid, name: "MODAL_TOKEN_ID", value: "ak-project-5678" });
  await call("POST", "/api/secrets", { scope: "thread", thread: t.id, name: "MODAL_TOKEN_ID", value: "ak-thread-9012" });
  await call("POST", "/api/secrets", { scope: "fleet", name: "OPENAI_API_KEY", value: "sk-openai-abcdef" });
  assert.deepEqual(secretEnv(s.app, { projectId: null, threadId: null }), { MODAL_TOKEN_ID: "ak-fleet-1234", OPENAI_API_KEY: "sk-openai-abcdef" });
  assert.equal(secretEnv(s.app, { projectId: pid, threadId: null }).MODAL_TOKEN_ID, "ak-project-5678");
  assert.equal(secretEnv(s.app, { projectId: pid, threadId: t.id }).MODAL_TOKEN_ID, "ak-thread-9012");
  const list = await call("GET", `/api/secrets?thread=${t.id}`);
  assert.deepEqual(list.map((x: any) => [x.name, x.scope, x.hidden]), [
    ["MODAL_TOKEN_ID", "thread", false], ["MODAL_TOKEN_ID", "project", true], ["MODAL_TOKEN_ID", "fleet", true], ["OPENAI_API_KEY", "fleet", false],
  ]);
  assert.ok(!JSON.stringify(list).includes("ak-"));
  // The agent of the thread sees the names, and cannot set a value.
  const row = s.app.thread(t.id);
  const out = await cli({ ...row, token: row.token }, ["env"]);
  assert.match(out, /MODAL_TOKEN_ID\s+thread/);
  assert.ok(!out.includes("ak-thread"));
  await assert.rejects(call("POST", "/api/secrets", { scope: "thread", name: "X_KEY", value: "abcdefgh" }, row.token), (e: any) => e.status === 403);
  // `cograph env exec` runs a command with the values, and prints none of them.
  const exec = await cli({ ...row, token: row.token }, ["env", "exec", "--", process.execPath, "-e", "console.log(process.env.MODAL_TOKEN_ID.length)"]);
  assert.equal(exec.trim(), String("ak-thread-9012".length));
  await call("POST", "/api/secrets/delete", { scope: "thread", thread: t.id, name: "MODAL_TOKEN_ID" });
  assert.equal(secretEnv(s.app, { projectId: pid, threadId: t.id }).MODAL_TOKEN_ID, "ak-project-5678");
});

test("a secret needs a good name, and cannot take the name of a variable of cograph", async () => {
  await assert.rejects(call("POST", "/api/secrets", { scope: "fleet", name: "lower", value: "abcdefgh" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", "/api/secrets", { scope: "fleet", name: "COGRAPH_TOKEN", value: "abcdefgh" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", "/api/secrets", { scope: "thread", name: "A_KEY", value: "abcdefgh" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", "/api/secrets", { scope: "nope", name: "A_KEY", value: "abcdefgh" }), (e: any) => e.status === 400);
});

test("each value of a secret is taken out of a text, the longest first", () => {
  assert.equal(redact(s.app, "token=sk-openai-abcdef and ak-project-5678."), "token=[secret OPENAI_API_KEY] and [secret MODAL_TOKEN_ID].");
  assert.equal(redact(s.app, "nothing here"), "nothing here");
});

test("an action gets the secrets of its project, and its output does not show a value", async () => {
  const dir = (await call("POST", "/api/extensions/new", { name: "gen", scope: "fleet", description: "generations" })).ext.dir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "extension.json"), JSON.stringify({ name: "gen", description: "generations", apiVersion: 1, actions: { key: { run: ["node", "key.mjs"] } } }));
  writeFileSync(join(dir, "key.mjs"), "console.error('the key is ' + process.env.MODAL_TOKEN_ID); console.log(JSON.stringify({ key: process.env.MODAL_TOKEN_ID, n: process.env.MODAL_TOKEN_ID.length }));\n");
  const r = await call("POST", "/api/extensions/h.gen/actions/key", { project: pid });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { key: "[secret MODAL_TOKEN_ID]", n: "ak-project-5678".length });
  assert.match(r.log, /the key is \[secret MODAL_TOKEN_ID\]/);
  assert.ok(!JSON.stringify(r).includes("ak-project"));
});

test("a commit that holds the value of a secret is refused, by the command of an agent and by a panel", async () => {
  const t = await call("POST", `/api/projects/${pid}/threads`, { title: "leaky" });
  const row = s.app.thread(t.id);
  writeFileSync(join(row.worktree, "config.json"), JSON.stringify({ key: "sk-openai-abcdef" }));
  await assert.rejects(cli({ ...row, token: row.token }, ["change", "-m", "add the config"]), /holds the value of the secret OPENAI_API_KEY/);
  const log = await new Promise<string>((r) => execFile("git", ["log", "--oneline", "-1"], { cwd: row.worktree }, (_e, out) => r(out)));
  assert.doesNotMatch(log, /add the config/);
  await assert.rejects(call("POST", `/api/threads/${t.id}/files`, { path: "k.txt", text: "sk-openai-abcdef", message: "save" }), (e: any) => e.status === 400 && /OPENAI_API_KEY/.test(e.message));
  assert.deepEqual((await call("POST", "/api/secrets/scan", { text: "no keys here" })).found, []);
});
