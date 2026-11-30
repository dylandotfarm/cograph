/**
 * Extensions with agents off: the scopes and who sees each one, the check,
 * the files of the panels, the actions, the skills, the theme, the log, the
 * data of a person, and the files that a panel writes in a thread.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { resultOf } from "../src/server/ext/actions.ts";
import { inside } from "../src/server/routes/common.ts";
import { findChrome, hostUrl, shootPanel } from "../src/node/panelshot.ts";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import { contractProblem, eventProblem } from "./contract.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-ext-test-"));
const port = 46000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, renderSlots: 1 });
const base = `http://127.0.0.1:${port}`;
const owner = s.login!;
const pid = s.app.projects()[0].id;
const eventProblems: string[] = [];
s.app.hub.subscribe((e) => { const p = eventProblem(e); if (p) eventProblems.push(p); });
const other = s.app.join("other-host", "ana");

after(() => {
  s.server.close();
  s.app.db.close();
});

class HttpFail extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call(method: string, path: string, body?: unknown, token = owner): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new HttpFail(data?.error ?? `HTTP ${res.status}`, res.status);
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

const status = (n: number) => (e: unknown) => e instanceof HttpFail && e.status === n;

function writeExt(dir: string, manifest: Record<string, unknown>, files: Record<string, string> = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "extension.json"), JSON.stringify(manifest, null, 2));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
}

test("a user extension is seen by its owner and the people it is shared with; a fleet extension by each person", async () => {
  const r = await call("POST", "/api/extensions/new", { name: "mine", scope: "user", description: "a panel for me" });
  assert.equal(r.existed, false);
  assert.equal(r.ext.key, "h.mine");
  assert.equal(r.ext.ok, true);
  assert.ok(existsSync(join(r.ext.dir, "panel.html")));
  const names = async (token: string) => (await call("GET", `/api/extensions?project=${pid}`, undefined, token)).extensions.map((e: { name: string }) => e.name);
  assert.ok((await names(owner)).includes("mine"));
  assert.ok(!(await names(other.token)).includes("mine"));
  // The catalog lists it for each person, so a person can find the work of another.
  assert.ok((await call("GET", "/api/extensions/all", undefined, other.token)).extensions.some((e: { name: string }) => e.name === "mine"));
  const shared = await call("POST", "/api/extensions/h.mine/share", { user: "ana" }, other.token);
  assert.deepEqual(shared.users, ["ana"]);
  assert.ok((await names(other.token)).includes("mine"));
  await call("POST", "/api/extensions/h.mine/unshare", { user: "ana" });
  assert.ok(!(await names(other.token)).includes("mine"));
  await call("POST", "/api/extensions/h.mine/scope", { scope: "fleet" });
  assert.ok((await names(other.token)).includes("mine"));
  await assert.rejects(call("POST", "/api/extensions/h.mine/share", { user: "nobody" }), status(404));
  await assert.rejects(call("POST", "/api/extensions/new", { name: "Bad Name", scope: "user", description: "x" }), status(400));
  await assert.rejects(call("POST", "/api/extensions/new", { name: "x", scope: "everyone", description: "x" }), status(400));
  assert.equal((await call("POST", "/api/extensions/new", { name: "mine", scope: "fleet", description: "again" })).existed, true);
  await assert.rejects(call("POST", "/api/extensions/new", { name: "mine", scope: "user", description: "again" }), status(409));
});

test("a second person cannot take or remove the extension of another person with the same name", async () => {
  await call("POST", "/api/extensions/new", { name: "palette", scope: "user", description: "box's colors" });
  await assert.rejects(call("POST", "/api/extensions/new", { name: "palette", scope: "user", description: "ana's colors" }, other.token),
    (e: unknown) => e instanceof HttpFail && e.status === 409 && /is .*'s: choose a different name/.test(e.message));
  await assert.rejects(call("DELETE", "/api/extensions/h.palette", undefined, other.token), status(403));
  assert.equal((await call("GET", "/api/extensions/h.palette")).owner, s.app.users().find((u) => u.id !== other.id)?.name);
  await call("DELETE", "/api/extensions/h.palette");
});

test("the files of a panel go out only at the address that the server signed, with a sandbox", async () => {
  const ext = await call("GET", "/api/extensions/h.mine");
  const res = await fetch(`${base}${ext.base}panel.html`);
  assert.equal(res.status, 200);
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /^sandbox allow-scripts/);
  assert.match(csp, /default-src 'self' /, "a panel holds the login, so it sends nothing to another server");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(await res.text(), /\/ext-sdk\/cograph\.js/);
  assert.equal((await fetch(`${base}/ext/h.mine~0000/panel.html`)).status, 404);
  assert.equal((await fetch(`${base}${ext.base}..%2F..%2Fcograph.sqlite`)).status, 400);
});

test("a path inside a directory cannot leave it through a link", () => {
  const root = mkdtempSync(join(tmpdir(), "cograph-inside-"));
  const out = mkdtempSync(join(tmpdir(), "cograph-outside-"));
  writeFileSync(join(out, "id_ed25519"), "key");
  mkdirSync(join(root, "sub"));
  symlinkSync(join(out, "id_ed25519"), join(root, "key"));
  symlinkSync(out, join(root, "dir"));
  symlinkSync(join(out, "new"), join(root, "dangling"));
  symlinkSync(join(root, "sub"), join(root, "here"));
  const outside = (e: unknown) => e instanceof Error && /outside its directory|does not exist/.test(e.message);
  assert.throws(() => inside(root, "key"), outside);
  assert.throws(() => inside(root, "dir/id_ed25519"), outside);
  assert.throws(() => inside(root, "dir/new.txt"), outside);
  assert.throws(() => inside(root, "dangling"), outside);
  assert.throws(() => inside(root, "../x"), outside);
  assert.equal(inside(root, "sub/new.txt"), join(root, "sub", "new.txt"));
  assert.equal(inside(root, "here/a.txt"), join(root, "here", "a.txt"), "a link that stays inside is fine");
  assert.equal(inside(join(root, "here"), "a.txt"), join(root, "here", "a.txt"), "the root itself may be a link");
});

test("the check finds the problems of the manifest, the files, the scripts, the actions, the skills and the theme", async () => {
  const dir = join(home, "extensions", "broken");
  s.app.db.insert("extensions", { name: "broken", scope: "user", owner_id: s.app.users()[0].id, created: "x", updated: "x" });
  writeExt(dir, {
    name: "broken", description: "a broken one", apiVersion: 1,
    panels: [{ id: "a", title: "a", entry: "a.html" }, { id: "a", title: "b", entry: "missing.html" }],
    actions: { go: { run: ["node", "actions/none.mjs"] } },
    skills: "skills",
    theme: { tokens: { "--accent": "#fff", "--not-a-token": "#000" } },
  }, { "a.html": "<script src=\"/ext-sdk/cograph.js\"></script><script>let x = ;</script>", "bad.js": "function (", "skills/s1/SKILL.md": "---\nname: wrong\ndescription: d\n---\n" });
  const r = await call("POST", "/api/extensions/h.broken/check");
  assert.equal(r.ok, false);
  const text = r.problems.map((p: { message: string }) => p.message).join("\n");
  assert.match(text, /no file missing\.html/);
  assert.match(text, /two panels have the id "a"/);
  assert.match(text, /runs actions\/none\.mjs, and the folder has no such file/);
  assert.match(text, /the name in the frontmatter of SKILL\.md must be the name of the folder/);
  assert.match(text, /"--not-a-token" is not a token/);
  assert.ok(r.problems.some((p: { file: string }) => p.file === "bad.js"));
  assert.ok(r.problems.some((p: { file: string; message: string }) => p.file === "a.html" && /script 1 in the page/.test(p.message)));
  const log = await call("GET", "/api/extensions/h.broken/log");
  assert.ok(log.some((l: { from: string; level: string }) => l.from === "check" && l.level === "error"));
  writeFileSync(join(dir, "extension.json"), JSON.stringify({ name: "broken", description: "d", apiVersion: 2 }));
  assert.match((await call("GET", "/api/extensions/h.broken")).problems[0].message, /API version 2; this cograph gives version 1/);
  await call("DELETE", "/api/extensions/h.broken");
  assert.ok(!existsSync(dir));
});

const ACTION = `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { input, context } = JSON.parse(readFileSync(0, "utf8"));
if (input.fail) { console.error("asked to fail"); process.exit(3); }
writeFileSync(join(process.env.COGRAPH_OUT, "out.txt"), "made by " + context.by);
console.log("working");
console.log(JSON.stringify({ doubled: input.n * 2, project: process.env.COGRAPH_PROJECT_ID, thread: process.env.COGRAPH_THREAD_ID ?? null, hasToken: !!process.env.COGRAPH_TOKEN }));
`;

test("an action runs on the server with its input and the context, writes files, and returns the JSON of its last line", async () => {
  const dir = (await call("POST", "/api/extensions/new", { name: "acts", scope: "user", description: "actions" })).ext.dir;
  const m = JSON.parse(readFileSync(join(dir, "extension.json"), "utf8"));
  m.actions = { double: { run: ["node", "double.mjs"], description: "double a number" } };
  writeExt(dir, m, { "double.mjs": ACTION });
  assert.equal((await call("POST", "/api/extensions/h.acts/check")).ok, true);
  const r = await call("POST", "/api/extensions/h.acts/actions/double", { input: { n: 21 }, project: pid });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { doubled: 42, project: pid, thread: null, hasToken: true });
  assert.deepEqual(r.files, ["out.txt"]);
  const f = await fetch(`${base}${r.base}out.txt`, { headers: { authorization: `Bearer ${owner}` } });
  assert.match(await f.text(), /^made by /);
  const bad = await call("POST", "/api/extensions/h.acts/actions/double", { input: { fail: true } });
  assert.equal(bad.ok, false);
  assert.match(bad.log, /asked to fail/);
  assert.ok((await call("GET", "/api/extensions/h.acts/log")).some((l: { from: string; level: string }) => l.from === "action:double" && l.level === "error"));
  await assert.rejects(call("POST", "/api/extensions/h.acts/actions/nope", {}), status(404));
});

test("the result of an action is the JSON of one of its last lines, or its text", () => {
  assert.deepEqual(resultOf("a\nb\n{\"x\":1}\n"), { x: 1 });
  assert.deepEqual(resultOf("[1,2]"), [1, 2]);
  assert.deepEqual(resultOf("just text\n"), { text: "just text" });
});

test("a project extension lives in the worktree of a thread until it merges; the thread sees its own version", async () => {
  const t = await call("POST", `/api/projects/${pid}/threads`, { title: "timeline panel", kind: "extension" });
  const r = await call("POST", "/api/extensions/new", { name: "timeline", scope: "project", description: "a timeline", thread: t.id });
  assert.equal(r.ext.key, `t.${t.id}.timeline`);
  assert.ok(r.ext.dir.startsWith(t.worktree));
  const inThread = (await call("GET", `/api/extensions?project=${pid}&thread=${t.id}`)).extensions.map((e: { key: string }) => e.key);
  assert.ok(inThread.includes(`t.${t.id}.timeline`));
  const inMain = (await call("GET", `/api/extensions?project=${pid}`)).extensions.map((e: { key: string }) => e.key);
  assert.ok(!inMain.some((k: string) => k.endsWith(".timeline")));
  await assert.rejects(call("POST", "/api/extensions/new", { name: "x", scope: "project", description: "x" }), status(400));
  await assert.rejects(call("POST", `/api/extensions/t.${t.id}.timeline/share`, { user: "ana" }), status(400));
  // The agent of the thread makes and lists it with the command.
  const out = await agentCli(t, ["ext", "list"]);
  assert.match(out, /timeline \[project\] a timeline/);
});

/** Run the cograph command as the agent of a thread. It must not block: this process is the server. */
function agentCli(t: { id: string; worktree: string; project_id: string }, args: string[]): Promise<string> {
  const token = s.app.thread(t.id).token;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), ...args], {
      cwd: t.worktree, encoding: "utf8",
      env: { ...process.env, COGRAPH_URL: base, COGRAPH_TOKEN: token, COGRAPH_THREAD_ID: t.id, COGRAPH_PROJECT_ID: t.project_id },
    }, (err, stdout, stderr) => (err ? reject(new Error(`cograph ${args.join(" ")} failed: ${stderr}${stdout}`)) : resolve(stdout)));
  });
}

test("the skills of an extension reach the agents that see it", async () => {
  const dir = (await call("POST", "/api/extensions/new", { name: "fx-skill", scope: "fleet", description: "with a skill" })).ext.dir;
  const m = JSON.parse(readFileSync(join(dir, "extension.json"), "utf8"));
  writeExt(dir, { ...m, skills: "skills" }, { "skills/render-fx/SKILL.md": "---\nname: render-fx\ndescription: Add grain to a render with the fx extension\n---\n\n# render-fx\n" });
  const list = await call("GET", `/api/skills?project=${pid}`);
  const skill = list.skills.find((x: { name: string }) => x.name === "render-fx");
  assert.equal(skill?.scope, "extension");
  const doc = await call("GET", `/api/skills/render-fx?project=${pid}`);
  assert.match(doc.text, /# render-fx/);
  assert.equal(doc.dir, join(dir, "skills", "render-fx"));
});

test("a person uses the theme of an extension; the theme goes when the extension goes", async () => {
  const dir = (await call("POST", "/api/extensions/new", { name: "night", scope: "user", description: "night colors" })).ext.dir;
  await assert.rejects(call("POST", "/api/me/theme", { key: "h.night" }), status(400));
  writeExt(dir, { name: "night", description: "night colors", apiVersion: 1, theme: { tokens: { "--accent": "#7aa2ff", "--bg": "#0b0d14" } } });
  await call("POST", "/api/me/theme", { key: "h.night" });
  assert.equal((await call("GET", `/api/extensions?project=${pid}`)).theme, "h.night");
  // The theme is the theme of one person.
  assert.equal((await call("GET", `/api/extensions?project=${pid}`, undefined, other.token)).theme, null);
  await call("DELETE", "/api/extensions/h.night");
  assert.equal((await call("GET", `/api/extensions?project=${pid}`)).theme, null);
});

test("a panel keeps a JSON value for each person, and logs lines", async () => {
  await call("POST", "/api/extensions/h.mine/data", { value: { preset: "warm" } });
  assert.deepEqual((await call("GET", "/api/extensions/h.mine/data")).value, { preset: "warm" });
  assert.equal((await call("GET", "/api/extensions/h.mine/data", undefined, other.token)).value, null);
  await call("POST", "/api/extensions/h.mine/log", { lines: [{ level: "error", from: "panel:main", text: "TypeError: x is undefined" }] });
  const log = await call("GET", "/api/extensions/h.mine/log?last=5");
  assert.equal(log.at(-1).text, "TypeError: x is undefined");
  assert.equal(log.at(-1).from, "panel:main");
});

test("a panel writes a file in a thread, and with a message it is a commit with a change record of the person", async () => {
  const t = await call("POST", `/api/projects/${pid}/threads`, { title: "edit from a panel" });
  const plain = await call("POST", `/api/threads/${t.id}/files`, { path: "notes/plan.md", text: "draft" });
  assert.equal(plain.change, null);
  assert.equal(readFileSync(join(t.worktree, "notes/plan.md"), "utf8"), "draft");
  const r = await call("POST", `/api/threads/${t.id}/files`, { path: "notes/plan.md", text: "final", message: "write the plan from the panel" });
  assert.equal(r.change.reason, "write the plan from the panel");
  assert.deepEqual(r.change.files.map((f: { path: string }) => f.path), ["notes/plan.md"]);
  assert.equal(r.change.author, s.app.users()[0].name);
  // The agent of the thread has another file in the index: the change of the person names only its own file.
  writeFileSync(join(t.worktree, "agent-work.md"), "the agent's work");
  await new Promise<void>((r, j) => execFile("git", ["add", "agent-work.md"], { cwd: t.worktree }, (e) => (e ? j(e) : r())));
  const only = await call("POST", `/api/threads/${t.id}/files`, { path: "notes/plan.md", text: "final 2", message: "change the plan" });
  assert.deepEqual(only.change.files.map((f: { path: string }) => f.path), ["notes/plan.md"]);
  await assert.rejects(call("POST", `/api/threads/${t.id}/files`, { path: "../escape.txt", text: "x" }), status(400));
  await assert.rejects(call("POST", `/api/threads/${t.id}/files`, { path: ".git/config", text: "x" }), status(400));
});

test("a picture of a panel shows the panel, not an empty page", { skip: !findChrome() && "no Chrome or Chromium on this machine" }, async () => {
  const dir = join(home, "extensions", "mine");
  writeFileSync(join(dir, "panel.js"), "(async () => { const c = await cograph.ready; document.documentElement.style.background = '#ffffff'; document.body.style.background = '#ffffff'; document.getElementById('out').textContent = c.project.name; })();\n");
  for (let i = 0; i < 3; i++) {
    const out = join(home, `shot-${i}.png`);
    await shootPanel({ url: hostUrl(base, owner, "h.mine", { project: pid }), out, width: 400, height: 200, waitMs: 1000 });
    const img = await loadImage(out);
    const c = createCanvas(img.width, img.height);
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0);
    const px = x.getImageData(img.width - 5, img.height - 5, 1, 1).data;
    assert.ok(px[0] > 200 && px[1] > 200, `the picture ${i} has the white of the panel`);
  }
});

test("each event of the hub matches its schema", () => {
  assert.deepEqual(eventProblems, []);
});
