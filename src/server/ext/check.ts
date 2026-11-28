/**
 * `cograph ext check`: the full check of an extension folder.
 *
 * It reads the manifest, the files that the manifest names, the skills and
 * the theme, and it parses each script with `node --check`, so a syntax
 * error shows here and not in the panel of a person.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { buildCatalog } from "../../node/catalog.js";
import { THEME_TOKENS, type ExtManifest, type ExtProblem } from "../../api/extensions.js";
import type { App } from "../app.js";
import { readExtManifest, type ExtLoc } from "./registry.js";
import { addLog } from "./logs.js";

const INTERPRETERS = new Set(["node", "python3", "python", "bash", "sh", "deno", "bun"]);
const SCRIPT_RE = /\.(js|mjs|cjs)$/;

/** Each file of the folder, relative to it, with no hidden files and no node_modules. */
function filesOf(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

/** The error of `node --check` for one file, or null when the file parses. */
function syntaxError(file: string): Promise<string | null> {
  return new Promise((resolve_) => {
    const p = spawn(process.execPath, ["--check", file], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += String(d); });
    p.on("close", (code) => resolve_(code === 0 ? null : err.trim().split("\n").slice(0, 6).join("\n")));
    p.on("error", (e) => resolve_(e.message));
  });
}

/** The scripts inside the HTML of a panel: the text of each <script> with no src. */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => m[2]).filter((s) => s.trim());
}

async function checkScripts(dir: string, files: string[]): Promise<ExtProblem[]> {
  const problems: ExtProblem[] = [];
  for (const f of files.filter((x) => SCRIPT_RE.test(x))) {
    const e = await syntaxError(join(dir, f));
    if (e) problems.push({ level: "error", file: f, message: e.replace(join(dir, f), f) });
  }
  const tmp = mkdtempSync(join(tmpdir(), "cograph-extcheck-"));
  try {
    for (const f of files.filter((x) => x.endsWith(".html"))) {
      const scripts = inlineScripts(readFileSync(join(dir, f), "utf8"));
      for (const [i, s] of scripts.entries()) {
        const t = join(tmp, `inline-${i}.js`);
        writeFileSync(t, s);
        const e = await syntaxError(t);
        if (e) problems.push({ level: "error", file: f, message: `script ${i + 1} in the page: ${e.replace(t, "")}` });
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return problems;
}

function checkPanels(dir: string, m: ExtManifest): ExtProblem[] {
  const problems: ExtProblem[] = [];
  const ids = new Set<string>();
  for (const p of m.panels ?? []) {
    if (ids.has(p.id)) problems.push({ level: "error", file: "extension.json", message: `two panels have the id "${p.id}"` });
    ids.add(p.id);
    const f = join(dir, p.entry);
    if (isAbsolute(p.entry) || relative(dir, f).startsWith("..")) problems.push({ level: "error", file: "extension.json", message: `the entry of "${p.id}" goes outside the folder` });
    else if (existsSync(f) && !readFileSync(f, "utf8").includes("/ext-sdk/cograph.js")) {
      problems.push({ level: "warning", file: p.entry, message: "the page does not load /ext-sdk/cograph.js, so it gets no context, no API and no theme" });
    }
  }
  return problems;
}

function checkActions(dir: string, m: ExtManifest): ExtProblem[] {
  const problems: ExtProblem[] = [];
  for (const [id, a] of Object.entries(m.actions ?? {})) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) problems.push({ level: "error", file: "extension.json", message: `"${id}" cannot be the id of an action: use lower-case letters, digits and "-"` });
    const [cmd, first] = a.run;
    const script = cmd.startsWith("./") ? cmd : INTERPRETERS.has(cmd) && first && !first.startsWith("-") ? first : null;
    if (script && !existsSync(join(dir, script))) problems.push({ level: "error", file: "extension.json", message: `the action "${id}" runs ${script}, and the folder has no such file` });
  }
  return problems;
}

function checkSkills(dir: string, m: ExtManifest): ExtProblem[] {
  if (!m.skills) return [];
  const d = join(dir, m.skills);
  if (!existsSync(d) || !statSync(d).isDirectory()) return [{ level: "error", file: "extension.json", message: `the folder of the skills, ${m.skills}, is not there` }];
  const c = buildCatalog(d, "extension");
  const problems: ExtProblem[] = c.problems.map((p) => ({ level: "error" as const, file: m.skills!, message: p }));
  if (!c.skills.length && !problems.length) problems.push({ level: "warning", file: m.skills, message: "the folder has no skill" });
  return problems;
}

function checkTheme(m: ExtManifest): ExtProblem[] {
  const known = new Set<string>(THEME_TOKENS);
  return Object.entries(m.theme?.tokens ?? {}).flatMap(([k, v]): ExtProblem[] => {
    if (!known.has(k)) return [{ level: "warning", file: "extension.json", message: `"${k}" is not a token of the client; the known tokens are ${THEME_TOKENS.join(" ")}` }];
    if (!v.trim()) return [{ level: "error", file: "extension.json", message: `the token ${k} has no value` }];
    return [];
  });
}

/** Each problem of the extension in `dir`. The list is empty when the extension is correct. */
export async function checkExt(dir: string, name: string): Promise<ExtProblem[]> {
  const { manifest, problems } = readExtManifest(dir, name);
  if (!manifest) return problems;
  return [
    ...problems, ...checkPanels(dir, manifest), ...checkActions(dir, manifest), ...checkSkills(dir, manifest), ...checkTheme(manifest),
    ...await checkScripts(dir, filesOf(dir)),
  ];
}

/** Check an extension, put its problems in its log, and tell the clients to load its panels again. */
export async function runCheck(app: App, loc: ExtLoc, by: string): Promise<{ ok: boolean; problems: ExtProblem[] }> {
  const problems = await checkExt(loc.dir, loc.name);
  for (const p of problems) addLog(loc, { level: p.level === "error" ? "error" : "warn", from: "check", by, text: `${p.file}: ${p.message}` });
  // A check is the sign that the files changed.
  app.hub.emit({ type: "extensions", projectId: loc.projectId ?? undefined, threadId: loc.threadId, name: loc.name });
  return { ok: !problems.some((p) => p.level === "error"), problems };
}
