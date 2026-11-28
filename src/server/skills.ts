/**
 * The skill library behind `cograph skills`: the catalog, one skill, and the
 * finder.
 *
 * A request sees the skills in `skills/` of its project first, then the
 * library. The finder is a small subagent. It gets the request and the
 * catalog, and it can read the library and the project skills with Read,
 * Glob and Grep. It returns at most five
 * skills. A server with agents off, or a model that fails, matches the words
 * of the request to the catalog instead.
 */
import { query, type CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import * as z from "zod/mini";
import type { App } from "./app.js";
import { HttpError } from "./app.js";
import { findClaude } from "./claude.js";
import { checkAnswer } from "../api/check.js";
import { buildCatalog, skillFiles, type CatalogSkill } from "../node/catalog.js";
import type { FoundSkill, SkillDoc, SkillsFound } from "../api/types.js";
import type { ToolRow } from "../api/inventory.js";
import { canRunOn, fleetToolsOrNull } from "./tools.js";

export const MAX_FOUND = 5;
/** The small model of the titles of threads (title.ts). */
const FINDER_MODEL = "claude-haiku-4-5-20251001";
const FINDER_TURNS = 6;
/** After this time the finder stops, and the word match answers. */
const FINDER_MS = 30_000;

/** The problems of the library that the server log has. The log gets each problem once, not on each request. */
const logged = new Set<string>();

/** The catalog of the library. A skill folder that is not correct is left out, and the server log says why. */
export function catalog(app: App): CatalogSkill[] {
  const c = buildCatalog(app.config.library);
  for (const p of c.problems) {
    if (logged.has(p)) continue;
    logged.add(p);
    console.error(`skill library: ${p}`);
  }
  return c.skills;
}

/**
 * The skills that a request can use: the skills in `skills/` of the project
 * first, then the skills of the extensions that the request sees, then the
 * library. A skill hides a later skill with the same name. `problems` names
 * each project skill folder that is not correct.
 */
export function allSkills(app: App, projectSkills: string | null, extSkills: string[] = []): { skills: CatalogSkill[]; problems: string[] } {
  const own = projectSkills ? buildCatalog(projectSkills, "project") : { skills: [], problems: [] };
  const out = [...own.skills];
  for (const d of extSkills) out.push(...buildCatalog(d, "extension").skills.filter((s) => !out.some((o) => o.name === s.name)));
  const lib = catalog(app).filter((s) => !out.some((o) => o.name === s.name));
  return { skills: [...out, ...lib], problems: own.problems };
}

/** The folder of a skill. */
function skillDir(app: App, s: CatalogSkill, projectSkills: string | null): string {
  if (s.scope === "extension" && s.dir) return s.dir;
  return join(s.scope === "project" && projectSkills ? projectSkills : app.config.library, s.name);
}

/** True when `app` names one of the apps of the skill: the same id, or a part of it, in any case. */
function hasApp(s: CatalogSkill, app: string): boolean {
  const want = app.toLowerCase();
  return s.apps.some((a) => a.toLowerCase().includes(want));
}

export function listSkills(app: App, appId?: string, projectSkills: string | null = null, extSkills: string[] = []): { skills: CatalogSkill[]; problems: string[] } {
  const all = allSkills(app, projectSkills, extSkills);
  return { skills: appId ? all.skills.filter((s) => hasApp(s, appId)) : all.skills, problems: all.problems };
}

export function readSkillDoc(app: App, name: string, projectSkills: string | null = null, extSkills: string[] = []): SkillDoc {
  const s = allSkills(app, projectSkills, extSkills).skills.find((x) => x.name === name);
  if (!s) throw new HttpError(404, `no skill "${name}" in the project or the library. Run \`cograph skills list\`.`);
  const dir = skillDir(app, s, projectSkills);
  return { name, scope: s.scope, dir, text: readFileSync(join(dir, "SKILL.md"), "utf8"), files: skillFiles(dir) };
}

/** A found skill, and whether the apps of the fleet can run it now. `tools` is null when no machine has sent an inventory. */
function found(s: CatalogSkill, why: string, tools: ToolRow[] | null): FoundSkill {
  return { name: s.name, why, scope: s.scope, routes: s.routes, runsOn: s.runsOn, canRun: canRunOn(s, tools) };
}

const STOP = new Set(["the", "and", "for", "with", "this", "that", "from", "into", "make", "write", "use", "can", "you", "please", "file", "files", "some", "want", "need"]);

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
}

function scopeRank(s: CatalogSkill): number {
  return s.scope === "project" ? 0 : s.scope === "extension" ? 1 : 2;
}

/** The skills whose name, description or apps share the most words with the request. */
export function matchWords(skills: CatalogSkill[], request: string, tools: ToolRow[] | null = null): FoundSkill[] {
  const want = words(request);
  return skills
    .map((s) => {
      const have = new Set(words(`${s.name} ${s.description} ${s.apps.join(" ")}`));
      return { s, hits: want.filter((w) => have.has(w)) };
    })
    .filter((x) => x.hits.length > 0)
    // A project skill comes first when two skills match the same number of words.
    .sort((a, b) => b.hits.length - a.hits.length || scopeRank(a.s) - scopeRank(b.s) || a.s.name.localeCompare(b.s.name))
    .slice(0, MAX_FOUND)
    .map((x) => found(x.s, `the request and the skill share the words: ${x.hits.join(", ")}`, tools));
}

const FinderAnswer = z.object({ skills: z.array(z.object({ name: z.string(), why: z.string() })) });

const FINDER_SCHEMA = {
  type: "object",
  properties: {
    skills: {
      type: "array",
      maxItems: MAX_FOUND,
      items: { type: "object", properties: { name: { type: "string" }, why: { type: "string" } }, required: ["name", "why"] },
    },
  },
  required: ["skills"],
};

/** The skills of the answer of the finder that are in the catalog, at most five. Null for an answer of the wrong form. */
export function readFinderAnswer(skills: CatalogSkill[], answer: unknown, tools: ToolRow[] | null = null): FoundSkill[] | null {
  const r = checkAnswer(FinderAnswer, answer);
  if (!r.ok) return null;
  const out: FoundSkill[] = [];
  for (const a of r.data.skills) {
    const s = skills.find((x) => x.name === a.name);
    if (s && !out.some((o) => o.name === s.name)) out.push(found(s, a.why.split("\n")[0].trim(), tools));
  }
  return out.slice(0, MAX_FOUND);
}

/** The apps of the fleet for the finder: one line for each app on each machine, with no plug-ins, so the prompt stays small. */
export function fleetForFinder(tools: ToolRow[] | null): string {
  if (!tools) return "No machine of the fleet has sent an inventory yet, so nobody knows which apps the fleet has.";
  if (!tools.length) return "The fleet has none of the known apps. A skill on the file route still runs on the server.";
  return tools.map((t) => `${t.app} ${t.version ?? "?"}${t.edition ? ` (${t.edition})` : ""} on ${t.machine} (${t.platform}): routes ${t.routes.join(",") || "none"}${t.instances ? `, ${t.instances.free} of ${t.instances.max} instances free` : ""}`).join("\n");
}

export function finderPrompt(skills: CatalogSkill[], request: string, tools: ToolRow[] | null = null, projectSkills: string | null = null): string {
  return [
    "You choose skills from a library for the agent of a motion-graphics work thread.",
    "The request of the agent and the catalog of the library are below. Your working directory is the library: each skill is a folder with SKILL.md, skill.json, scripts/ and tests/. Read a SKILL.md when the catalog does not make clear whether a skill fits.",
    projectSkills
      ? `A skill with the scope "project" belongs to the project of the agent, and its folder is in ${projectSkills}. When a project skill and a library skill fit equally, put the project skill first.`
      : "",
    `Return at most ${MAX_FOUND} skills that the agent needs for this request, the most useful first, with one line on why each one fits. Return no skill that does not fit. Return an empty list when no skill fits.`,
    "",
    `<request>\n${request.slice(0, 4000)}\n</request>`,
    "",
    `<catalog>\n${JSON.stringify(skills)}\n</catalog>`,
    "",
    "The apps of the fleet are below. When two skills fit equally, put first the one that the fleet can run now. Say in the line of a skill when the fleet does not have its app.",
    "",
    `<fleet>\n${fleetForFinder(tools)}\n</fleet>`,
  ].join("\n");
}

/** True when `p`, relative to `root`, is `root` or a path inside it. */
export function isInside(root: string, p: string): boolean {
  const rel = relative(root, resolve(root, p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * True when each path in the input of a tool call is inside the library or
 * inside one of the other folders. A relative path is relative to the
 * library. A call with no path searches the working directory, which is the
 * library.
 */
export function inLibrary(library: string, input: Record<string, unknown>, also: string[] = []): boolean {
  return ["file_path", "path"].every((key) => {
    const p = input[key];
    if (p === undefined) return true;
    if (typeof p !== "string") return false;
    const abs = resolve(library, p);
    return [library, ...also].some((root) => isInside(root, abs));
  });
}

/** Let the finder read the library and the project skills, and nothing else. */
function libraryOnly(library: string, also: string[]): CanUseTool {
  return async (_name, input) => inLibrary(library, input, also)
    ? { behavior: "allow", updatedInput: input }
    : { behavior: "deny", message: "read only the files of the skill library and of the project skills" };
}

/** Ask the finder subagent. Null when it fails, takes too long, or answers in the wrong form. */
async function askFinder(app: App, skills: CatalogSkill[], request: string, tools: ToolRow[] | null, projectSkills: string | null, extSkills: string[]): Promise<FoundSkill[] | null> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), FINDER_MS);
  try {
    const q = query({
      prompt: finderPrompt(skills, request, tools, projectSkills),
      options: {
        model: FINDER_MODEL, maxTurns: FINDER_TURNS, cwd: app.config.library, abortController,
        tools: ["Read", "Glob", "Grep"], canUseTool: libraryOnly(app.config.library, [...(projectSkills ? [projectSkills] : []), ...extSkills]), settingSources: [],
        outputFormat: { type: "json_schema", schema: FINDER_SCHEMA },
        pathToClaudeCodeExecutable: findClaude(app),
      },
    });
    let out: FoundSkill[] | null = null;
    for await (const m of q) {
      if (m.type === "result" && m.subtype === "success") out = readFinderAnswer(skills, m.structured_output, tools);
    }
    return out;
  } catch (e) {
    if (!abortController.signal.aborted) console.error("skill finder:", e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function findSkills(app: App, request: string, appId?: string, projectSkills: string | null = null, extSkills: string[] = []): Promise<SkillsFound> {
  const { skills } = listSkills(app, appId, projectSkills, extSkills);
  if (skills.length === 0) return { skills: [], by: "words" };
  const tools = fleetToolsOrNull(app);
  if (app.config.agents && existsSync(app.config.library)) {
    const picked = await askFinder(app, skills, request, tools, projectSkills, extSkills);
    if (picked) return { skills: picked, by: "model" };
  }
  const matched = matchWords(skills, request, tools);
  // The skills of the app fit a request that names the app, also with no word in common.
  if (matched.length === 0 && appId) return { skills: skills.slice(0, MAX_FOUND).map((s) => found(s, `a skill for ${appId}`, tools)), by: "words" };
  return { skills: matched, by: "words" };
}
