/**
 * The `cograph` command.
 *
 * People use it to start the server and to manage users. Agents use it inside
 * a thread worktree to check, commit, render and answer notes. An agent finds
 * its server in COGRAPH_URL and COGRAPH_TOKEN; a person on the server machine
 * finds it in ~/.cograph/client.json.
 */
import * as z from "zod/mini";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync, lstatSync, unlinkSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir, hostname, cpus } from "node:os";
import type { Image } from "@napi-rs/canvas";
import { loadProject, formatProject, isProjectDir } from "../node/load.js";
import { validateProject } from "../format/validate.js";
import { parseTarget, type RenderTarget, type Project } from "../format/types.js";
import type { renderPackage } from "../node/renderer.js";
import { exportLottie, exportOtio, exportEdl } from "../format/export.js";
import { canonicalJson } from "../format/canonical.js";
import { sceneShot, renderShotFrame } from "../format/render.js";
import { readManifest, writeManifest, hashFile } from "../server/store.js";
import { fontInfo } from "../format/fontname.js";
import { fileKind } from "../format/filekind.js";
import type { ExportResult } from "../format/export.js";
import { errorMessage } from "../node/errors.js";
import { api, clientConfig, die, download, joinFleet, tryApi } from "./api.js";
import { InventoryFeed, cmdProbe, cmdTools } from "./tools.js";
import { cmdSkills } from "./skills.js";
import { cmdWait, followRender, reportRender } from "./wait.js";
import { cmdExt } from "./ext.js";
import { cmdEnv } from "./env.js";
import { cmdAssets } from "./assets.js";
import { cmdTranscribe } from "./transcribe.js";
import { cmdMigrate } from "./migrate.js";
import { claim, updateInfo, updateWorker } from "./workerupdate.js";
import { Artifact, Change, Drawover, FleetInfo, Materialized, Note, Ok, Render, SpaceCard, SpaceItem, Thread, Uploaded, WorkerJob } from "../api/types.js";

const HELP = `cograph — motion-graphics work with many agents and many people

For people:
  cograph serve [--port N] [--host H] [--home DIR] [--no-agents] [--no-review] [--model M] [--demo]
                                   start the server (the first start makes an owner and prints a login link)
  cograph demo                     start the server with a demo project
  cograph fleet                    the address and the join token of the server on this machine
  cograph join --server URL --token T
                                   join a fleet from this terminal; the other commands then use it
  cograph worker --server URL --token T
                                   join a fleet as a render worker, and render its jobs on this machine.
                                   It sends the inventory of \`cograph probe\` at the start and each hour
  cograph probe [--fresh]          find the creative apps, plug-ins, fonts, licenses and capacity of this machine,
                                   and print them as JSON. --fresh does not use the cache of system_profiler (macOS)
  cograph migrate to <ssh host> [--remote-home DIR] [--remote-cograph CMD] [--force]
                                   move the server of this machine to another machine: the projects, threads, renders,
                                   assets, secrets and the agent sessions. Stop the server first. The data here stays
  cograph migrate pack [-o file.tar], cograph migrate unpack <file.tar | -> [--force]
                                   the same move in two steps, through a file

In a project directory (also for agents):
  cograph files                    everything in the project, to find a file that a person names: the notes of the
                                   agents (docs/), the assets that people supplied (with the family of each font),
                                   the artifacts, and the source
  cograph validate                 check the project files
  cograph fmt [--check]            write each JSON file in canonical form
  cograph still <target> [--frame N] [-o out.png] [--scale S (default 1; 0.5 is quicker to read)]
                                   draw one frame to a PNG. A target is shot:<id>, sequence:<id>,
                                   edit, or board:<board>/<frame>
  cograph export lottie|otio|edl <target> [-o file]
                                   built-in converters; deliver the result with \`cograph artifact\` when a person asks for it
  cograph schema                   print the format reference
  cograph transcribe <file> [-o out.txt] [--model <ggml model>]
                                   the words of the sound of a video or a sound file, with times (whisper.cpp)

In a thread (agents):
  cograph tools [--app ID] [--json]
                                   the apps of the fleet: each machine, its version, its routes and its free instances
  cograph status                   the thread, its renders and its open notes
  cograph change -m "<why>" [--note ID]... [--kind edit|import|merge] [-- <command>...]
                                   run a command (optional), then commit with a change record
  cograph render <target> [--draft] [--no-wait]
                                   render for review (a full render needs a commit), or a quick draft.
                                   A message of a person stops the wait for the render; the render goes on
  cograph wait <time> [--render <id>]
                                   wait for a time (90s, 5m, 1h30m), or until the render ends. Use it, not sleep:
                                   a message of a person stops the wait, so you can read it at once
  cograph import <file> [--as assets/<path>] [--kind reference|working] [-m "<why>"]
                                   bring a binary file into the asset store and the manifest
  cograph show <what> [--title T] [--note "<what to look at>"]
                                   put something in the space of this thread, for a person to review:
                                   a file (image, video, sound, any file), render:<id>, board:<id>,
                                   preview:<target> (a draft render of the worktree, made by the server), or --text "<words>"
  cograph space                    what the space of this thread holds
  cograph artifact <file> [--of render:<id>|board:<id>|<target>] [--request "<what the person asked for>"] [--note "<text>"]
                                   deliver a file in any format that a person asks for: a PSD, an SVG, a zip of an
                                   After Effects collect, p5.js code, a script. --of names the item that it delivers
  cograph artifacts                the artifacts of this thread
  cograph assets [--kind image|video|audio|text] [--ext psd] [--unused] [--json]
                                   the files of the asset store of the project, and where each one is used
  cograph assets get [<filters>] [<hash>...] --out <dir>
                                   download the files that match. To give a batch to a person, zip it and
                                   deliver the zip with \`cograph artifact\`
  cograph assets cleanup [<filters>] [<hash>...] [--dry-run]
                                   remove the files that match and that nothing uses, when a person asks.
                                   With no filter, it removes each unused file. A file in use stays
  cograph drawover <id>            the JSON of a drawover from a person: each shape, its place and its text
  cograph crop <id> [--shape N | --rect x,y,w,h] [--pad P] [-o file.png]
                                   a full-size crop of a drawover's source: the region of shape N,
                                   a rectangle from 0 to 1, or the whole frame
  cograph notes [--all]            the open review notes of this thread
  cograph note reply <id> "<text>"
  cograph note resolve <id>
  cograph changes [--range A..B]   the change log
  cograph sync                     merge main into this thread branch
  cograph ask "<question>"         ask a person a question that you need answered before you continue,
                                   then stop the turn. The thread shows "question" until a person answers

Skills (agents): the skill library is on the server. When a request names an app, find its skills first.
  cograph skills find "<request>" [--app <id>]
                                   at most five skills for the request: why each fits, its route, and where it runs
  cograph skills read <name>       print SKILL.md of a skill and the list of its files
  cograph skills list [--app <id>] the skills of the project (in skills/), then the library
                                   --app takes the ID of an app (com.adobe.PremierePro) or a part of it (premiere)
  find, read and list see the skills of the project first. A project skill hides a library skill with the same name.

Make a skill (agents): read "Make a skill" in the cograph skill first.
  cograph skills new <name> --scope project|all [--description "<one line>"]
                                   project: a folder in skills/ of the worktree; commit it with \`cograph change\`.
                                   all: a folder on a new branch of the library
  cograph skills submit <name> -m "<why>"
                                   commit a skill for all projects, for a person to approve
  cograph skills promote <name>    copy a project skill to a new branch of the library, and submit it
  cograph skills changes           the changes to the library, and their state
  cograph skills approve <name>    (people) merge a submitted skill into the library
  cograph skills drop <name>       close a library change with no merge: a draft that nobody finishes,
                                   a change that a person does not want, or a merge that failed
  cograph skills scout "<what the skill does>"
                                   a subagent that reads the web and runs no code finds public skills and
                                   scripts: the URL, the license and a note for each

Secrets (agents): API keys that people keep on the server, for the fleet, a project or a thread.
  cograph env                      the names of the secrets that this thread gets. Read $NAME; never print a value
  cograph env exec -- <command>    run a command with the secrets (for a secret set after this session started)
  cograph env set <NAME> --scope fleet|project|thread    (people) the value comes on stdin

Extensions (agents): panels, actions, skills and themes that people add to cograph. Read \`cograph ext guide\` first.
  cograph ext list [--all]         the extensions that this thread sees, or each one of the server
  cograph ext new <name> --scope user|fleet|project
                                   make the folder of an extension
  cograph ext check <name>         find the problems, and load its panels again in each browser
  cograph ext shot <name> [--panel ID]
                                   a picture of a panel, as a person sees it
  cograph ext logs <name>          the errors of its panels and its actions
  cograph ext run <name> <action> [--input '<json>']
                                   run an action of an extension
  cograph ext share|unshare <name> <client>, cograph ext scope <name> user|fleet, cograph ext theme <name>|off
  cograph ext room <name> [<room>] [--append '<json>']
                                   read or write a room: what people have open in a panel changes at once
  cograph ext items <name> [--set '<json list>']
                                   the items that an extension gives to the @ menu of the chat
  cograph ext bundle <name> <entry.js>
                                   bundle a panel script and its npm packages into one file
`;

interface Args {
  _: string[];
  flags: Record<string, string | boolean | string[]>;
  rest: string[];
}

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {}, rest: [] };
  const multi = new Set(["note"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { out.rest = argv.slice(i + 1); break; }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      const takesValue = v === undefined && i + 1 < argv.length && !argv[i + 1].startsWith("-") && !["draft", "check", "all", "no-wait", "no-agents", "no-review", "demo", "force", "quiet", "fresh", "json", "replace", "live", "unused", "dry-run"].includes(k);
      const val = v ?? (takesValue ? argv[++i] : true);
      if (multi.has(k)) out.flags[k] = [...((out.flags[k] as string[]) ?? []), String(val)];
      else out.flags[k] = val;
    } else if (a === "-m" || a === "-o") {
      out.flags[a === "-m" ? "m" : "o"] = argv[++i];
    } else out._.push(a);
  }
  return out;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

// ------------------------------------------------------------ server access

function threadId(): string {
  const t = process.env.COGRAPH_THREAD_ID;
  if (!t) die("this command works inside a cograph thread (COGRAPH_THREAD_ID is not set)");
  return t;
}

function projectId(): string {
  const p = process.env.COGRAPH_PROJECT_ID;
  if (!p) die("this command works inside a cograph thread (COGRAPH_PROJECT_ID is not set)");
  return p;
}

function projectRoot(): string {
  let d = process.cwd();
  for (;;) {
    if (isProjectDir(d)) return d;
    const up = dirname(d);
    if (up === d) die("this is not a cograph project directory (no cograph.json here or above)");
    d = up;
  }
}

function git(args: string[], cwd: string, env: Record<string, string> = {}): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  if (r.status !== 0) die(`git ${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

// ------------------------------------------------------------ local commands

async function cmdValidate(): Promise<number> {
  const root = projectRoot();
  const { project, problems } = loadProject(root);
  const { videoLengths } = await import("../node/videoframes.js");
  const lengths = await videoLengths(project, (p) => (existsSync(join(root, p)) ? join(root, p) : null));
  const all = validateProject(project, problems, { videoFrames: (a) => lengths.get(a) ?? null });
  const errors = all.filter((p) => p.level === "error");
  for (const p of all) console.log(`${p.level === "error" ? "error" : "warning"}: ${p.file}: ${p.message}`);
  const n = Object.keys(project.shots).length;
  console.log(`${errors.length === 0 ? "ok" : "not ok"}: ${n} shot${n === 1 ? "" : "s"}, ${Object.keys(project.sequences).length} sequences, ${Object.keys(project.boards).length} boards, ${Object.keys(project.sound).length} sound cues; ${errors.length} errors, ${all.length - errors.length} warnings`);
  return errors.length ? 1 : 0;
}

function cmdFmt(a: Args): number {
  const root = projectRoot();
  const r = formatProject(root, !!a.flags.check);
  for (const e of r.errors) console.log(`error: ${e.file}: ${e.message}`);
  if (a.flags.check) {
    for (const f of r.changed) console.log(`not canonical: ${f}`);
    return r.changed.length || r.errors.length ? 1 : 0;
  }
  for (const f of r.changed) console.log(`formatted ${f}`);
  return r.errors.length ? 1 : 0;
}

async function cmdStill(a: Args): Promise<number> {
  const root = projectRoot();
  const t = a._[1];
  if (!t) die("name a target: shot:<id>, sequence:<id>, edit or board:<board>/<frame>");
  const { project } = loadProject(root);
  const frame = Number(a.flags.frame ?? 0);
  const out = resolve(str(a.flags.o) ?? join(root, ".cograph", "stills", `${t.replace(/[:/]/g, "-")}-${frame}.png`));
  mkdirSync(dirname(out), { recursive: true });
  const resolveAsset = (p: string) => (existsSync(join(root, p)) ? join(root, p) : null);
  // Full size by default: a still often goes into the space, where a person looks at details.
  const scale = Number(a.flags.scale ?? 1);
  const bm = /^board:([^/]+)\/(.+)$/.exec(t);
  if (bm) {
    const fr = project.boards[bm[1]]?.frameMap[bm[2]];
    if (!fr) die(`no frame "${bm[2]}" on board "${bm[1]}"`);
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const pf = project.project;
    const c = createCanvas(Math.round(pf.width * scale), Math.round(pf.height * scale));
    const images = new Map<string, Image>();
    for (const l of fr.scene?.layers ?? []) if (l.type === "image") { const f = resolveAsset(l.props.asset); if (f) images.set(l.props.asset, await loadImage(readFileSync(f))); }
    if (fr.image && !fr.scene) {
      const f = resolveAsset(fr.image);
      if (f) c.getContext("2d").drawImage(await loadImage(readFileSync(f)), 0, 0, c.width, c.height);
    } else {
      renderShotFrame(c.getContext("2d"), { project: pf, shot: sceneShot(fr), frame: fr.scene?.frame ?? 0, env: { createCanvas: (w, h) => createCanvas(w, h), image: (x) => images.get(x) ?? null }, scale });
    }
    writeFileSync(out, c.toBuffer("image/png"));
  } else {
    const target = parseTarget(t);
    if (!target) die(`"${t}" is not a target`);
    const { renderStill } = await import("../node/renderer.js");
    await renderStill(project, target, frame, out, { scale, resolveAsset });
  }
  console.log(out);
  return 0;
}

function cmdExport(a: Args): number {
  const root = projectRoot();
  const kind = a._[1], t = a._[2];
  if (!kind || !t) die("usage: cograph export lottie|otio|edl <target> [-o file]");
  const target = parseTarget(t);
  if (!target) die(`"${t}" is not a target`);
  const { project } = loadProject(root);
  let r: ExportResult;
  let ext = "json";
  if (kind === "lottie") {
    if (target.kind !== "shot") die("Lottie needs a shot");
    r = exportLottie(project, target.id);
    ext = "lottie.json";
  } else if (kind === "otio") { r = exportOtio(project, target); ext = "otio"; }
  else if (kind === "edl") { r = exportEdl(project, target); ext = "edl"; }
  else die("the export kind must be lottie, otio or edl");
  const name = target.kind === "edit" ? "edit" : target.id;
  const out = resolve(str(a.flags.o) ?? join(root, "exports", `${name}.${ext}`));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, typeof r.data === "string" ? r.data : canonicalJson(r.data));
  for (const w of r.warnings) console.log(`warning: ${w}`);
  console.log(out);
  return 0;
}

// ------------------------------------------------------------ thread commands

async function cmdStatus(): Promise<number> {
  const tid = threadId(), pid = projectId();
  const t = await api("GET", `/api/threads/${tid}`, Thread);
  const renders = await api("GET", `/api/projects/${pid}/renders?thread=${tid}`, z.array(Render));
  const notes = (await api("GET", `/api/projects/${pid}/notes?thread=${tid}&open=1`, z.array(Note))).filter((n) => !n.parent_id);
  console.log(`thread ${t.id.slice(0, 8)} "${t.title}" (${t.kind}, ${t.state}) on ${t.branch}`);
  if (t.target) console.log(`target: ${t.target}`);
  console.log(`renders: ${renders.length === 0 ? "none" : ""}`);
  for (const r of renders.slice(0, 8)) console.log(`  v${r.version} ${r.target} ${r.status} review=${r.review} checks=${r.checks?.status ?? "-"} (${r.id.slice(0, 8)})`);
  console.log(`open notes: ${notes.length}`);
  for (const n of notes) console.log(`  [${n.id.slice(0, 8)}] ${n.frame_in !== null ? `frame ${n.frame_in}${n.frame_out !== n.frame_in ? `-${n.frame_out}` : ""} ` : ""}${n.author}: ${n.text}`);
  return 0;
}

/** Hash each working asset again; a changed file goes into the store and the manifest. */
async function storeWorkingAssets(root: string, pid: string): Promise<string[]> {
  const m = readManifest(root);
  const changed: string[] = [];
  for (const [path, e] of Object.entries(m.assets)) {
    if (e.kind !== "working") continue;
    const f = join(root, path);
    if (!existsSync(f) || lstatSync(f).isSymbolicLink()) continue;
    const hex = await hashFile(f);
    if (`sha256:${hex}` === e.hash) continue;
    const r = await api("POST", `/api/projects/${pid}/assets?name=${encodeURIComponent(basename(path))}`, Uploaded, undefined, { data: readFileSync(f), type: "application/octet-stream" });
    m.assets[path] = { ...e, hash: r.hash, size: r.size };
    changed.push(path);
  }
  if (changed.length) writeManifest(root, m);
  return changed;
}

/** Stop the commit when a staged file holds the value of a secret. The server says only the names. */
async function refuseSecrets(root: string) {
  const diff = spawnSync("git", ["diff", "--cached", "--no-color", "-U0", "HEAD"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
  if (!added) return;
  const r = await api("POST", "/api/secrets/scan", z.object({ found: z.array(z.string()) }), { text: added });
  if (!r.found.length) return;
  git(["reset", "-q"], root);
  die(`nothing was committed: a file holds the value of the secret ${r.found.join(", ")}. Read $${r.found[0]} from the environment instead, and remove the value from the file`);
}

async function commitChange(root: string, reason: string, opts: { notes?: string[]; kind?: string; script?: string | null; force?: boolean }): Promise<string | null> {
  const pid = projectId();
  formatProject(root);
  const { project, problems } = loadProject(root);
  const errors = validateProject(project, problems).filter((p) => p.level === "error");
  if (errors.length && !opts.force && opts.kind !== "merge") {
    for (const e of errors) console.log(`error: ${e.file}: ${e.message}`);
    die("the project has errors; fix them, or commit with --force", 1);
  }
  const saved = await storeWorkingAssets(root, pid);
  for (const s of saved) console.log(`stored the new version of the working file ${s}`);
  const before = git(["rev-parse", "HEAD"], root);
  git(["add", "-A"], root);
  await refuseSecrets(root);
  const merging = existsSync(join(git(["rev-parse", "--git-dir"], root), "MERGE_HEAD"));
  const raw = spawnSync("git", ["diff", "--cached", "--raw", "--no-abbrev", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  if (!raw && !merging) { console.log("nothing to commit"); return null; }
  const files = raw.split("\n").filter(Boolean).map((l) => {
    const [meta, ...paths] = l.split("\t");
    const parts = meta.split(" ");
    const zero = /^0+$/;
    return { path: paths[paths.length - 1], before: zero.test(parts[2]) ? null : `git:${parts[2]}`, after: zero.test(parts[3]) ? null : `git:${parts[3]}` };
  });
  const id = randomUUID();
  const msg = `${reason}\n\nCograph-Change: ${id}${(opts.notes ?? []).map((n) => `\nCograph-Note: ${n}`).join("")}`;
  const who = process.env.COGRAPH_THREAD_ID ? `cograph agent ${process.env.COGRAPH_THREAD_ID.slice(0, 8)}` : process.env.USER ?? "cograph";
  const email = `${who.replace(/[^A-Za-z0-9]+/g, ".")}@cograph.local`;
  git(["commit", "-q", "-m", msg], root, { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: email });
  const after = git(["rev-parse", "HEAD"], root);
  await api("POST", `/api/projects/${pid}/changes`, Change, { id, kind: opts.kind ?? "edit", reason, notes: opts.notes ?? [], script: opts.script ?? null, files, commitBefore: before, commitAfter: after });
  console.log(`committed ${after.slice(0, 8)} with change ${id.slice(0, 8)}: ${files.length} file${files.length === 1 ? "" : "s"}`);
  return after;
}

async function cmdChange(a: Args): Promise<number> {
  const root = projectRoot();
  const reason = str(a.flags.m);
  if (!reason) die('give a reason: cograph change -m "<why>"');
  let script: string | null = null;
  if (a.rest.length) {
    script = a.rest.join(" ");
    const r = spawnSync(a.rest[0], a.rest.slice(1), { cwd: process.cwd(), stdio: "inherit" });
    if (r.status !== 0) die(`the command failed (exit ${r.status}); nothing was committed`);
  }
  const notes = (a.flags.note as string[] | undefined) ?? [];
  const kind = str(a.flags.kind) ?? "edit";
  if (!["edit", "import", "merge"].includes(kind)) die("--kind must be edit, import or merge");
  await commitChange(root, reason, { notes, kind, script, force: !!a.flags.force });
  return 0;
}

async function cmdRender(a: Args): Promise<number> {
  const pid = projectId();
  const t = a._[1];
  if (!t) die("name a target: shot:<id>, sequence:<id> or edit");
  const draft = !!a.flags.draft;
  const r = await api("POST", `/api/projects/${pid}/renders`, Render, { target: t, draft });
  console.log(`${draft ? "draft" : `v${r.version}`} of ${r.target} is queued (render ${r.id.slice(0, 8)})`);
  if (a.flags["no-wait"]) return 0;
  const f = await followRender(r);
  if (f.message) return 0;
  return reportRender(f.render, projectRoot());
}

async function cmdFrame(a: Args): Promise<number> {
  const id = a._[1], n = Number(a._[2] ?? 0);
  if (!id) die("usage: cograph frame <render-id> <frame>");
  const pid = projectId();
  const renders = await api("GET", `/api/projects/${pid}/renders?drafts=1`, z.array(Render));
  const r = renders.find((x) => x.id.startsWith(id));
  if (!r) die(`no render "${id}"`);
  const file = join(projectRoot(), ".cograph", "renders", r.id.slice(0, 8), `frame-${n}.jpg`);
  await download(`/api/renders/${r.id}/file/frames/${String(n).padStart(5, "0")}.jpg`, file);
  console.log(file);
  return 0;
}

async function cmdImport(a: Args): Promise<number> {
  const root = projectRoot();
  const pid = projectId();
  const file = a._[1];
  if (!file || !existsSync(file) || statSync(file).isDirectory()) die("usage: cograph import <file> [--as assets/<path>] [--kind reference|working]");
  const kind = (str(a.flags.kind) ?? "reference") as "reference" | "working";
  if (!["reference", "working"].includes(kind)) die("--kind must be reference or working");
  let as = str(a.flags.as) ?? `assets/${basename(file)}`;
  as = as.replace(/^\.?\//, "");
  if (!as.startsWith("assets/") || as.includes("..")) die("--as must be a path under assets/");
  const r = await api("POST", `/api/projects/${pid}/assets?name=${encodeURIComponent(basename(file))}`, Uploaded, undefined, { data: readFileSync(file), type: "application/octet-stream" });
  const m = readManifest(root);
  const old = m.assets[as];
  m.assets[as] = { hash: r.hash, kind, size: r.size };
  writeManifest(root, m);
  // Put the file in place: the server links or copies it from the store.
  const dest = join(root, as);
  if (existsSync(dest) || (() => { try { return lstatSync(dest).isSymbolicLink(); } catch { return false; } })()) unlinkSync(dest);
  await api("POST", `/api/threads/${threadId()}/materialize`, Materialized);
  console.log(`${old ? (old.hash === r.hash ? "unchanged" : "replaced") : "added"} ${as} (${kind}, ${r.hash.slice(0, 15)}…, ${r.size} bytes)`);
  if (old?.hash === r.hash) return 0;
  await commitChange(root, str(a.flags.m) ?? `Import ${basename(file)} as ${as}`, { kind: "import", script: `cograph import ${file} --as ${as} --kind ${kind}` });
  return 0;
}

async function cmdShow(a: Args): Promise<number> {
  const tid = threadId();
  const what = a._[1];
  const title = str(a.flags.title);
  // `--note` collects a list for `cograph change`; here it is one text.
  const note = Array.isArray(a.flags.note) ? a.flags.note.join(" ") : str(a.flags.note);
  const text = str(a.flags.text);
  let item: SpaceItem;
  if (text) {
    item = await api("POST", `/api/threads/${tid}/space`, SpaceItem, { kind: "text", title: title ?? "note", meta: { text } });
  } else if (!what) {
    die('usage: cograph show <file | render:<id> | board:<id> | preview:<target>> [--title T], or cograph show --text "<words>"');
  } else if (/^render:/.test(what)) {
    const id = what.slice(7);
    const renders = await api("GET", `/api/projects/${projectId()}/renders?drafts=1`, z.array(Render));
    const r = renders.find((x) => x.id.startsWith(id));
    if (!r) die(`no render "${id}"`);
    item = await api("POST", `/api/threads/${tid}/space`, SpaceItem, { kind: "render", ref: r.id, title: title ?? `${r.draft ? "draft" : `v${r.version}`} ${r.target}` });
  } else if (/^board:/.test(what)) {
    item = await api("POST", `/api/threads/${tid}/space`, SpaceItem, { kind: "board", ref: what.slice(6), title: title ?? `board ${what.slice(6)}` });
  } else if (/^preview:/.test(what)) {
    const t = parseTarget(what.slice(8));
    if (!t) die(`"${what.slice(8)}" is not a target`);
    item = await api("POST", `/api/threads/${tid}/space`, SpaceItem, { kind: "preview", ref: what.slice(8), title: title ?? `preview ${what.slice(8)}` });
  } else {
    if (!existsSync(what) || statSync(what).isDirectory()) die(`no file "${what}"`);
    const q = new URLSearchParams({ name: basename(what) });
    if (title) q.set("title", title);
    if (note) q.set("note", note);
    item = await api("POST", `/api/threads/${tid}/space/file?${q}`, SpaceItem, undefined, { data: readFileSync(what), type: "application/octet-stream" });
  }
  console.log(`put "${item.title}" in the space (${item.kind}, item ${item.id.slice(0, 8)}). A person reviews it there; feedback comes back as a message.`);
  return 0;
}

async function cmdSpace(): Promise<number> {
  const items = await api("GET", `/api/threads/${threadId()}/space`, z.array(SpaceCard));
  if (items.length === 0) console.log("the space is empty");
  for (const it of items) {
    const what = it.kind === "media" ? `${it.meta.class} ${it.meta.name}` : it.kind === "text" ? `text: ${it.meta.text}` : `${it.kind} ${it.ref}`;
    console.log(`${it.id.slice(0, 8)} ${what}${it.title && it.kind !== "text" ? ` "${it.title}"` : ""} by ${it.created_by}${it.render ? ` [${it.render.status}]` : ""}`);
  }
  return 0;
}

// The top-level names that the cograph format uses. A project can hold any other folder too.
const FORMAT_FILES = new Set(["cograph.json", "assets.json", "edit.json", "brief.md", "script.md", "CLAUDE.md", ".gitignore", ".claude", "shots", "sequences", "boards", "sound", "assets", "docs"]);

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function printDocs(root: string, tracked: string[]) {
  console.log("docs/ — the notes that agents keep for this project. Read them before you start.");
  const docs = tracked.filter((f) => f.startsWith("docs/"));
  for (const f of ["brief.md", "script.md"].filter((x) => existsSync(join(root, x))).concat(docs)) {
    const first = readFileSync(join(root, f), "utf8").split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").slice(0, 80) ?? "";
    console.log(`  ${f}${first ? `  — ${first}` : ""}`);
  }
  if (docs.length === 0) console.log("  (no docs yet. Write what a later agent must know, for example docs/style-guide.md)");
}

function printAssets(root: string) {
  console.log("\nassets/ — the files that people supplied, in assets.json. A text layer names a font by its family or by its file name.");
  const assets = Object.entries(readManifest(root).assets);
  for (const [path, e] of assets) {
    let what = assetKind(path);
    if (what === "font") {
      try {
        const info = fontInfo(readFileSync(join(root, path)));
        if (info.families.length) what = `font ${info.families.map((f) => `"${f}"`).join(" / ")}${info.weight !== 400 ? ` weight ${info.weight}` : ""}${info.italic ? " italic" : ""}`;
      } catch { /* not in place */ }
    }
    const here = existsSync(join(root, path)) ? "" : "  (not in place: run cograph sync or ask the server to materialize)";
    console.log(`  ${path}  — ${what}, ${kb(e.size ?? 0)}, ${e.kind}${here}`);
  }
  if (assets.length === 0) console.log("  (none)");
}

function printSource(project: Project, tracked: string[]) {
  console.log("\nsource");
  console.log(`  ${count(Object.keys(project.shots).length, "shot")}: ${Object.keys(project.shots).join(", ") || "-"}`);
  console.log(`  ${count(Object.keys(project.sequences).length, "sequence")}: ${Object.keys(project.sequences).join(", ") || "-"}`);
  console.log(`  ${count(Object.keys(project.boards).length, "board")}: ${Object.keys(project.boards).join(", ") || "-"}`);
  console.log(`  ${count(Object.keys(project.sound).length, "sound cue")}${project.edit ? ", edit.json" : ""}`);

  const other = new Map<string, number>();
  for (const f of tracked) {
    const top = f.split("/")[0];
    if (!FORMAT_FILES.has(top)) other.set(top, (other.get(top) ?? 0) + 1);
  }
  if (other.size) {
    console.log("\nother files in git");
    for (const [top, n] of other) console.log(`  ${top}${n > 1 || tracked.some((f) => f.startsWith(top + "/")) ? `/ (${count(n, "file")})` : ""}`);
  }
}

async function cmdFiles(): Promise<number> {
  const root = projectRoot();
  const { project } = loadProject(root);
  const tracked = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  printDocs(root, tracked);
  printAssets(root);
  if (process.env.COGRAPH_PROJECT_ID) {
    console.log("\nartifacts — the files that threads delivered. They are not in git; `cograph artifacts` lists this thread's.");
    const rows = await api("GET", `/api/projects/${projectId()}/artifacts`, z.array(Artifact));
    for (const r of rows.slice(0, 40)) console.log(`  ${r.name}${r.ofLabel ? ` for ${r.ofLabel}` : ""}${r.request ? ` (asked: ${r.request})` : ""}`);
    if (rows.length === 0) console.log("  (none)");
  }
  printSource(project, tracked);
  return 0;
}

function assetKind(path: string): string {
  const kind = fileKind(path);
  if (kind !== "file") return kind;
  const ext = extname(path).toLowerCase();
  return ext ? `${ext.slice(1)} file` : "file";
}

async function cmdArtifact(a: Args): Promise<number> {
  const file = a._[1];
  if (!file) die('usage: cograph artifact <file> [--of <item>] [--request "<what the person asked for>"] [--note "<text>"]');
  if (!existsSync(file)) die(`no file "${file}"`);
  if (statSync(file).isDirectory()) die(`"${file}" is a directory. Put it in one file first, for example: zip -r ${basename(file)}.zip ${file}`);
  const q = new URLSearchParams({ name: basename(file) });
  const of = str(a.flags.of), request = str(a.flags.request);
  // `--note` collects a list for `cograph change`; here it is one text.
  const note = Array.isArray(a.flags.note) ? a.flags.note.join(" ") : str(a.flags.note);
  if (of) q.set("of", of);
  if (request) q.set("request", request);
  if (note) q.set("note", note);
  const r = await api("POST", `/api/threads/${threadId()}/artifacts?${q}`, Artifact, undefined, { data: readFileSync(file), type: "application/octet-stream" });
  console.log(`delivered the artifact ${r.name}${r.ofLabel ? ` for ${r.ofLabel}` : ""} (${r.id.slice(0, 8)}). It is in the artifacts tab.`);
  return 0;
}

async function cmdArtifacts(): Promise<number> {
  const rows = await api("GET", `/api/projects/${projectId()}/artifacts?thread=${threadId()}`, z.array(Artifact));
  if (rows.length === 0) console.log("this thread has no artifacts");
  for (const r of rows) console.log(`${r.id.slice(0, 8)} ${r.name}${r.ofLabel ? ` for ${r.ofLabel}` : ""}${r.request ? ` (asked: ${r.request})` : ""} by ${r.author}`);
  return 0;
}

async function cmdDrawover(a: Args): Promise<number> {
  const id = a._[1];
  if (!id) die("usage: cograph drawover <id>");
  console.log(JSON.stringify(await api("GET", `/api/drawovers/${encodeURIComponent(id)}`, Drawover), null, 2));
  return 0;
}

async function cmdCrop(a: Args): Promise<number> {
  const id = a._[1];
  if (!id) die("usage: cograph crop <id> [--shape N | --rect x,y,w,h] [--pad P] [-o file.png]");
  const q = new URLSearchParams();
  if (a.flags.shape) q.set("shape", String(a.flags.shape));
  if (a.flags.rect) q.set("rect", String(a.flags.rect));
  if (a.flags.pad) q.set("pad", String(a.flags.pad));
  const what = a.flags.shape ? `shape-${a.flags.shape}` : a.flags.rect ? "rect" : "full";
  const out = resolve(str(a.flags.o) ?? join(projectRoot(), ".cograph", "crops", `${id.slice(0, 8)}-${what}.png`));
  try {
    await download(`/api/drawovers/${encodeURIComponent(id)}/crop?${q}`, out);
  } catch (e) {
    die(`the crop failed: ${errorMessage(e)}`);
  }
  console.log(out);
  return 0;
}

async function cmdNotes(a: Args): Promise<number> {
  const pid = projectId(), tid = threadId();
  const all = await api("GET", `/api/projects/${pid}/notes?thread=${tid}${a.flags.all ? "" : "&open=1"}`, z.array(Note));
  const top = all.filter((n) => !n.parent_id);
  if (top.length === 0) { console.log("no open notes"); return 0; }
  for (const n of top) {
    const where = n.board_frame ? `board ${n.board}/${n.board_frame}` : n.frame_in !== null ? `frame ${n.frame_in}${n.frame_out !== n.frame_in ? `-${n.frame_out}` : ""}` : "";
    console.log(`[${n.id.slice(0, 8)}] ${n.status} ${where} ${n.author}: ${n.text}${n.shapes.length ? ` (${n.shapes.length} shapes drawn)` : ""}`);
    for (const r of all.filter((x) => x.parent_id === n.id)) console.log(`    reply ${r.author}: ${r.text}`);
  }
  return 0;
}

async function cmdNote(a: Args): Promise<number> {
  const pid = projectId();
  const [, sub, id, ...text] = a._;
  if (sub === "reply") {
    if (!id || !text.length) die('usage: cograph note reply <id> "<text>"');
    await api("POST", `/api/projects/${pid}/notes`, Note, { parentId: id, text: text.join(" ") });
    console.log("replied");
  } else if (sub === "resolve") {
    if (!id) die("usage: cograph note resolve <id>");
    await api("POST", `/api/notes/${id}/status`, Note, { status: "resolved" });
    console.log("resolved");
  } else die("usage: cograph note reply|resolve <id>");
  return 0;
}

async function cmdChanges(a: Args): Promise<number> {
  const pid = projectId();
  const range = str(a.flags.range);
  const list = await api("GET", `/api/projects/${pid}/changes${range ? `?range=${encodeURIComponent(range)}&thread=${threadId()}` : ""}`, z.array(Change));
  if (list.length === 0) console.log("no change records");
  for (const c of list) {
    console.log(`${c.id.slice(0, 8)} ${c.kind} ${c.created.slice(0, 16)} ${c.author}: ${c.reason}`);
    if (c.note_id) console.log(`    answers notes ${c.note_id.split(",").map((x) => x.slice(0, 8)).join(", ")}`);
    if (c.script) console.log(`    script: ${c.script}`);
    console.log(`    files: ${c.files.map((f) => f.path).join(", ")}`);
  }
  return 0;
}

async function cmdSync(): Promise<number> {
  const r = await api("POST", `/api/threads/${threadId()}/sync`, z.object({ ok: z.boolean(), output: z.string() }));
  console.log(r.output || (r.ok ? "up to date" : "the merge stopped"));
  if (!r.ok) console.log("Resolve the conflicts, then commit with `cograph change --kind merge -m \"...\"`.");
  return r.ok ? 0 : 1;
}

async function cmdAsk(a: Args): Promise<number> {
  const question = a._.slice(1).join(" ").trim();
  if (!question) die('usage: cograph ask "<question>"');
  await api("POST", `/api/threads/${threadId()}/ask`, Ok, { question });
  console.log("asked. Stop the turn now; the answer comes as the next message.");
  return 0;
}

// ------------------------------------------------------------ people

async function cmdJoin(a: Args): Promise<number> {
  const server = str(a.flags.server), token = str(a.flags.token);
  if (!server || !token) die("usage: cograph join --server URL --token T");
  const c = await joinFleet(server, token);
  const home = process.env.COGRAPH_HOME ?? join(process.env.HOME ?? "", ".cograph");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "client.json"), JSON.stringify({ url: c.url, token: c.token }, null, 2), { mode: 0o600 });
  console.log(`joined ${c.url} as ${c.name}. The cograph command on this machine now uses this server.`);
  return 0;
}

async function cmdFleet(): Promise<number> {
  const f = await api("GET", "/api/fleet", FleetInfo);
  console.log(`mode:     ${f.mode}`);
  console.log(`address:  ${f.url}`);
  console.log(`token:    ${f.token}`);
  console.log("");
  console.log(`web:      ${f.commands.web}`);
  console.log(`worker:   ${f.commands.worker}`);
  console.log(`terminal: ${f.commands.terminal}`);
  return 0;
}

async function cmdServe(a: Args, demo = false): Promise<number> {
  const { serve } = await import("../server/main.js");
  await serve({
    port: a.flags.port ? Number(a.flags.port) : undefined,
    host: str(a.flags.host),
    home: str(a.flags.home),
    agents: !a.flags["no-agents"],
    autoReview: !a.flags["no-review"],
    model: str(a.flags.model) ?? null,
    demo: demo || !!a.flags.demo,
  });
  return -1; // keep running
}

/** The file of an asset in the cache of a worker, by its hash. */
function cachedAsset(cache: string, hash: string): string {
  return join(cache, hash.replace("sha256:", ""));
}

/** Download the source of a job into `work`, and each asset that is not in the cache. */
async function jobSource(job: WorkerJob, work: string, cache: string, token: string): Promise<Project> {
  const src = join(work, "src");
  mkdirSync(src, { recursive: true });
  const { url } = clientConfig();
  const res = await fetch(url + job.sourceUrl, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`the source download failed: HTTP ${res.status}`);
  const tarFile = join(work, "src.tar");
  writeFileSync(tarFile, Buffer.from(await res.arrayBuffer()));
  spawnSync("tar", ["-x", "-C", src, "-f", tarFile]);
  const { project } = loadProject(src);
  for (const e of Object.values(project.assets.assets)) {
    const f = cachedAsset(cache, e.hash);
    if (!existsSync(f)) await download(`/api/assets/${encodeURIComponent(e.hash)}`, f);
  }
  return project;
}

/** Render a job into `out`. The answer to a progress report can cancel the job. */
async function renderJob(render: typeof renderPackage, job: WorkerJob, project: Project, out: string, cache: string, worker: string) {
  let last = 0;
  let cancelled = false;
  const ac = new AbortController();
  await render(project, parseTarget(job.target) as RenderTarget, out, {
    scale: job.draft ? 0.5 : 1,
    signal: ac.signal,
    compareTo: job.compareTo,
    resolveAsset: (p) => { const e = project.assets.assets[p]; return e ? cachedAsset(cache, e.hash) : null; },
    onProgress: (d, n) => {
      if (Date.now() - last < 1000 && d !== n) return;
      last = Date.now();
      tryApi("POST", `/api/worker/progress/${job.id}`, z.object({ cancel: z.boolean() }), { progress: d / n }).then((r) => { if (r.cancel && !cancelled) { cancelled = true; ac.abort(); } }).catch(() => {});
    },
    info: { renderId: job.id, commit: job.commit_sha, version: job.version, worker },
  });
}

async function cmdWorker(a: Args): Promise<number> {
  const server = str(a.flags.server), token = str(a.flags.token);
  if (!server || !token) die("usage: cograph worker --server URL --token T");
  const joined = await joinFleet(server, token);
  process.env.COGRAPH_URL = joined.url;
  process.env.COGRAPH_TOKEN = joined.token;
  const name = str(a.flags.name) ?? hostname();
  const cache = join(process.env.HOME ?? tmpdir(), ".cograph-worker", "assets");
  mkdirSync(cache, { recursive: true });
  const { renderPackage } = await import("../node/renderer.js");
  console.log(`worker ${name}: waiting for render jobs from ${server}`);
  const feed = new InventoryFeed();
  const version = await updateInfo();
  for (;;) {
    const inventory = feed.take();
    const claimed = await claim({ name, info: { cpus: cpus().length, platform: process.platform, tools: ["cograph-render", "ffmpeg"], inventory, ...version } });
    if (!claimed) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    if (inventory) feed.sent();
    if (claimed.update) { await updateWorker(name, version.commit); continue; }
    const { job } = claimed;
    if (!job) { await new Promise((r) => setTimeout(r, 3000)); continue; }
    console.log(`render ${job.id.slice(0, 8)}: ${job.target}${job.draft ? " (draft)" : ` v${job.version}`}`);
    const work = join(tmpdir(), `cograph-job-${job.id}`);
    const out = join(work, "out");
    try {
      const project = await jobSource(job, work, cache, joined.token);
      await renderJob(renderPackage, job, project, out, cache, name);
      const tar = spawn("tar", ["-c", "-C", out, "."]);
      await tryApi("PUT", `/api/worker/result/${job.id}`, Ok, undefined, { data: tar.stdout, type: "application/x-tar" });
      console.log(`render ${job.id.slice(0, 8)}: done`);
    } catch (e) {
      console.error(`render ${job.id.slice(0, 8)} failed: ${errorMessage(e)}`);
      await tryApi("POST", `/api/worker/fail/${job.id}`, Ok, { error: errorMessage(e) }).catch(() => {});
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

function cmdSchema(): number {
  const here = dirname(new URL(import.meta.url).pathname);
  const f = resolve(here, "..", "..", "templates", "skills", "cograph-format", "SKILL.md");
  console.log(readFileSync(f, "utf8"));
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv);
  const cmd = a._[0];
  switch (cmd) {
    case undefined: case "help": case "--help": case "-h": console.log(HELP); return 0;
    case "serve": return cmdServe(a);
    case "demo": return cmdServe(a, true);
    case "join": return cmdJoin(a);
    case "fleet": return cmdFleet();
    case "worker": return cmdWorker(a);
    case "probe": return cmdProbe(a.flags.fresh === true);
    case "tools": return cmdTools(str(a.flags.app), a.flags.json === true);
    case "validate": return await cmdValidate();
    case "fmt": return cmdFmt(a);
    case "still": return cmdStill(a);
    case "export": return cmdExport(a);
    case "schema": return cmdSchema();
    case "status": return cmdStatus();
    case "change": return cmdChange(a);
    case "render": return cmdRender(a);
    case "frame": return cmdFrame(a);
    case "import": return cmdImport(a);
    case "notes": return cmdNotes(a);
    case "show": return cmdShow(a);
    case "drawover": return cmdDrawover(a);
    case "crop": return cmdCrop(a);
    case "space": return cmdSpace();
    case "files": return cmdFiles();
    case "artifact": return cmdArtifact(a);
    case "artifacts": return cmdArtifacts();
    case "assets": return cmdAssets({ words: a._.slice(1), flags: a.flags, project: projectId() });
    case "note": return cmdNote(a);
    case "changes": return cmdChanges(a);
    case "sync": return cmdSync();
    case "ask": return cmdAsk(a);
    case "wait": return cmdWait({ time: a._[1], render: str(a.flags.render), root: projectRoot });
    case "skills": return cmdSkills({ words: a._.slice(1), app: str(a.flags.app), scope: str(a.flags.scope), description: str(a.flags.description), message: str(a.flags.m), project: str(a.flags.project) });
    case "ext": return cmdExt({ words: a._.slice(1), flags: a.flags });
    case "env": return cmdEnv(a._.slice(1), a.flags, a.rest);
    case "migrate": return cmdMigrate({ words: a._.slice(1), flags: a.flags });
    case "transcribe": return cmdTranscribe(a._[1], str(a.flags.o), str(a.flags.model));
    default: die(`unknown command "${cmd}". Run \`cograph help\`.`);
  }
}

