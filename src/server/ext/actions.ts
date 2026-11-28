/**
 * The actions of extensions: scripts that the server runs for a panel, for a
 * person or for an agent.
 *
 * An action runs in the folder of its extension. It reads one JSON object on
 * stdin: the input, and the context (the project, the thread, the folders).
 * It gets the same variables as the `cograph` command of an agent, so a
 * script can call `cograph show`, `cograph import` and the HTTP API as the
 * person or the agent that ran it. It writes its files in COGRAPH_OUT, and
 * prints its result as JSON on the last line of its output.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import type { App, Actor } from "../app.js";
import { HttpError, PKG_ROOT } from "../app.js";
import type { ExtRun } from "../../api/extensions.js";
import { readExtManifest, type ExtLoc } from "./registry.js";
import { addLog } from "./logs.js";
import { findChrome } from "../../node/panelshot.js";
import { redact, secretEnv } from "../secrets.js";

const DEFAULT_TIMEOUT = 300;
const MAX_OUTPUT = 1024 * 1024;

/** The folder of the files of one run. */
export function runDir(app: App, runId: string): string {
  return join(app.config.home, "ext-runs", runId);
}

/** The context of a run: the project and the thread that it is for. */
export interface RunContext {
  projectId: string | null;
  threadId: string | null;
  /** The bearer token of the request: the action acts as the person or the agent that ran it. */
  token: string;
}

/** The JSON on the last line of the output that parses, or { text } with the output. */
export function resultOf(stdout: string): unknown {
  const lines = stdout.trim().split("\n");
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i--) {
    const l = lines[i].trim();
    if (!l.startsWith("{") && !l.startsWith("[")) continue;
    try { return JSON.parse(l); } catch { /* not this line */ }
  }
  try { return JSON.parse(stdout); } catch { return { text: stdout.trim().slice(-4000) }; }
}

function filesIn(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (statSync(p).isFile()) out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

/** The variables of the process: the address of the server, the token, the project, the thread and the folders. */
function envOf(app: App, loc: ExtLoc, ctx: RunContext, out: string): Record<string, string> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...secretEnv(app, { projectId: ctx.projectId, threadId: ctx.threadId }) };
  delete env.NODE_ENV;
  const t = ctx.threadId ? app.thread(ctx.threadId) : null;
  const root = t?.worktree ?? (ctx.projectId ? app.project(ctx.projectId).repo : "");
  Object.assign(env, {
    COGRAPH_URL: `http://127.0.0.1:${app.config.port}`, COGRAPH_TOKEN: ctx.token,
    COGRAPH_EXT_DIR: loc.dir, COGRAPH_EXT: loc.key, COGRAPH_OUT: out, COGRAPH_ROOT: root,
    PATH: `${join(PKG_ROOT, "bin")}:${process.env.PATH ?? ""}`,
    // Yjs, to read and write a shared document of a room in a script: import(process.env.COGRAPH_YJS).
    COGRAPH_YJS: join(PKG_ROOT, "node_modules", "yjs", "dist", "yjs.mjs"),
  });
  // A headless browser, for HTML to PDF (--print-to-pdf) or a picture of a page.
  const chrome = findChrome();
  if (chrome) env.COGRAPH_CHROME = chrome;
  if (ctx.projectId) env.COGRAPH_PROJECT_ID = ctx.projectId;
  if (t) env.COGRAPH_THREAD_ID = t.id;
  return env;
}

interface Exit { code: number | null; stdout: string; stderr: string; timedOut: boolean }

function runProcess(cmd: string[], cwd: string, env: Record<string, string>, stdin: string, timeoutS: number): Promise<Exit> {
  return new Promise((resolve_) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    const cap = (s: string, d: Buffer) => (s.length < MAX_OUTPUT ? s + String(d) : s);
    p.stdout.on("data", (d: Buffer) => { stdout = cap(stdout, d); });
    p.stderr.on("data", (d: Buffer) => { stderr = cap(stderr, d); });
    const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, timeoutS * 1000);
    p.on("error", (e) => { clearTimeout(timer); resolve_({ code: -1, stdout, stderr: `${stderr}${e.message}`, timedOut }); });
    p.on("close", (code) => { clearTimeout(timer); resolve_({ code, stdout, stderr, timedOut }); });
    p.stdin.on("error", () => { /* the script did not read its input */ });
    p.stdin.end(stdin);
  });
}

/** Run one action of an extension, and wait for it. */
export async function runAction(app: App, loc: ExtLoc, actionId: string, input: unknown, ctx: RunContext, actor: Actor): Promise<ExtRun> {
  const m = readExtManifest(loc.dir, loc.name).manifest;
  if (!m) throw new HttpError(409, `the extension "${loc.name}" does not load: run \`cograph ext check ${loc.name}\``);
  const spec = m.actions?.[actionId];
  if (!spec) throw new HttpError(404, `the extension "${loc.name}" has no action "${actionId}"`);
  const id = randomUUID();
  const out = runDir(app, id);
  mkdirSync(out, { recursive: true });
  const env = envOf(app, loc, ctx, out);
  const stdin = JSON.stringify({ input: input ?? {}, context: { projectId: ctx.projectId, threadId: ctx.threadId, root: env.COGRAPH_ROOT, out, ext: loc.dir, by: actor.name } });
  const started = Date.now();
  const r = await runProcess(spec.run, loc.dir, env, stdin, spec.timeout ?? DEFAULT_TIMEOUT);
  const ok = r.code === 0 && !r.timedOut;
  const log = redact(app, `${r.stdout.slice(-3000)}${r.stderr ? `\n--- stderr\n${r.stderr.slice(-3000)}` : ""}${r.timedOut ? `\nthe action took more than ${spec.timeout ?? DEFAULT_TIMEOUT} s and was stopped` : ""}`.trim());
  addLog(loc, { level: ok ? "info" : "error", from: `action:${actionId}`, by: actor.name, text: ok ? `done in ${Date.now() - started} ms` : `failed (exit ${r.code}): ${log.slice(-1500)}` });
  return { id, action: actionId, ok, result: ok ? resultOf(redact(app, r.stdout)) : null, log, files: filesIn(out), dir: out, base: `/api/extension-runs/${id}/`, ms: Date.now() - started };
}
