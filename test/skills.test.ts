/**
 * The skill library: the catalog build, the finder, and the `cograph skills`
 * commands against a small test library. Agents are off, so the finder
 * matches words; the answer of the model is tested on its own.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { serve } from "../src/server/main.ts";
import { buildCatalog, frontmatter, skillFiles, writeCatalog } from "../src/node/catalog.ts";
import { finderPrompt, inLibrary, matchWords, readFinderAnswer } from "../src/server/skills.ts";
import { canRunOn } from "../src/server/tools.ts";
import type { ToolRow } from "../src/api/inventory.ts";
import { contractProblem } from "./contract.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "library");
const home = mkdtempSync(join(tmpdir(), "cograph-skills-"));
const port = 44000 + Math.floor(Math.random() * 2000);
const s = await serve({ home, port, agents: false, quiet: true, demo: true, localWorker: false, autoReview: false, library: FIXTURE });
const base = `http://127.0.0.1:${port}`;

after(() => {
  s.server.close();
  s.app.db.close();
});

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${s.login}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status });
  assert.equal(contractProblem(method, path, data), null);
  return data;
}

function agentCli(t: any, args: string[]): Promise<string> {
  const token = s.app.thread(t.id).token;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), join(process.cwd(), "src/cli/index.ts"), ...args], {
      cwd: t.worktree, encoding: "utf8",
      env: { ...process.env, COGRAPH_URL: base, COGRAPH_TOKEN: token, COGRAPH_THREAD_ID: t.id, COGRAPH_PROJECT_ID: t.project_id },
    }, (err, stdout, stderr) => (err ? reject(new Error(`cograph ${args.join(" ")} failed: ${stderr}${stdout}`)) : resolve(stdout)));
  });
}

test("the frontmatter of a SKILL.md gives its name and its description, with or without quotes", () => {
  assert.deepEqual(frontmatter('---\nname: a-skill\ndescription: "Do one thing: well."\n---\n# A'), { name: "a-skill", description: "Do one thing: well." });
  assert.deepEqual(frontmatter("# no frontmatter"), {});
});

test("the catalog has the name, the description, the apps and the routes of each skill", () => {
  const c = buildCatalog(FIXTURE);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.skills.map((x) => x.name), ["aftereffects-jsx", "blender-headless", "premiere-interchange"]);
  const p = c.skills.find((x) => x.name === "premiere-interchange")!;
  assert.deepEqual(p.apps, ["com.adobe.PremierePro"]);
  assert.deepEqual(p.routes, ["file"]);
  assert.equal(p.runsOn, "server");
  assert.match(p.description, /FCP7 XML/);
});

test("the catalog build writes catalog.json, and names each skill folder that is not correct", () => {
  const dir = mkdtempSync(join(tmpdir(), "cograph-library-"));
  cpSync(FIXTURE, dir, { recursive: true });
  mkdirSync(join(dir, "no-meta"));
  writeFileSync(join(dir, "no-meta", "SKILL.md"), "---\nname: no-meta\ndescription: x\n---\n");
  mkdirSync(join(dir, "wrong-name"));
  writeFileSync(join(dir, "wrong-name", "SKILL.md"), "---\nname: other\ndescription: x\n---\n");
  writeFileSync(join(dir, "wrong-name", "skill.json"), "{}");
  mkdirSync(join(dir, "bad-route"));
  writeFileSync(join(dir, "bad-route", "SKILL.md"), "---\nname: bad-route\ndescription: x\n---\n");
  writeFileSync(join(dir, "bad-route", "skill.json"), JSON.stringify({ apps: [], routes: ["magic"], runsOn: "server", os: [], source: { kind: "cograph" } }));
  const c = writeCatalog(dir);
  assert.equal(c.problems.length, 3);
  assert.match(c.problems.join("\n"), /no-meta: the folder has no skill.json/);
  assert.match(c.problems.join("\n"), /wrong-name: the name in the frontmatter/);
  assert.match(c.problems.join("\n"), /bad-route: skill.json is not correct: at routes.0/);
  const written = JSON.parse(readFileSync(join(dir, "catalog.json"), "utf8"));
  assert.deepEqual(written.skills.map((x: any) => x.name), ["aftereffects-jsx", "blender-headless", "premiere-interchange"]);
});

test("the files of a skill leave out the packages and the caches that the test runner makes", () => {
  const dir = mkdtempSync(join(tmpdir(), "cograph-skill-"));
  cpSync(join(FIXTURE, "premiere-interchange"), dir, { recursive: true });
  for (const d of [".venv/bin", "node_modules/ag-psd", "scripts/__pycache__"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, ".venv/bin/python"), "");
  writeFileSync(join(dir, "node_modules/ag-psd/index.js"), "");
  writeFileSync(join(dir, "scripts/__pycache__/markers.cpython-312.pyc"), "");
  assert.deepEqual(skillFiles(dir), ["SKILL.md", "scripts/markers.py", "skill.json", "tests/sequence.xml"]);
});

test("a word match finds the skill that a request names, and finds nothing for an unrelated request", () => {
  const { skills } = buildCatalog(FIXTURE);
  assert.equal(matchWords(skills, "add markers to the Premiere XML that the editor sent")[0].name, "premiere-interchange");
  assert.equal(matchWords(skills, "render the blender scene")[0].name, "blender-headless");
  assert.deepEqual(matchWords(skills, "a cup of tea"), []);
});

test("the answer of the finder keeps only the skills of the catalog, once each, at most five", () => {
  const { skills } = buildCatalog(FIXTURE);
  const r = readFinderAnswer(skills, { skills: [
    { name: "premiere-interchange", why: "it reads the XML\nmore" }, { name: "not-a-skill", why: "x" }, { name: "premiere-interchange", why: "again" },
  ] });
  assert.deepEqual(r, [{ name: "premiere-interchange", why: "it reads the XML", scope: "library", routes: ["file"], runsOn: "server", canRun: null }]);
  assert.equal(readFinderAnswer(skills, { wrong: true }), null);
});

test("the finder may read only the files of the library", () => {
  assert.equal(inLibrary(FIXTURE, {}), true);
  assert.equal(inLibrary(FIXTURE, { pattern: "**/SKILL.md" }), true);
  assert.equal(inLibrary(FIXTURE, { file_path: join(FIXTURE, "premiere-interchange", "SKILL.md") }), true);
  assert.equal(inLibrary(FIXTURE, { path: "premiere-interchange" }), true);
  assert.equal(inLibrary(FIXTURE, { file_path: "/etc/passwd" }), false);
  assert.equal(inLibrary(FIXTURE, { path: "../../package.json" }), false);
  assert.equal(inLibrary(FIXTURE, { file_path: FIXTURE + "-other/x" }), false);
  assert.equal(inLibrary(FIXTURE, { file_path: 3 }), false);
});

test("the skill routes list, filter by app, read one skill, and find skills", async () => {
  assert.equal((await call("GET", "/api/skills")).skills.length, 3);
  assert.deepEqual((await call("GET", "/api/skills?app=aftereffects")).skills.map((x: any) => x.name), ["aftereffects-jsx"]);
  const doc = await call("GET", "/api/skills/premiere-interchange");
  assert.deepEqual(doc.files, ["SKILL.md", "scripts/markers.py", "skill.json", "tests/sequence.xml"]);
  assert.match(doc.text, /^---\nname: premiere-interchange/);
  await assert.rejects(call("GET", "/api/skills/nope"), (e: any) => e.status === 404);
  await assert.rejects(call("GET", "/api/skills/..%2F..%2Fpackage.json"), (e: any) => e.status === 404);
  await assert.rejects(call("POST", "/api/skills/find", { request: " " }), (e: any) => e.status === 400);
  const found = await call("POST", "/api/skills/find", { request: "make the comp", app: "com.adobe.AfterEffects" });
  assert.deepEqual(found.skills.map((x: any) => x.name), ["aftereffects-jsx"]);
});

test("an agent in a thread runs cograph skills find, read and list", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "conform the edit", kind: "edit" });
  // The server probes its own machine at the start. With its inventory the fleet is known, and the file route needs no app.
  for (let i = 0; i < 100 && (await call("GET", "/api/tools")).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  const found = await agentCli(t, ["skills", "find", "fix the markers in the Premiere XML"]);
  assert.match(found, /^premiere-interchange\n/);
  assert.match(found, /route file, runs on the server; the fleet can run it now/);
  assert.doesNotMatch(found, /blender|aftereffects/);
  const read = await agentCli(t, ["skills", "read", "premiere-interchange"]);
  assert.match(read, /Run `scripts\/markers.py` on the XML/);
  assert.match(read, new RegExp(`The files of premiere-interchange \\(the library\\), in ${FIXTURE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/premiere-interchange:\n  SKILL.md\n  scripts/markers.py`));
  const list = await agentCli(t, ["skills", "list", "--app", "org.blender.Blender"]);
  assert.match(list, /^blender-headless {2}\[headless; worker\] {2}org\.blender\.Blender\n/);
  const none = await agentCli(t, ["skills", "find", "a cup of tea"]);
  assert.match(none, /no skill in the project or the library fits this request/);
});

test("a project gets the loop skills and not the library", async () => {
  const [p] = await call("GET", "/api/projects");
  const t = await call("POST", `/api/projects/${p.id}/threads`, { title: "look", kind: "general" });
  const skills = (await import("node:fs")).readdirSync(join(t.worktree, ".claude", "skills")).sort();
  assert.deepEqual(skills, ["boards", "cograph", "cograph-format", "frame-check", "nle-interchange", "sound-design"]);
});

test("the inventory of the fleet says whether it can run a skill, and the finder reads it", () => {
  const { skills } = buildCatalog(FIXTURE);
  const ae = skills.find((x) => x.name === "aftereffects-jsx")!;
  const blender = skills.find((x) => x.name === "blender-headless")!;
  const premiere = skills.find((x) => x.name === "premiere-interchange")!;
  const row = (app: string, routes: ToolRow["routes"], instances: ToolRow["instances"] = null): ToolRow =>
    ({ app, name: app, machine: "mac1", platform: "darwin", version: "1", edition: null, routes, plugins: [], instances, last_seen: "" });
  assert.equal(canRunOn(ae, null), null, "no inventory: nobody knows");
  assert.equal(canRunOn(premiere, []), true, "the file route needs no app");
  assert.equal(canRunOn(ae, [row("com.adobe.AfterEffects", ["instance"], { max: 1, free: 0 })]), false, "no free instance");
  assert.equal(canRunOn(ae, [row("com.adobe.AfterEffects", ["instance"], { max: 2, free: 1 })]), true);
  assert.equal(canRunOn(ae, [row("com.adobe.AfterEffects", ["headless"])]), true, "aerender is the second route of the skill");
  // The skill names Blender by its flatpak ID; the table gives the macOS bundle ID.
  assert.equal(canRunOn(blender, [row("org.blenderfoundation.blender", ["headless"])]), true);
  assert.equal(canRunOn(blender, [row("org.blenderfoundation.blender", ["instance"])]), false);
  assert.equal(matchWords(skills, "render the blender scene", [])[0].canRun, false);
  const prompt = finderPrompt(skills, "build the comp", [row("com.adobe.AfterEffects", ["headless", "instance"], { max: 2, free: 1 })]);
  assert.match(prompt, /<fleet>\ncom\.adobe\.AfterEffects 1 on mac1 \(darwin\): routes headless,instance, 1 of 2 instances free\n<\/fleet>/);
  assert.match(finderPrompt(skills, "x"), /no machine of the fleet has sent an inventory/i);
});
