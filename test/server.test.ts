/**
 * The server loop with agents off: a person and the `cograph` command stand in
 * for the agent. Project, thread, change record, render, notes, approval,
 * the merge queue, a conflict, the fleet and the asset store.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { contractProblem, eventProblem } from "./contract.ts";
import { RENDERS } from "./timeout.ts";

const home = mkdtempSync(join(tmpdir(), "cograph-test-"));
const port = 42000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, renderSlots: 1 });
const base = `http://127.0.0.1:${port}`;
const owner = s.login!;
const eventProblems: string[] = [];
s.app.hub.subscribe((e) => { const p = eventProblem(e); if (p) eventProblems.push(p); });

after(() => {
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown, token = owner): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status });
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

/** Run the cograph command as the agent of a thread. It must not block: this process is the server. */
function agentCli(t: any, args: string[]): Promise<string> {
  const token = s.app.thread(t.id).token;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), ...args], {
      cwd: t.worktree, encoding: "utf8",
      env: { ...process.env, COGRAPH_URL: base, COGRAPH_TOKEN: token, COGRAPH_THREAD_ID: t.id, COGRAPH_PROJECT_ID: t.project_id },
    }, (err, stdout, stderr) => (err ? reject(new Error(`cograph ${args.join(" ")} failed: ${stderr}${stdout}`)) : resolve(stdout)));
  });
}

function editJson(file: string, f: (j: any) => void) {
  const j = JSON.parse(readFileSync(file, "utf8"));
  f(j);
  writeFileSync(file, JSON.stringify(j));
}

async function waitRender(id: string): Promise<any> {
  for (let i = 0; i < 120; i++) {
    const r = await call("GET", `/api/renders/${id}`);
    if (["done", "failed", "cancelled"].includes(r.status) && r.review !== "pending") return r;
    await new Promise((x) => setTimeout(x, 250));
  }
  throw new Error("the render did not finish");
}

test("a request with no token or a bad token gets 401", async () => {
  await assert.rejects(call("GET", "/api/projects", undefined, ""), (e: any) => e.status === 401);
  await assert.rejects(call("GET", "/api/projects", undefined, "cgu_nope"), (e: any) => e.status === 401);
});

test("a body that is not a JSON object gets 400", async () => {
  for (const body of [null, 3, "text", [1, 2]]) {
    await assert.rejects(call("POST", "/api/projects", body), (e: any) => e.status === 400 && /not a JSON object/.test(e.message));
  }
});

test("the whole loop: thread, change, render, notes, approval, merge", RENDERS, async () => {
  const [p] = await call("GET", "/api/projects");
  assert.equal(p.name, "cograph demo");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "slower title", kind: "shot" });
  assert.ok(existsSync(join(t.worktree, "shots/title/shot.json")), "the worktree has the source");
  assert.equal(t.token, undefined, "the API never shows a thread token");

  // The agent changes a layer and commits with a reason.
  editJson(join(t.worktree, "shots/title/layers/title.json"), (j) => { j.props.fill = "#ffcc00"; });
  assert.match(await agentCli(t, ["validate"]), /^ok:/m);
  assert.match(await agentCli(t, ["change", "-m", "Yellow title, as the brief asks"]), /committed [0-9a-f]{8} with change/);
  const log = execFileSync("git", ["log", "-1", "--format=%B"], { cwd: t.worktree, encoding: "utf8" });
  assert.match(log, /Cograph-Change: [0-9a-f-]{36}/);
  const changes = await call("GET", `/api/projects/${p.id}/changes?thread=${t.id}`);
  assert.equal(changes[0].reason, "Yellow title, as the brief asks");
  assert.deepEqual(changes[0].files.map((f: any) => f.path), ["shots/title/layers/title.json"]);

  // A full render needs a commit.
  writeFileSync(join(t.worktree, "notes.md"), "scratch");
  await assert.rejects(call("POST", `/api/projects/${p.id}/renders`, { target: "shot:title", thread: t.id }), (e: any) => e.status === 409 && /commit your changes/.test(e.message));
  await agentCli(t, ["change", "-m", "Keep a scratch file"]);

  // The agent renders; with agents off, the render waits for a person.
  const out = await agentCli(t, ["render", "shot:title"]);
  assert.match(out, /checks: (pass|warn)/);
  const renders = await call("GET", `/api/projects/${p.id}/renders?thread=${t.id}`);
  const r = await waitRender(renders[0].id);
  assert.equal(r.status, "done");
  assert.equal(r.version, 1);
  assert.equal(r.review, "ready");
  assert.equal(r.info.frames, 120);

  // A person writes a note with a drawing and sends it.
  const note = await call("POST", `/api/projects/${p.id}/notes`, { renderId: r.id, frameIn: 20, frameOut: 30, text: "bigger", shapes: [{ type: "box", x: 0.1, y: 0.1, w: 0.3, h: 0.2, color: "#f00", width: 0.004 }, { type: "bogus" }] });
  assert.equal(note.shapes.length, 1, "a shape that is not valid is dropped");
  await assert.rejects(call("POST", `/api/renders/${r.id}/send-notes`), (e: any) => e.status === 503, "no agent to send to");

  // The agent answers the note with a change, and replies to it.
  editJson(join(t.worktree, "shots/title/layers/title.json"), (j) => { j.props.size = 240; });
  await agentCli(t, ["change", "-m", "Bigger title", "--note", note.id.slice(0, 8)]);
  await agentCli(t, ["note", "reply", note.id.slice(0, 8), "Made it 240 px"]);
  const notes = await call("GET", `/api/projects/${p.id}/notes?render=${r.id}`);
  assert.equal(notes.find((n: any) => n.id === note.id).status, "addressed");
  assert.equal(notes.find((n: any) => n.parent_id === note.id).text, "Made it 240 px");

  await agentCli(t, ["render", "shot:title"]);
  const r2 = await waitRender((await call("GET", `/api/projects/${p.id}/renders?thread=${t.id}`))[0].id);
  assert.equal(r2.version, 2);
  const ch = await call("GET", `/api/renders/${r2.id}/changes`);
  assert.equal(ch.changes.length, 3);
  assert.match(ch.stat, /title\.json/);

  // An agent cannot approve; a person can, and the queue merges the branch.
  await assert.rejects(call("POST", `/api/renders/${r2.id}/approve`, {}, s.app.thread(t.id).token), (e: any) => e.status === 403);
  const res = await call("POST", `/api/renders/${r2.id}/approve`, { body: "good" });
  assert.equal(res.render.review, "approved");
  let merges: any[] = [];
  for (let i = 0; i < 40; i++) {
    merges = await call("GET", `/api/projects/${p.id}/merges`);
    if (merges[0]?.status === "merged") break;
    await new Promise((x) => setTimeout(x, 100));
  }
  assert.equal(merges[0].status, "merged");
  const main = JSON.parse(execFileSync("git", ["show", "main:shots/title/layers/title.json"], { cwd: p.repo, encoding: "utf8" }));
  assert.equal(main.props.fill, "#ffcc00");
  assert.equal((await call("GET", `/api/threads/${t.id}`)).state, "merged");

  // A later render of the same target compares with the approved one.
  const t2 = await call("POST", `/api/projects/${p.id}/threads`, { title: "compare", kind: "shot" });
  editJson(join(t2.worktree, "shots/title/layers/tag.json"), (j) => { j.props.fill = "#ff0000"; });
  await agentCli(t2, ["change", "-m", "Red tagline"]);
  await agentCli(t2, ["render", "shot:title"]);
  const r3 = await waitRender((await call("GET", `/api/projects/${p.id}/renders?thread=${t2.id}`))[0].id);
  const cmp = r3.checks.checks.find((c: any) => c.id === "compare");
  assert.ok(cmp, "the compare check runs");
  assert.match(cmp.detail, /frames changed/);
});

test("two branches that change one value conflict, and the queue says so", async () => {
  const [p] = await call("GET", "/api/projects");
  const a = await call("POST", `/api/projects/${p.id}/threads`, { title: "A", kind: "shot" });
  const b = await call("POST", `/api/projects/${p.id}/threads`, { title: "B", kind: "shot" });
  editJson(join(a.worktree, "shots/logo/shot.json"), (j) => { j.duration = 160; });
  editJson(join(b.worktree, "shots/logo/shot.json"), (j) => { j.duration = 140; });
  await agentCli(a, ["change", "-m", "Longer logo"]);
  await agentCli(b, ["change", "-m", "Shorter logo"]);
  await call("POST", `/api/threads/${a.id}/approve`, {});
  await call("POST", `/api/threads/${b.id}/approve`, {});
  let merges: any[] = [];
  for (let i = 0; i < 40; i++) {
    merges = await call("GET", `/api/projects/${p.id}/merges`);
    const mine = merges.filter((m) => [a.id, b.id].includes(m.thread_id));
    if (mine.length === 2 && mine.every((m) => !["queued", "merging"].includes(m.status))) break;
    await new Promise((x) => setTimeout(x, 100));
  }
  const ma = merges.find((m) => m.thread_id === a.id), mb = merges.find((m) => m.thread_id === b.id);
  assert.equal(ma.status, "merged");
  assert.equal(mb.status, "conflict");
  assert.match(mb.message, /shots\/logo\/shot\.json/);
  // The main checkout stays clean after the conflict.
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: p.repo, encoding: "utf8" }), "");
});

test("a range or a base that is a git option is refused", async () => {
  const [p] = await call("GET", "/api/projects");
  await assert.rejects(call("GET", `/api/projects/${p.id}/changes?range=${encodeURIComponent("--output=/tmp/x..HEAD")}`), (e: any) => e.status === 400);
  await assert.rejects(call("POST", `/api/projects/${p.id}/threads`, { title: "x", base: "--orphan" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", `/api/projects/${p.id}/threads`, { title: "x", base: "no-such-branch" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", `/api/notes/${encodeURIComponent("%")}/status`, { status: "resolved" }), (e: any) => e.status === 400);
});

test("a machine joins with the join token; its host name names it, and the same host is the same client", async () => {
  const fleet = await call("GET", "/api/fleet");
  await assert.rejects(call("POST", "/api/join", { host: "rita-laptop" }, "not-the-token"), (e: any) => e.status === 401);
  const a = await call("POST", "/api/join", { host: "rita-laptop.tail1234.ts.net" }, fleet.token);
  assert.equal(a.name, "rita-laptop");
  const b = await call("POST", "/api/join", { host: "rita-laptop" }, fleet.token);
  assert.equal(b.id, a.id, "a second login from the host is the same client");
  assert.notEqual(b.token, a.token);
  assert.equal((await call("GET", "/api/me", undefined, a.token)).name, "rita-laptop");
  assert.equal((await call("GET", "/api/me", undefined, b.token)).host, "rita-laptop");
  // There are no roles: a client that joined does all the work.
  const [p] = await call("GET", "/api/projects", undefined, a.token);
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "from rita" }, a.token);
  assert.equal(t.created_by, "rita-laptop");
});

test("a new name shows on the past work of a client; a name in use or a name of the server is refused", async () => {
  const { token } = await call("POST", "/api/join", { host: "mo-desk" }, (await call("GET", "/api/fleet")).token);
  const [p] = await call("GET", "/api/projects", undefined, token);
  const [r] = await call("GET", `/api/projects/${p.id}/renders`, undefined, token);
  const n = await call("POST", `/api/projects/${p.id}/notes`, { renderId: r.id, frameIn: 1, text: "nice" }, token);
  assert.equal(n.author, "mo-desk");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "mo" }, token);
  await call("POST", "/api/me/name", { name: "mo" }, token);
  assert.equal((await call("GET", "/api/me", undefined, token)).name, "mo");
  const notes = await call("GET", `/api/projects/${p.id}/notes?render=${r.id}`, undefined, token);
  assert.ok(notes.some((x: any) => x.id === n.id && x.author === "mo"), "the note shows the new name");
  assert.ok(!notes.some((x: any) => x.author === "mo-desk"));
  const items = await call("GET", `/api/threads/${t.id}/items`, undefined, token);
  assert.equal(items[0].author, "mo");
  assert.match(items[0].data.text, /^mo started the thread/);
  await assert.rejects(call("POST", "/api/me/name", { name: "rita-laptop" }, token), (e: any) => e.status === 409);
  await assert.rejects(call("POST", "/api/me/name", { name: "reviewer" }, token), (e: any) => e.status === 400);
  await assert.rejects(call("POST", "/api/me/name", { name: "no spaces" }, token), (e: any) => e.status === 400);
});

test("a new join token stops new joins with the old one; the clients that joined keep their logins", async () => {
  const old = (await call("GET", "/api/fleet")).token;
  const { token } = await call("POST", "/api/join", { host: "pat-box" }, old);
  await assert.rejects(call("POST", "/api/fleet/token", { token: "only-15-letters" }), (e: any) => e.status === 400);
  await assert.rejects(call("POST", "/api/fleet/token", { token: "cgu_aaaaaaaaaaaa" }), (e: any) => e.status === 400);
  const f = await call("POST", "/api/fleet/token", { token: "studio-fleet-2026" });
  assert.equal(f.token, "studio-fleet-2026");
  assert.equal(f.commands.worker, `cograph worker --server ${f.url} --token studio-fleet-2026`);
  await assert.rejects(call("POST", "/api/join", { host: "new-box" }, old), (e: any) => e.status === 401);
  assert.equal((await call("POST", "/api/join", { host: "new-box" }, "studio-fleet-2026")).name, "new-box");
  assert.equal((await call("GET", "/api/me", undefined, token)).name, "pat-box");
  const r = await call("POST", "/api/fleet/token", {});
  assert.match(r.token, /^cgf_[0-9a-f]{32}$/);
});

test("the serve mode changes the addresses that the server listens on, while it runs", async () => {
  assert.equal((await call("GET", "/api/fleet")).mode, "localhost");
  const lan = await call("POST", "/api/fleet/mode", { mode: "lan" });
  assert.equal(lan.mode, "lan");
  assert.deepEqual(lan.listening, ["0.0.0.0"]);
  // The agents and the command line of the machine still reach the server on 127.0.0.1.
  assert.equal((await call("GET", "/api/fleet")).mode, "lan");
  const back = await call("POST", "/api/fleet/mode", { mode: "localhost" });
  assert.deepEqual(back.listening, ["127.0.0.1"]);
  assert.equal(back.url, `http://127.0.0.1:${port}`);
  await assert.rejects(call("POST", "/api/fleet/mode", { mode: "everywhere" }), (e: any) => e.status === 400);
  // The fleet agent is gone: the project agent sets up the fleet now, and it needs agents.
  await assert.rejects(call("POST", "/api/fleet/chat", { text: "serve on tailscale" }), (e: any) => e.status === 404);
  const [p] = await call("GET", "/api/projects");
  await assert.rejects(call("POST", `/api/projects/${p.id}/agent`, { text: "serve on tailscale" }), (e: any) => e.status === 503);
});

test("cograph join saves the login of a terminal client", async () => {
  const token = (await call("GET", "/api/fleet")).token;
  const cliHome = mkdtempSync(join(tmpdir(), "cograph-cli-"));
  const out = await new Promise<string>((resolve, reject) => execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), "join", "--server", base, "--token", token], {
    encoding: "utf8", env: { ...process.env, COGRAPH_HOME: cliHome, COGRAPH_URL: "", COGRAPH_TOKEN: "" },
  }, (err, stdout, stderr) => (err ? reject(new Error(stderr + stdout)) : resolve(stdout))));
  assert.match(out, /^joined /);
  const saved = JSON.parse(readFileSync(join(cliHome, "client.json"), "utf8"));
  assert.equal(saved.url, base);
  assert.match(saved.token, /^cgu_/);
  assert.equal((await call("GET", "/api/me", undefined, saved.token)).kind, "person");
});

test("a project is archived and brought back", async () => {
  const [p] = await call("GET", "/api/projects");
  await call("POST", `/api/projects/${p.id}/archive`, { archived: true });
  assert.equal((await call("GET", "/api/projects")).find((x: any) => x.id === p.id).archived, 1);
  await call("POST", `/api/projects/${p.id}/archive`, { archived: false });
  assert.equal((await call("GET", "/api/projects")).find((x: any) => x.id === p.id).archived, 0);
});

test("import puts a file in the store, the manifest and the worktree; cleanup removes only unused files", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "logo image", kind: "shot" });
  const png = join(t.worktree, ".cograph", "logo.png");
  const { createCanvas } = await import("@napi-rs/canvas");
  const c = createCanvas(64, 64);
  c.getContext("2d").fillRect(0, 0, 32, 32);
  writeFileSync(png, c.toBuffer("image/png"));
  await agentCli(t, ["import", png, "--as", "assets/images/logo.png"]);
  const m = JSON.parse(readFileSync(join(t.worktree, "assets.json"), "utf8"));
  const e = m.assets["assets/images/logo.png"];
  assert.match(e.hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(e.kind, "reference");
  assert.ok(lstatSync(join(t.worktree, "assets/images/logo.png")).isSymbolicLink(), "a reference file is a link into the store");
  assert.match(execFileSync("git", ["log", "-1", "--format=%s"], { cwd: t.worktree, encoding: "utf8" }), /Import logo\.png/);
  // The asset is in use on a live branch, so cleanup keeps it.
  const list = await call("GET", `/api/projects/${p.id}/assets`);
  assert.equal(list[0].branches[0].path, "assets/images/logo.png");
  const removed = await call("POST", `/api/projects/${p.id}/cleanup`, { hashes: [e.hash] });
  assert.deepEqual(removed.removed, []);
  // An image layer that uses it renders.
  editJson(join(t.worktree, "shots/title/shot.json"), (j) => { j.layers.push("logoimg"); });
  writeFileSync(join(t.worktree, "shots/title/layers/logoimg.json"), JSON.stringify({ id: "logoimg", type: "image", transform: { position: [200, 200] }, props: { asset: "assets/images/logo.png", size: [128, 128] } }));
  await agentCli(t, ["change", "-m", "Add the logo"]);
  const out = await agentCli(t, ["render", "shot:title", "--draft"]);
  assert.match(out, /pass Assets/);
  // Archive the thread: the asset is no longer on a live branch, so cleanup may remove it.
  await call("POST", `/api/threads/${t.id}/archive`);
  const removed2 = await call("POST", `/api/projects/${p.id}/cleanup`, { hashes: [e.hash] });
  assert.deepEqual(removed2.removed, [e.hash]);
});

test("an agent lists, downloads and cleans up the asset store with cograph assets", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "asset chores", kind: "shot" });
  const up = await fetch(`${base}/api/projects/${p.id}/assets?name=notes.txt`, { method: "POST", headers: { authorization: `Bearer ${owner}`, "content-type": "application/octet-stream" }, body: "unused words" });
  const { hash } = await up.json();
  const listed = await agentCli(t, ["assets", "--kind", "text", "--unused"]);
  assert.match(listed, /notes\.txt  \(unused\)/);
  const out = join(t.worktree, ".cograph", "got");
  await agentCli(t, ["assets", "get", "--ext", "txt", "--out", out]);
  assert.equal(readFileSync(join(out, "notes.txt"), "utf8"), "unused words");
  await assert.rejects(agentCli(t, ["assets", "cleanup", "a"]), /too short/);
  assert.match(await agentCli(t, ["assets", "cleanup", "--ext", "txt", "--dry-run"]), /would remove 1 files/);
  assert.ok((await call("GET", `/api/projects/${p.id}/assets`)).some((a: any) => a.hash === hash), "a dry run removes nothing");
  assert.match(await agentCli(t, ["assets", "cleanup", "--ext", "txt"]), /removed 1 files/);
  assert.ok(!(await call("GET", `/api/projects/${p.id}/assets`)).some((a: any) => a.hash === hash));
});

test("exports download from the API", async () => {
  const [p] = await call("GET", "/api/projects");
  const res = await fetch(`${base}/api/projects/${p.id}/export?kind=lottie&target=shot:logo`, { headers: { authorization: `Bearer ${owner}` } });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.ok(j.op > 0 && j.layers.length > 0);
  const otio = await fetch(`${base}/api/projects/${p.id}/export?kind=otio&target=edit`, { headers: { authorization: `Bearer ${owner}` } });
  assert.equal((await otio.json()).OTIO_SCHEMA, "Timeline.1");
});

test("an artifact is a file in any format; it can deliver an approved item, and it keeps its file in the store", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "script as text", kind: "script" });
  const other = await call("POST", `/api/projects/${p.id}/threads`, { title: "other", kind: "script" });
  await call("POST", `/api/threads/${t.id}/approve`, { body: "the script is good" });
  const approved = await call("GET", `/api/projects/${p.id}/approved?thread=${t.id}`);
  assert.equal(approved[0].of, `thread:${t.id}`);
  assert.equal(approved[0].label, `the thread "script as text"`);

  // The person approved the thread; the artifact is the script as a plain text file.
  writeFileSync(join(t.worktree, "script.txt"), "INT. STUDIO - NIGHT\n");
  const out = await agentCli(t, ["artifact", "script.txt", "--of", `thread:${t.id}`, "--request", "the script as a text file", "--note", "draft two"]);
  assert.match(out, /delivered the artifact script\.txt for the thread "script as text"/);
  const [a] = await call("GET", `/api/projects/${p.id}/artifacts?thread=${t.id}`);
  assert.equal(a.name, "script.txt");
  assert.equal(a.request, "the script as a text file");
  assert.equal(a.note, "draft two");
  assert.equal(a.author_kind, "agent");
  const file = await fetch(`${base}/api/artifacts/${a.id}/file`, { headers: { authorization: `Bearer ${owner}` } });
  assert.match(file.headers.get("content-disposition") ?? "", /filename="script\.txt"/);
  assert.equal(await file.text(), "INT. STUDIO - NIGHT\n");
  assert.match(await agentCli(t, ["artifacts"]), /script\.txt for the thread "script as text" \(asked: the script as a text file\)/);

  // The asset store counts the file as used, so cleanup keeps it.
  const assets = await call("GET", `/api/projects/${p.id}/assets`);
  assert.deepEqual(assets.find((x: any) => x.hash === a.hash).branches, [{ branch: "artifacts", path: "script.txt" }]);

  // A render that is not in the project, a directory, and the thread of another agent are refused.
  await assert.rejects(agentCli(t, ["artifact", "script.txt", "--of", "render:deadbeef"]), /no render "deadbeef"/);
  await assert.rejects(agentCli(t, ["artifact", "script.txt", "--of", "board:nope"]), /no board "nope"/);
  await assert.rejects(agentCli(t, ["artifact", "script.txt", "--of", "shot:nope"]), /no shot "nope"/);
  await assert.rejects(agentCli(t, ["artifact", "script.txt", "--of", "thread:0000"]), /no thread "0000"/);
  await assert.rejects(agentCli(t, ["artifact", "script.txt", "--of", "a typo"]), /is not an item/);
  assert.match(await agentCli(t, ["artifact", "script.txt", "--of", "shot:title"]), /for shot:title/);
  await assert.rejects(agentCli(t, ["artifact", "shots"]), /is a directory/);
  const res = await fetch(`${base}/api/threads/${other.id}/artifacts?name=x.txt`, { method: "POST", headers: { authorization: `Bearer ${s.app.thread(t.id).token}` }, body: "x" });
  assert.equal(res.status, 403);

  // Only a person removes an artifact from the list.
  await assert.rejects(call("DELETE", `/api/artifacts/${a.id}`, undefined, s.app.thread(t.id).token), (e: any) => e.status === 403);
  await call("DELETE", `/api/artifacts/${a.id}`);
  assert.ok(!(await call("GET", `/api/projects/${p.id}/artifacts?thread=${t.id}`)).some((x: any) => x.id === a.id));
});

test("the server serves its system fonts by family, so the preview draws the faces of the render", async () => {
  const { systemFonts } = await import("../src/node/fonts.ts");
  const [family] = systemFonts().keys();
  if (!family) return; // a machine with no system fonts
  const faces = await call("GET", `/api/fonts?family=${encodeURIComponent(family.toUpperCase())}`);
  assert.ok(faces.length > 0, "the family matches in any case");
  const res = await fetch(`${base}/api/fonts/file?family=${encodeURIComponent(family)}&i=${faces[0].i}`, { headers: { authorization: `Bearer ${owner}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^font\//);
  assert.deepEqual(await call("GET", "/api/fonts?family=No%20Such%20Font"), []);
});

test("the main view plays the render of the commit of main, or the last approved render", RENDERS, async () => {
  const [p] = await call("GET", "/api/projects");
  let main = await call("GET", `/api/projects/${p.id}/main`);
  assert.match(main.head, /^[0-9a-f]{40}$/);
  const title = main.targets.find((x: any) => x.target === "shot:title");
  assert.ok(title, "each target of main is listed");
  // The whole-loop test approved a render of shot:title and merged it; main moved after it.
  assert.equal(title.approved?.review, "approved");
  // A person renders main; that render is the current one.
  const r = await call("POST", `/api/projects/${p.id}/renders`, { target: "shot:logo" });
  assert.equal(r.thread_id, null);
  await waitRender(r.id);
  main = await call("GET", `/api/projects/${p.id}/main`);
  const logo = main.targets.find((x: any) => x.target === "shot:logo");
  assert.equal(logo.current.id, r.id);
  assert.equal(logo.current.commit_sha, main.head);
});

test("the space: an agent shows files, a person adds a reference and draws on it, and a video becomes playable", RENDERS, async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "space", kind: "general" });
  // The agent shows a still and a text.
  const still = (await agentCli(t, ["still", "shot:logo", "--frame", "60"])).trim();
  assert.match(await agentCli(t, ["show", still, "--title", "option A", "--note", "the warm one"]), /put "option A" in the space/);
  await agentCli(t, ["show", "--text", "Which one do you like?"]);
  await agentCli(t, ["show", "board:main"]);
  // A preview is a draft render that the server makes, so each machine shows the same pixels.
  await agentCli(t, ["show", "preview:shot:logo"]);
  let items = await call("GET", `/api/threads/${t.id}/space`);
  assert.deepEqual(items.map((i: any) => i.kind), ["media", "text", "board", "render"]);
  assert.equal(items[3].render.draft, true);
  assert.equal(items[3].render.target, "shot:logo");
  assert.equal(items[0].meta.class, "image");
  assert.equal(items[0].meta.note, "the warm one");
  // The chat row of each card names the card, so the chat can show it in the space.
  const shown = (await call("GET", `/api/threads/${t.id}/items`)).filter((i: any) => i.kind === "event" && i.data.event === "space");
  assert.equal(shown[0].data.itemId, items[0].id);
  assert.equal(shown[0].data.title, "option A");
  // A render of the thread goes into the space by itself; a draft does not.
  await agentCli(t, ["render", "shot:logo", "--draft"]);
  items = await call("GET", `/api/threads/${t.id}/space`);
  assert.equal(items.filter((i: any) => i.kind === "render").length, 1, "a draft gets no card");
  await agentCli(t, ["render", "shot:logo"]);
  items = await call("GET", `/api/threads/${t.id}/space`);
  // The draft card of the preview stays; the full render gets a card of its own.
  const card = items.find((i: any) => i.kind === "render" && !i.render.draft);
  assert.equal(card.render.status, "done");
  // A new version of the target takes the same card.
  await agentCli(t, ["render", "shot:logo"]);
  items = await call("GET", `/api/threads/${t.id}/space`);
  const cards = items.filter((i: any) => i.kind === "render" && !i.render.draft);
  assert.equal(cards.length, 1, "one card for one target");
  assert.equal(cards[0].id, card.id);
  assert.equal(cards[0].render.version, card.render.version + 1);
  // A person drops a video; the server makes a package that plays frame by frame.
  const r = (await call("GET", `/api/projects/${p.id}/renders?thread=${t.id}&drafts=1`)).find((x: any) => x.status === "done");
  const video = readFileSync(join(home, "renders", r.id, "video.mp4"));
  const res = await fetch(`${base}/api/threads/${t.id}/space/file?name=ref.mp4`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: video });
  const vid = await res.json();
  assert.equal(vid.meta.class, "video");
  let pkg: any;
  for (let i = 0; i < 80; i++) {
    pkg = await call("GET", `/api/renders/${vid.meta.renderId}`);
    if (pkg.status === "done" || pkg.status === "failed") break;
    await new Promise((x) => setTimeout(x, 250));
  }
  assert.equal(pkg.status, "done", pkg.error);
  assert.equal(pkg.info.frames, r.info.frames, "the package has a frame for each frame of the video");
  // A note on the image item, and a note on frame 10 of the video.
  const n1 = await call("POST", `/api/projects/${p.id}/notes`, { itemId: items[0].id, text: "warmer", shapes: [{ type: "arrow", from: [0.1, 0.1], to: [0.5, 0.5], color: "#f00", width: 0.004 }] });
  assert.equal(n1.item_id, items[0].id);
  const n2 = await call("POST", `/api/projects/${p.id}/notes`, { itemId: vid.id, frameIn: 10, text: "like this" });
  assert.equal(n2.render_id, vid.meta.renderId);
  // With agents off, feedback cannot go, and nothing is marked as sent.
  await assert.rejects(call("POST", `/api/threads/${t.id}/feedback`, { text: "go" }), (e: any) => e.status === 503);
  items = await call("GET", `/api/threads/${t.id}/space`);
  assert.equal(items.find((i: any) => i.id === vid.id).sent, false);
  // Move, then remove.
  const moved = await call("PATCH", `/api/space/${items[1].id}`, { x: 900, y: 40, w: 300 });
  assert.equal(moved.x, 900);
  await call("DELETE", `/api/space/${items[1].id}`);
  assert.equal((await call("GET", `/api/threads/${t.id}/space`)).some((i: any) => i.id === items[1].id), false);
  // An agent cannot change the space of another thread.
  const other = await call("POST", `/api/projects/${p.id}/threads`, { title: "other", kind: "general" });
  await assert.rejects(call("PATCH", `/api/space/${items[0].id}`, { x: 1 }, s.app.thread(other.id).token), (e: any) => e.status === 403);
});

test("a file that an agent or a person wrote cannot run a script on the cograph origin", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "files", kind: "general" });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(localStorage.cograph_token)</script></svg>';
  writeFileSync(join(t.worktree, "x.svg"), svg);
  writeFileSync(join(t.worktree, "x.html"), "<script>alert(1)</script>");
  await agentCli(t, ["show", join(t.worktree, "x.svg")]);
  await agentCli(t, ["show", join(t.worktree, "x.html")]);
  const items = await call("GET", `/api/threads/${t.id}/space`);
  const urls = [
    ...items.map((i: any) => `/api/space/${i.id}/file`),
    `/api/projects/${p.id}/asset?thread=${t.id}&path=x.svg`,
    `/api/projects/${p.id}/asset?thread=${t.id}&path=x.html`,
    `/api/assets/${encodeURIComponent(items[0].ref)}`,
  ];
  for (const u of urls) {
    const res = await fetch(base + u, { headers: { authorization: `Bearer ${owner}` } });
    assert.equal(res.status, 200, u);
    assert.match(res.headers.get("content-security-policy") ?? "", /^sandbox/, u);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", u);
    await res.arrayBuffer();
  }
  // The client itself is trusted.
  const page = await fetch(base + "/");
  assert.equal(page.headers.get("content-security-policy"), null);
  // An agent may not move or remove a card that a person added.
  const res = await fetch(`${base}/api/threads/${t.id}/space/file?name=ref.png`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: readFileSync(join(home, "renders", (await call("GET", `/api/projects/${p.id}/renders`))[0].id, "contact.png")) });
  const card = await res.json();
  await assert.rejects(call("DELETE", `/api/space/${card.id}`, undefined, s.app.thread(t.id).token), (e: any) => e.status === 403);
  // The agent may still remove its own card.
  await call("DELETE", `/api/space/${items[0].id}`, undefined, s.app.thread(t.id).token);
});

test("a file that went with a chat message is a card that is already sent", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "chat file", kind: "general" });
  const { hash } = s.app.store.putBytes(new TextEncoder().encode("a reference"));
  const card = s.space.addFile(t.id, hash, "notes.txt", { kind: "person", name: "dylan" }, { sent: true });
  assert.equal(card.sent, true);
  const items = await call("GET", `/api/threads/${t.id}/space`);
  assert.equal(items.find((i: any) => i.id === card.id).sent, true, "it does not count as feedback that is not sent");
});

test("a chat message carries its files to the agent, into the asset store and into the space", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "chat message file" });
  // With agents off, a stand-in agent takes the message.
  const got: { text: string; images: { path: string; mime: string }[]; display: any }[] = [];
  s.app.onThreadMessage = (_t, text, _a, images, display) => { got.push({ text, images: images ?? [], display }); };
  try {
    const png = readFileSync(join(home, "renders", (await call("GET", `/api/projects/${p.id}/renders`))[0].id, "contact.png"));
    await call("POST", `/api/threads/${t.id}/messages`, {
      text: "match this frame",
      files: [{ name: "ref shot.png", data: png.toString("base64") }, { name: "notes.txt", data: Buffer.from("warmer").toString("base64") }],
    });
  } finally {
    s.app.onThreadMessage = null;
  }
  assert.equal(got.length, 1);
  const [m] = got;
  assert.match(m.text, /^match this frame/);
  // Each file is part of the project before the agent reads the message: a person supplied it.
  assert.match(m.text, /ref_shot\.png — added to the project as assets\/images\/ref_shot\.png/, "the agent gets the project path of each file");
  assert.match(m.text, /notes\.txt — added to the project as assets\/files\/notes\.txt/);
  const manifest = JSON.parse(execFileSync("git", ["show", "HEAD:assets.json"], { cwd: t.worktree, encoding: "utf8" }));
  assert.ok(manifest.assets["assets/images/ref_shot.png"] && manifest.assets["assets/files/notes.txt"], "the manifest is committed");
  assert.equal(readFileSync(join(t.worktree, "assets/files/notes.txt"), "utf8"), "warmer", "the file is in place in the worktree");
  const changes = await call("GET", `/api/projects/${p.id}/changes?thread=${t.id}`);
  assert.equal(changes.filter((c: any) => c.kind === "import").length, 2, "each import has a change record");
  assert.equal(m.images.length, 1, "only the picture goes as an image");
  assert.equal(m.images[0].mime, "image/png");
  assert.ok(existsSync(m.images[0].path));
  assert.deepEqual(m.display.chips.map((c: any) => c.label), ["ref_shot.png", "notes.txt"]);
  const items = await call("GET", `/api/threads/${t.id}/space`);
  const cards = items.filter((i: any) => i.kind === "media");
  assert.deepEqual(cards.map((i: any) => i.title).sort(), ["notes.txt", "ref_shot.png"]);
  assert.ok(cards.every((i: any) => i.sent), "the message carried them, so they are sent");
  const assets = await call("GET", `/api/projects/${p.id}/assets`);
  for (const c of cards) assert.ok(assets.some((a: any) => a.hash === c.ref), "each file is an asset of the project");
  assert.deepEqual(cards.map((i: any) => i.meta.path).sort(), ["assets/files/notes.txt", "assets/images/ref_shot.png"]);

  // A file that a person drops into the space is part of the project too; the same file again is not a second asset.
  const drop = async (name: string, body: string) => (await fetch(`${base}/api/threads/${t.id}/space/file?name=${encodeURIComponent(name)}`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body })).json();
  const d1 = await drop("someFont.ttf", "not really a font");
  assert.equal(d1.meta.path, "assets/fonts/someFont.ttf");
  const d2 = await drop("copy.ttf", "not really a font");
  assert.equal(d2.meta.path, "assets/fonts/someFont.ttf", "the same file keeps its one path");
  const d3 = await drop("someFont.ttf", "another font");
  assert.equal(d3.meta.path, "assets/fonts/someFont-2.ttf", "a new file never replaces an asset");
  // A file is served under its own name, not the hash that the store keeps it under.
  const get = (path: string) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${owner}` } });
  assert.match((await get(`/api/space/${d1.id}/file?download=1`)).headers.get("content-disposition") ?? "", /^attachment; filename="someFont\.ttf"/);
  assert.match((await get(`/api/space/${d1.id}/file`)).headers.get("content-disposition") ?? "", /^inline; filename="someFont\.ttf"/);
  const asset = await get(`/api/assets/${encodeURIComponent(d1.ref)}?download=1`);
  assert.match(asset.headers.get("content-disposition") ?? "", /^attachment; filename="someFont\.ttf"/);
  const accents = await drop("café notes.txt", "a note");
  assert.match((await get(`/api/space/${accents.id}/file?download=1`)).headers.get("content-disposition") ?? "", /filename="caf_ notes\.txt"; filename\*=UTF-8''caf%C3%A9%20notes\.txt$/);
  // A file that the agent shows is its own output; it does not go into the manifest.
  writeFileSync(join(t.worktree, "out.png"), "an output");
  await agentCli(t, ["show", "out.png"]);
  assert.ok(!Object.keys(JSON.parse(readFileSync(join(t.worktree, "assets.json"), "utf8")).assets).some((k) => k.endsWith("out.png")));
});

test("the @ references of a chat message tell the agent the frames, the work area, the loop and the assets", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "chat refs" });
  const r = (await call("GET", `/api/projects/${p.id}/renders`)).find((x: any) => x.status === "done");
  const [asset] = await call("GET", `/api/projects/${p.id}/assets`);
  const got: string[] = [];
  s.app.onThreadMessage = (_t, text) => { got.push(text); };
  try {
    await call("POST", `/api/threads/${t.id}/messages`, {
      text: "the bounce in @workarea is late; see @playhead and @logo",
      refs: [
        { token: "@workarea", kind: "range", renderId: r.id, frameIn: 2, frameOut: 5, loop: true },
        { token: "@playhead", kind: "frame", renderId: r.id, frame: 3 },
        { token: "@logo", kind: "asset", hash: asset.hash, name: asset.name },
        // A reference that the text does not use does not go to the agent.
        { token: "@end", kind: "frame", renderId: r.id, frame: 9 },
      ],
    });
    await assert.rejects(call("POST", `/api/threads/${t.id}/messages`, { text: "@x", refs: [{ token: "@x", kind: "render", renderId: "nope" }] }), (e: any) => e.status === 404);
    await assert.rejects(call("POST", `/api/threads/${t.id}/messages`, { text: "@x", refs: [{ token: "@x", kind: "frame" }] }), (e: any) => e.status === 400);
  } finally {
    s.app.onThreadMessage = null;
  }
  assert.equal(got.length, 1);
  assert.match(got[0], /^the bounce in @workarea is late/);
  assert.match(got[0], new RegExp(`- @workarea: frames 2 to 5 of .*render ${r.id.slice(0, 8)}.*, 4 frames .*The loop is on`));
  assert.match(got[0], new RegExp(`- @playhead: frame 3 \\(\\d\\d:\\d\\d:\\d\\d:03\\) of .*\`cograph frame ${r.id.slice(0, 8)} 3\``));
  assert.match(got[0], new RegExp(`- @logo: the asset ${asset.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.doesNotMatch(got[0], /@end:/);
});

test("cograph files lists the notes of the agents, the assets with the family of each font, and the source", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "find the font" });
  const { systemFonts } = await import("../src/node/fonts.ts");
  const face = [...systemFonts().values()][0]?.[0];
  if (face) {
    // A person drops a font with a file name that is not its family.
    const res = await fetch(`${base}/api/threads/${t.id}/space/file?name=someFont.ttf`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: readFileSync(face.path) });
    assert.equal((await res.json()).meta.path, "assets/fonts/someFont.ttf");
  }
  mkdirSync(join(t.worktree, "docs"), { recursive: true });
  writeFileSync(join(t.worktree, "docs/style-guide.md"), "# Style guide\n\nThe brand colour is purple.\n");
  await agentCli(t, ["change", "-m", "Write down the brand colour"]);
  const out = await agentCli(t, ["files"]);
  assert.match(out, /docs\/style-guide\.md  — Style guide/);
  assert.match(out, /brief\.md/);
  if (face) assert.match(out, /assets\/fonts\/someFont\.ttf  — font "[^"]+"/, "the agent sees the family inside the font file");
  assert.match(out, /\d+ shots?: /);
});

test("a new thread starts with no title, and a drawover describes its shapes and crops them at full size", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, {});
  assert.equal(t.title, "new thread");
  await agentCli(t, ["render", "shot:title", "--draft"]);
  const r = (await call("GET", `/api/projects/${p.id}/renders?thread=${t.id}&drafts=1`))[0];
  const d = await call("POST", `/api/projects/${p.id}/drawovers`, {
    renderId: r.id, threadId: t.id, frameIn: 40, frameOut: 40,
    shapes: [
      { type: "box", x: 0.25, y: 0.25, w: 0.5, h: 0.5, color: "#f00", width: 0.004 },
      { type: "text", x: 0.1, y: 0.1, text: "bigger", color: "#fff", size: 0.04 },
      { type: "highlight", points: [[0.1, 0.9], [0.4, 0.9]], color: "#fde047", width: 0.03 },
    ],
  });
  assert.equal(d.status, "draft", "a drawover waits in the composer");
  const j = await call("GET", `/api/drawovers/${d.id.slice(0, 8)}`);
  assert.equal(j.on.kind, "render");
  assert.equal(j.on.frameIn, 40);
  assert.equal(j.shapes.length, 3);
  assert.deepEqual(j.shapes[0].bbox.px, { x: j.on.width / 4, y: j.on.height / 4, w: j.on.width / 2, h: j.on.height / 2 });
  assert.equal(j.shapes[1].text, "bigger");
  assert.equal(j.shapes[2].type, "highlight");
  // The crop of shape 1 is the box at full size, with a margin.
  const out = await agentCli(t, ["crop", d.id.slice(0, 8), "--shape", "1"]);
  const { loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(readFileSync(out.trim()));
  assert.ok(img.width > j.on.width / 2 && img.width < j.on.width / 2 * 1.4, `crop width ${img.width}`);
  // A drawover on the contact sheet names the frames under each shape.
  const c = await call("POST", `/api/projects/${p.id}/drawovers`, { renderId: r.id, threadId: t.id, surface: "contact", shapes: [{ type: "box", x: 0.01, y: 0.01, w: 0.2, h: 0.2, color: "#f00", width: 0.004 }] });
  const cj = await call("GET", `/api/drawovers/${c.id}`);
  assert.equal(cj.on.kind, "contact-sheet");
  assert.deepEqual(cj.shapes[0].frames, [0]);
});

test("a settled thread keeps its history and comes back with its worktree", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "revive" });
  editJson(join(t.worktree, "shots/logo/layers/word.json"), (j) => { j.props.fill = "#00ff00"; });
  await agentCli(t, ["change", "-m", "Green word"]);
  await call("POST", `/api/threads/${t.id}/settle`, {});
  for (let i = 0; i < 40 && (await call("GET", `/api/threads/${t.id}`)).state !== "merged"; i++) await new Promise((x) => setTimeout(x, 100));
  await call("POST", `/api/threads/${t.id}/archive`);
  assert.equal(existsSync(t.worktree), false);
  const before = await call("GET", `/api/threads/${t.id}/items`);
  assert.ok(before.length >= 2, "the history stays");
  const back = await s.app.reviveThread(t.id, { kind: "person", name: "dylan" });
  assert.equal(back.state, "active");
  assert.ok(existsSync(join(t.worktree, "shots/logo/layers/word.json")), "the worktree is back on the branch");
  const after = await call("GET", `/api/threads/${t.id}/items`);
  assert.equal(after.length, before.length + 1);
});

test("a thread counts the commits on main that its branch does not have, and a sync clears the count", async () => {
  const [p] = await call("GET", "/api/projects");
  const a = await call("POST", `/api/projects/${p.id}/threads`, { title: "ahead" });
  const b = await call("POST", `/api/projects/${p.id}/threads`, { title: "behind" });
  assert.equal(b.behind, 0);
  mkdirSync(join(a.worktree, "docs"), { recursive: true });
  writeFileSync(join(a.worktree, "docs/behind.md"), "A note from thread A.\n");
  await agentCli(a, ["change", "-m", "Add a note"]);
  await call("POST", `/api/threads/${a.id}/settle`, {});
  for (let i = 0; i < 40 && (await call("GET", `/api/threads/${b.id}`)).behind === 0; i++) await new Promise((x) => setTimeout(x, 100));
  // One settled thread is one change, however many commits it brought. A new count does not change the time of the thread.
  const behind = await call("GET", `/api/threads/${b.id}`);
  assert.equal(behind.behind, 1);
  assert.equal(behind.updated, b.updated);
  const r = await call("POST", `/api/threads/${b.id}/sync`, {});
  assert.equal(r.ok, true);
  assert.equal((await call("GET", `/api/threads/${b.id}`)).behind, 0);
});

test("cograph ask marks a question; only the agent of the thread can ask", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "ask a question" });
  assert.equal(t.status, "idle");
  assert.match(await agentCli(t, ["ask", "Which logo do you want: the blue one or the red one?"]), /asked/);
  assert.equal((await call("GET", `/api/threads/${t.id}`)).status, "question");
  const items = await call("GET", `/api/threads/${t.id}/items`);
  assert.ok(items.some((i: any) => i.kind === "event" && i.data.event === "question" && /blue one/.test(i.data.text)));
  await assert.rejects(call("POST", `/api/threads/${t.id}/ask`, { question: "a person may not ask" }), (e: any) => e.status === 403);
  const other = await call("POST", `/api/projects/${p.id}/threads`, { title: "another thread" });
  await assert.rejects(agentCli(other, ["ask"]), /usage/);
  await assert.rejects(call("POST", `/api/threads/${t.id}/ask`, { question: "not my thread" }, s.app.thread(other.id).token), (e: any) => e.status === 403);
});

test("cograph wait waits for a time or a render, and a message to the thread stops it", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "wait for it" });
  assert.match(await agentCli(t, ["wait", "1s"]), /waited 1 s/);
  await assert.rejects(agentCli(t, ["wait", "soon"]), /is not a time/);
  assert.equal((await call("GET", `/api/threads/${t.id}/wait?ms=50`)).reason, "time");
  // A render that ended ends the wait at once.
  const done = (await call("GET", `/api/projects/${p.id}/renders`)).find((r: any) => r.status === "done");
  const w = await call("GET", `/api/threads/${t.id}/wait?ms=20000&render=${done.id}`);
  assert.equal(w.reason, "done");
  assert.equal(w.render.id, done.id);
  // A message that waits for the agent stops a long wait. The test writes one each second until the command sees it.
  const out = agentCli(t, ["wait", "5m"]);
  let finished = false;
  out.finally(() => { finished = true; }).catch(() => {});
  const started = Date.now();
  while (!finished && Date.now() - started < 30_000) {
    s.app.addItem(t.id, "user", "dylan", { text: "the lantern is on the wrong side", chips: [], authorKind: "person", queued: true, images: [] });
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.match(await out, /A message came in, so the wait stopped after/);
});

test("each event of the hub matches the schema that the browser reads it with", () => {
  assert.deepEqual(eventProblems, []);
});

test("a large image card has a small copy for the canvas, and a small image comes back as it is", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "thumbs", kind: "general" });
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const add = async (name: string, w: number, h: number) => {
    const res = await fetch(`${base}/api/threads/${t.id}/space/file?name=${name}`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: createCanvas(w, h).toBuffer("image/png") });
    return (await res.json()).id as string;
  };
  const thumb = (id: string) => fetch(`${base}/api/space/${id}/thumb`, { headers: { authorization: `Bearer ${owner}` } });
  const big = await add("big.png", 2400, 1200);
  for (let i = 0; i < 2; i++) {
    // The second request reads the copy that the first one made.
    const res = await thumb(big);
    assert.equal(res.headers.get("content-type"), "image/webp");
    const img = await loadImage(Buffer.from(await res.arrayBuffer()));
    assert.deepEqual([img.width, img.height], [800, 400]);
  }
  const res = await thumb(await add("small.png", 300, 200));
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal((await loadImage(Buffer.from(await res.arrayBuffer()))).width, 300);
  // A file that the server cannot read comes back as it is: the browser may still show it.
  const bad = await fetch(`${base}/api/threads/${t.id}/space/file?name=bad.png`, { method: "POST", headers: { authorization: `Bearer ${owner}` }, body: "not an image" });
  const badRes = await thumb((await bad.json()).id);
  assert.equal(badRes.status, 200);
  assert.equal(await badRes.text(), "not an image");
});
