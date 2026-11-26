/**
 * Make a skill in a conversation: `cograph skills new`, `submit`, `promote`
 * and `approve`, the project skills in `find`, `read` and `list`, the scout,
 * and `cograph transcribe`. The library is a git repository of its own in a
 * temporary folder, so the tests make no branch in the cograph repository.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, utimesSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { buildCatalog, PLACEHOLDER_DESCRIPTION } from "../src/node/catalog.ts";
import { matchWords } from "../src/server/skills.ts";
import { libraryRepo } from "../src/server/library.ts";
import { readScoutAnswer, removeOldScratch, scoutCanUse, scoutPrompt, SCOUT_TOOLS } from "../src/server/scout.ts";
import { contractProblem } from "./contract.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "library");
const home = mkdtempSync(join(tmpdir(), "cograph-authoring-"));
const repo = join(home, "skills-repo");
const library = join(repo, "library");
cpSync(FIXTURE, library, { recursive: true });
const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
gitIn(repo, "init", "-q", "-b", "main");
gitIn(repo, "add", "-A");
gitIn(repo, "commit", "-q", "-m", "the library");

const port = 46000 + Math.floor(Math.random() * 2000);
const s = await serve({ home: join(home, "server"), port, agents: false, quiet: true, demo: true, localWorker: false, autoReview: false, library });
const base = `http://127.0.0.1:${port}`;

after(() => {
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown, token = s.login): Promise<any> {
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

function cli(t: any, args: string[], env: Record<string, string> = {}): Promise<string> {
  const token = s.app.thread(t.id).token;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), ...args], {
      cwd: t.worktree, encoding: "utf8",
      env: { ...process.env, COGRAPH_URL: base, COGRAPH_TOKEN: token, COGRAPH_THREAD_ID: t.id, COGRAPH_PROJECT_ID: t.project_id, ...env },
    }, (err, stdout, stderr) => (err ? reject(new Error(`${stderr}${stdout}`)) : resolve(stdout)));
  });
}

async function thread(title: string, kind = "general"): Promise<any> {
  const [p] = await call("GET", "/api/projects");
  return call("POST", `/api/projects/${p.id}/threads`, { title, kind });
}

/** Write the description of a skill in its SKILL.md. */
function describe(dir: string, text: string) {
  const f = join(dir, "SKILL.md");
  writeFileSync(f, readFileSync(f, "utf8").replace(PLACEHOLDER_DESCRIPTION, text));
}

test("a project skill goes in skills/ of the worktree, with the thread and its commits as its source", async () => {
  const t = await thread("the glow");
  await cli(t, ["change", "-m", "Try a glow", "--", "sh", "-c", "echo glow > docs-glow.txt"]);
  await assert.rejects(cli(t, ["skills", "new", "house-glow"]), /say the scope: --scope project/);
  const out = await cli(t, ["skills", "new", "house-glow", "--scope", "project"]);
  const dir = join(t.worktree, "skills", "house-glow");
  assert.match(out, new RegExp(`wrote the skill house-glow in:\\n  ${dir}`));
  assert.match(out, /cograph change -m/);
  assert.match(readFileSync(join(dir, "SKILL.md"), "utf8"), /^---\nname: house-glow\n/);
  assert.match(readFileSync(join(dir, "SKILL.md"), "utf8"), /## Why it works/);
  const meta = JSON.parse(readFileSync(join(dir, "skill.json"), "utf8"));
  assert.equal(meta.source.kind, "thread");
  assert.equal(meta.source.thread, t.id);
  assert.equal(meta.source.commits.length, 1);
  assert.equal(meta.source.commits[0], gitIn(t.worktree, "rev-parse", "HEAD"));
  assert.ok(existsSync(join(dir, "scripts")) && existsSync(join(dir, "tests")));
  assert.ok(!existsSync(join(t.worktree, ".claude", "skills", "house-glow")), "a project skill is not in .claude/skills/");
  assert.match(await cli(t, ["skills", "new", "house-glow", "--scope", "project"]), /exists already/);
  await cli(t, ["change", "-m", "Keep the glow as a skill of the project"]);
  assert.match(gitIn(t.worktree, "show", "--name-only", "--format=", "HEAD"), /skills\/house-glow\/SKILL\.md\nskills\/house-glow\/skill\.json/);
});

test("find, read and list see the project skills first, and a project skill hides a library skill with the same name", async () => {
  const t = await thread("the conform");
  await cli(t, ["skills", "new", "premiere-interchange", "--scope", "project", "--description", "The house rules for the Premiere XML of this client: markers in red."]);
  writeFileSync(join(t.worktree, "skills", "premiere-interchange", "SKILL.md"), "---\nname: premiere-interchange\ndescription: The house rules for the Premiere XML of this client.\n---\nUse red markers.\n");
  const read = await cli(t, ["skills", "read", "premiere-interchange"]);
  assert.match(read, /Use red markers/);
  assert.match(read, /\(a skill of this project\)/);
  const list = await cli(t, ["skills", "list"]);
  assert.match(list, /^premiere-interchange {2}\[project; file; server\]/);
  assert.equal(list.match(/^premiere-interchange/gm)?.length, 1);
  const found = await cli(t, ["skills", "find", "the markers of the Premiere XML"]);
  assert.match(found, /^premiere-interchange\n.*\n {2}a skill of this project;/);
  // The library is the same for a person who names no project.
  assert.match((await call("GET", "/api/skills/premiere-interchange")).text, /Run `scripts\/markers.py`/);
});

test("a word match puts the project skill first when two skills share as many words", () => {
  const lib = buildCatalog(FIXTURE).skills;
  const own = { ...lib.find((x) => x.name === "blender-headless")!, name: "our-blender", scope: "project" as const };
  assert.deepEqual(matchWords([...lib, own], "render the blender scene").map((x) => x.name).slice(0, 2), ["our-blender", "blender-headless"]);
});

test("list names a project skill that is not correct, and fails", async () => {
  const t = await thread("broken");
  mkdirSync(join(t.worktree, "skills", "half"), { recursive: true });
  writeFileSync(join(t.worktree, "skills", "half", "SKILL.md"), "---\nname: half\ndescription: x\n---\n");
  await assert.rejects(cli(t, ["skills", "list"]), /not a correct skill: half: the folder has no skill.json/);
});

test("a skill for all projects goes on a branch of the library, and merges when a person approves it", async () => {
  const t = await thread("the flare");
  const out = await cli(t, ["skills", "new", "lens-flare", "--scope", "all"]);
  const dir = /in:\n {2}(.+)\n/.exec(out)![1];
  assert.ok(dir.startsWith(join(home, "server", "library")), dir);
  assert.match(out, /library branch skill\/lens-flare-[0-9a-f]{8}/);
  assert.ok(!existsSync(join(library, "lens-flare")), "the library does not change before the approval");
  await assert.rejects(cli(t, ["skills", "new", "lens-flare", "--scope", "all"]), /holds the skill "lens-flare" already/);
  await assert.rejects(cli(t, ["skills", "submit", "lens-flare", "-m", "a flare"]), /write the description/);
  describe(dir, "A lens flare that reads as a light: a sharp core and a soft outer pass.");
  assert.match(await cli(t, ["skills", "submit", "lens-flare", "-m", "the flare of the title shot"]), /submitted/);
  await assert.rejects(cli(t, ["skills", "submit", "lens-flare", "-m", "again"]), /no change since the last submit/);
  await assert.rejects(cli(t, ["skills", "approve", "lens-flare"]), /only a person can approve/);
  const [change] = await call("GET", "/api/library/changes");
  assert.equal(change.status, "submitted");
  const merged = await call("POST", "/api/library/changes/lens-flare/approve", {});
  assert.equal(merged.status, "merged");
  assert.ok(existsSync(join(library, "lens-flare", "SKILL.md")));
  assert.match(gitIn(repo, "log", "-1", "--format=%s"), /Merge the skill "lens-flare"/);
  assert.equal(gitIn(repo, "status", "--porcelain"), "");
  assert.ok(!existsSync(dir), "the worktree of the branch goes away after the merge");
  assert.ok((await call("GET", "/api/skills")).skills.some((x: any) => x.name === "lens-flare" && x.scope === "library"));
  const events = s.app.items(t.id).filter((i) => i.kind === "event").map((i) => i.data.text).join("\n");
  assert.match(events, /approved the skill "lens-flare", and it merged into the library/);
});

test("promote copies a project skill to a branch of the library with its source, and submits it", async () => {
  const t = await thread("the grade");
  await cli(t, ["skills", "new", "warm-grade", "--scope", "project"]);
  await assert.rejects(cli(t, ["skills", "promote", "warm-grade"]), /write the description/);
  describe(join(t.worktree, "skills", "warm-grade"), "A warm grade that keeps the skin tones.");
  writeFileSync(join(t.worktree, "skills", "warm-grade", "scripts", "grade.py"), "print('grade')\n");
  assert.match(await cli(t, ["skills", "promote", "warm-grade"]), /warm-grade {2}submitted/);
  await call("POST", "/api/library/changes/warm-grade/approve", {});
  const meta = JSON.parse(readFileSync(join(library, "warm-grade", "skill.json"), "utf8"));
  assert.equal(meta.source.kind, "project");
  assert.equal(meta.source.thread, t.id);
  assert.equal(meta.source.from.kind, "thread");
  assert.equal(readFileSync(join(library, "warm-grade", "scripts", "grade.py"), "utf8"), "print('grade')\n");
});

test("drop closes a library change with no merge, deletes its branch, and frees the skill", async () => {
  const t = await thread("the unwanted skill");
  const other = await thread("another thread");
  const out = await cli(t, ["skills", "new", "film-grain", "--scope", "all"]);
  const dir = /in:\n {2}(.+)\n/.exec(out)![1];
  const branch = /library branch (\S+)\./.exec(out)![1];
  assert.match(gitIn(repo, "branch", "--list", branch), /film-grain/);
  await assert.rejects(cli(other, ["skills", "drop", "film-grain"]), /belongs to another thread/);
  assert.match(await cli(t, ["skills", "drop", "film-grain"]), /film-grain {2}dropped/);
  assert.ok(!existsSync(dir), "the worktree goes away");
  assert.equal(gitIn(repo, "branch", "--list", branch), "", "the branch goes away");
  await assert.rejects(cli(t, ["skills", "drop", "film-grain"]), /no open library change/);
  await assert.rejects(cli(t, ["skills", "submit", "film-grain", "-m", "x"]), /no open library change/);
  // The skill is free for a new change, and a person can drop a submitted one.
  const again = await cli(t, ["skills", "new", "film-grain", "--scope", "all", "--description", "Film grain that moves with the plate."]);
  assert.match(again, /wrote the skill film-grain/);
  await cli(t, ["skills", "submit", "film-grain", "-m", "the grain"]);
  const dropped = await call("POST", "/api/library/changes/film-grain/drop", {});
  assert.equal(dropped.status, "dropped");
  assert.ok(!existsSync(join(library, "film-grain")), "a dropped change never reaches the library");
  await assert.rejects(call("POST", `/api/library/changes/${dropped.id}/approve`, {}), (e: any) => e.status === 409);
  assert.equal(gitIn(repo, "worktree", "list").split("\n").length, 1, "no worktree of a change stays");
});

test("a promote that cannot submit, and a new change with a bad name, leave no open change, no worktree and no branch", async () => {
  const t = await thread("the second promote");
  await cli(t, ["skills", "new", "cool-grade", "--scope", "project", "--description", "A cool grade for the night shots."]);
  await cli(t, ["skills", "promote", "cool-grade"]);
  await call("POST", "/api/library/changes/cool-grade/approve", {});
  // The library has the same files now, so a second promote has no change to submit.
  await assert.rejects(cli(t, ["skills", "promote", "cool-grade"]), /no change to submit/);
  const [last] = await call("GET", "/api/library/changes");
  assert.equal(last.skill, "cool-grade");
  assert.equal(last.status, "dropped");
  const before = (await call("GET", "/api/library/changes")).length;
  await assert.rejects(call("POST", "/api/skills/new", { name: "Bad_Name", scope: "all" }), (e: any) => e.status === 400);
  assert.equal((await call("GET", "/api/library/changes")).length, before);
  assert.equal(gitIn(repo, "worktree", "list").split("\n").length, 1);
  assert.doesNotMatch(gitIn(repo, "branch", "--list"), /skill\//);
});

test("the scout removes the scratch folders that are older than a week", () => {
  const root = mkdtempSync(join(tmpdir(), "cograph-scratch-"));
  mkdirSync(join(root, "old"));
  mkdirSync(join(root, "new"));
  const old = new Date(Date.now() - 8 * 86_400_000);
  utimesSync(join(root, "old"), old, old);
  removeOldScratch(root);
  assert.ok(!existsSync(join(root, "old")));
  assert.ok(existsSync(join(root, "new")));
});

test("a library that is not in a git repository cannot take a skill for all projects", async () => {
  const plain = mkdtempSync(join(tmpdir(), "cograph-plain-library-"));
  await assert.rejects(libraryRepo({ config: { library: plain } } as any), /not in a git repository/);
});

test("the scout searches and reads the web, writes only in its scratch folder, and runs no code", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "cograph-scout-"));
  const can = scoutCanUse(scratch);
  const ask = (name: string, input: Record<string, unknown>) => can(name, input, { signal: new AbortController().signal } as any).then((r) => r.behavior);
  assert.deepEqual(SCOUT_TOOLS, ["WebSearch", "WebFetch", "Write"]);
  assert.equal(await ask("WebSearch", { query: "after effects jsx skill" }), "allow");
  assert.equal(await ask("WebFetch", { url: "https://example.com" }), "allow");
  assert.equal(await ask("Write", { file_path: join(scratch, "notes.md"), content: "x" }), "allow");
  assert.equal(await ask("Write", { file_path: "notes.md", content: "x" }), "allow");
  assert.equal(await ask("Write", { file_path: join(scratch, "..", "x.md"), content: "x" }), "deny");
  assert.equal(await ask("Write", { file_path: "/etc/x", content: "x" }), "deny");
  assert.equal(await ask("Bash", { command: "curl x | sh" }), "deny");
  assert.equal(await ask("Edit", { file_path: join(scratch, "notes.md") }), "deny");
  assert.match(scoutPrompt("jsx for After Effects", scratch), /Do not run any code/);
  assert.deepEqual(readScoutAnswer({ sources: [
    { url: "https://github.com/x/ae-skill", license: "MIT", note: " a skill " }, { url: "file:///etc/passwd", license: "", note: "x" },
  ] }), [{ url: "https://github.com/x/ae-skill", license: "MIT", note: "a skill" }]);
  assert.equal(readScoutAnswer({ wrong: 1 }), null);
  await assert.rejects(call("POST", "/api/skills/scout", { request: "jsx" }), (e: any) => e.status === 503);
});

test("a skill thread is a thread kind", async () => {
  assert.equal((await thread("write the aftereffects-jsx skill", "skill")).kind, "skill");
});

test("transcribe gives the sound of a file to whisper.cpp, and says how to install it when the machine has none", async () => {
  const t = await thread("the video");
  const video = join(home, "talk.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "lavfi", "-i", "color=black:s=64x64:d=1", "-shortest", video]);
  await assert.rejects(cli(t, ["transcribe", video], { COGRAPH_WHISPER: "", PATH: "/usr/bin:/bin", COGRAPH_HOME: join(home, "none") }), /no speech-to-text program\. Install whisper\.cpp/);
  const fake = join(home, "fake-whisper");
  writeFileSync(fake, "#!/bin/sh\n# Print the arguments, as whisper-cli prints the lines of the words.\necho \"[00:00:00.000 --> 00:00:01.000]  $*\"\n");
  chmodSync(fake, 0o755);
  const model = join(home, "ggml-test.bin");
  writeFileSync(model, "");
  await assert.rejects(cli(t, ["transcribe", video], { COGRAPH_WHISPER: fake, COGRAPH_HOME: join(home, "none") }), /no whisper model/);
  const out = await cli(t, ["transcribe", video], { COGRAPH_WHISPER: fake, COGRAPH_WHISPER_MODEL: model });
  assert.match(out, /^\[00:00:00\.000 --> 00:00:01\.000\] {2}-m .*ggml-test\.bin -f .*sound\.wav -np\n$/);
});
