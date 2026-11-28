/**
 * The skill library: a folder of skills, and the catalog of it.
 *
 * Each skill is a folder with SKILL.md (the instructions, with the standard
 * frontmatter), skill.json (what cograph reads), scripts/ and tests/. The
 * catalog is the name, the description, the apps and the routes of each
 * skill. It is small, so the finder subagent can read all of it.
 */
import * as z from "zod/mini";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { checkAnswer } from "../api/check.js";

/** How an agent controls a tool: section 2 of docs/research/creative-tool-control.md. */
export const ROUTES = ["file", "headless", "instance", "computer"] as const;
/** Where a skill runs: on the Linux server, as a headless tool on a worker, or in an app instance on a worker. */
export const RUNS_ON = ["server", "worker", "instance"] as const;

export const SkillMeta = z.object({
  apps: z.array(z.string()),
  routes: z.array(z.enum(ROUTES)),
  runsOn: z.enum(RUNS_ON),
  os: z.array(z.string()),
  appVersions: z.optional(z.string()),
  source: z.looseObject({ kind: z.string() }),
});
export type SkillMeta = z.infer<typeof SkillMeta>;

/** Where a skill is: in `skills/` of a project, in an extension, or in the library for all projects. */
export type SkillScope = "project" | "extension" | "library";

export interface CatalogSkill {
  name: string;
  description: string;
  apps: string[];
  routes: SkillMeta["routes"];
  runsOn: SkillMeta["runsOn"];
  scope: SkillScope;
  /** The folder of a skill of an extension. The other skills are in the folder of their scope. */
  dir?: string;
}

export interface Catalog {
  skills: CatalogSkill[];
  /** A folder that is not a correct skill, and why. The build step fails on each one. */
  problems: string[];
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** True when `name` can be the name of a skill folder. */
export function isSkillName(name: string): boolean {
  return NAME_RE.test(name);
}

/** The description of a new skill before its author writes one. A skill with it cannot go into the library. */
export const PLACEHOLDER_DESCRIPTION = "TODO: one line on what the skill does and when to use it";

/** The fields of the frontmatter of a SKILL.md: one `key: value` on each line. */
export function frontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** One skill of the library, or the text of the problem with it. */
export function readSkill(dir: string, name: string, scope: SkillScope = "library"): CatalogSkill | string {
  const md = join(dir, "SKILL.md"), meta = join(dir, "skill.json");
  if (!existsSync(md)) return `${name}: the folder has no SKILL.md`;
  const fm = frontmatter(readFileSync(md, "utf8"));
  if (fm.name !== name) return `${name}: the name in the frontmatter of SKILL.md must be the name of the folder`;
  if (!fm.description) return `${name}: SKILL.md has no description in its frontmatter`;
  // A skill of an extension drives the extension through cograph, so skill.json is optional for it.
  if (!existsSync(meta) && scope === "extension") return { name, description: fm.description, apps: [], routes: ["file"], runsOn: "server", scope, dir };
  if (!existsSync(meta)) return `${name}: the folder has no skill.json`;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(meta, "utf8"));
  } catch (e) {
    return `${name}: skill.json is not JSON (${e instanceof Error ? e.message : String(e)})`;
  }
  const r = checkAnswer(SkillMeta, raw);
  if (!r.ok) return `${name}: skill.json is not correct: ${r.problem}`;
  return { name, description: fm.description, apps: r.data.apps, routes: r.data.routes, runsOn: r.data.runsOn, scope, ...(scope === "extension" ? { dir } : {}) };
}

/** The catalog of the skills in `dir`, in the order of the names. */
export function buildCatalog(dir: string, scope: SkillScope = "library"): Catalog {
  const out: Catalog = { skills: [], problems: [] };
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const d = join(dir, name);
    if (!statSync(d).isDirectory() || name.startsWith(".")) continue;
    if (!NAME_RE.test(name)) { out.problems.push(`${name}: a skill name has only lower-case letters, digits and "-"`); continue; }
    const s = readSkill(d, name, scope);
    if (typeof s === "string") out.problems.push(s);
    else out.skills.push(s);
  }
  return out;
}

/** Write `catalog.json` in the library. */
export function writeCatalog(dir: string): Catalog {
  const c = buildCatalog(dir);
  const skills = c.skills.map(({ scope: _scope, ...rest }) => rest);
  writeFileSync(join(dir, "catalog.json"), JSON.stringify({ skills }, null, 2) + "\n");
  return c;
}

/** The folders that the test runner makes in a skill: installed packages and caches, not files of the skill. */
const NOT_SKILL = new Set(["node_modules", "__pycache__"]);

/** Each file of a skill, relative to its folder. */
export function skillFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || NOT_SKILL.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

/** The SKILL.md of a new skill. The headings ask for the reasons, not only the steps. */
export function skeletonText(name: string, description: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: ${description.replace(/\s+/g, " ").trim() || PLACEHOLDER_DESCRIPTION}`,
    "---",
    "",
    `# ${name}`,
    "",
    "## When to use it",
    "",
    "## Why it works",
    "",
    "Write the reasons for each choice, and the notes of the person that changed it.",
    "",
    "## Steps",
    "",
    "## Files",
    "",
    "Name each script in scripts/ and its parameters, and the approved render or the reference that shows the result.",
    "",
  ].join("\n");
}

/** Make the folder of a new skill: SKILL.md, skill.json with its source, scripts/ and tests/. */
export function writeSkeleton(dir: string, name: string, description: string, source: SkillMeta["source"]): void {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), skeletonText(name, description));
  const meta: SkillMeta = { apps: [], routes: ["file"], runsOn: "server", os: [], source };
  writeFileSync(join(dir, "skill.json"), JSON.stringify(meta, null, 2) + "\n");
}
