/**
 * `cograph skills`: find, read and list the skills, make a new skill, and
 * move a skill into the library.
 *
 * The library is on the server. The skills of one project are in `skills/`
 * of the project. An agent finds the skills of its request with `find`, and
 * reads each one that it needs with `read`. Both commands see the project
 * skills first.
 */
import * as z from "zod/mini";
import { LibraryChange, NewSkill, ScoutFound, SkillDoc, SkillList, SkillsFound, type FoundSkill } from "../api/types.js";
import { api, die } from "./api.js";

const USAGE = `usage:
  cograph skills find "<request>" [--app <id>]   at most five skills for the request
  cograph skills read <name>                      print SKILL.md and the list of its files
  cograph skills list [--app <id>]                the skills of the project, then the library
  cograph skills new <name> --scope project|all [--description "<one line>"]
                                                  make the folder of a new skill
  cograph skills submit <name> -m "<why>"         commit a skill for all projects, for a person to approve
  cograph skills promote <name>                   copy a project skill to a new branch of the library
  cograph skills changes                          the changes to the library, and their state
  cograph skills approve <name>                   (a person) merge a submitted skill into the library
  cograph skills drop <name>                      close a library change with no merge, and delete its branch
  cograph skills scout "<what the skill does>"    find public skills and scripts: URLs, licenses and notes
--app takes the ID of an app (com.adobe.PremierePro) or a part of it (premiere).
A person names a project with --project <id> for list, read, find and promote.`;

export interface SkillsArgs {
  /** The words after `skills`. */
  words: string[];
  app?: string;
  scope?: string;
  description?: string;
  message?: string;
  project?: string;
}

function where(s: FoundSkill): string {
  const fleet = s.canRun === null ? "the fleet is not known yet" : s.canRun ? "the fleet can run it now" : "the fleet cannot run it now";
  return `${s.scope === "project" ? "a skill of this project; " : ""}route ${s.routes.join(", ")}, runs on the ${s.runsOn}; ${fleet}`;
}

/** The query string of the project and the app. */
function query(a: SkillsArgs, withApp = false): string {
  const q = new URLSearchParams();
  if (a.project) q.set("project", a.project);
  if (withApp && a.app) q.set("app", a.app);
  const s = q.toString();
  return s ? `?${s}` : "";
}

async function find(a: SkillsArgs): Promise<number> {
  const request = a.words.slice(1).join(" ").trim();
  if (!request) die(USAGE);
  const r = await api("POST", `/api/skills/find${query(a)}`, SkillsFound, { request, app: a.app });
  if (r.skills.length === 0) {
    console.log("no skill in the project or the library fits this request. Run `cograph skills list` to see each skill.");
    return 0;
  }
  for (const s of r.skills) console.log(`${s.name}\n  ${s.why}\n  ${where(s)}`);
  console.log(`\nRead a skill before you use it: cograph skills read <name>`);
  return 0;
}

async function read(a: SkillsArgs): Promise<number> {
  const name = a.words[1];
  if (!name) die(USAGE);
  const s = await api("GET", `/api/skills/${encodeURIComponent(name)}${query(a)}`, SkillDoc);
  console.log(s.text.trimEnd());
  console.log(`\n---\nThe files of ${s.name} (${s.scope === "project" ? "a skill of this project" : "the library"}), in ${s.dir}:`);
  for (const f of s.files) console.log(`  ${f}`);
  return 0;
}

async function list(a: SkillsArgs): Promise<number> {
  const r = await api("GET", `/api/skills${query(a, true)}`, SkillList);
  if (r.skills.length === 0) console.log(a.app ? `no skill for ${a.app}` : "no skills");
  for (const s of r.skills) {
    const scope = s.scope === "project" ? "project; " : "";
    console.log(`${s.name}  [${scope}${s.routes.join(", ")}; ${s.runsOn}]${s.apps.length ? `  ${s.apps.join(", ")}` : ""}\n  ${s.description}`);
  }
  for (const p of r.problems) console.log(`not a correct skill: ${p}`);
  return r.problems.length ? 1 : 0;
}

async function create(a: SkillsArgs): Promise<number> {
  const name = a.words[1];
  if (!name) die(USAGE);
  if (a.scope !== "project" && a.scope !== "all") die("say the scope: --scope project (this project) or --scope all (all projects). Ask the person when the request does not say it.");
  const r = await api("POST", "/api/skills/new", NewSkill, { name, scope: a.scope, description: a.description });
  console.log(r.existed ? `the skill ${name} exists already. Change it in:\n  ${r.dir}` : `wrote the skill ${name} in:\n  ${r.dir}`);
  if (r.change) {
    console.log(`It is on the library branch ${r.change.branch}. Write the skill there, then run:\n  cograph skills submit ${name} -m "<why>"`);
  } else {
    console.log(`Write the skill, then commit it with the rest of the work:\n  cograph change -m "<why>"`);
  }
  return 0;
}

function printChange(c: LibraryChange) {
  const by = c.approved_by ? `, approved by ${c.approved_by}` : "";
  console.log(`${c.id.slice(0, 8)}  ${c.skill}  ${c.status}${by}  ${c.branch}${c.message ? `\n  ${c.message}` : ""}`);
}

async function submit(a: SkillsArgs): Promise<number> {
  const name = a.words[1];
  if (!name || !a.message) die(USAGE);
  const c = await api("POST", `/api/skills/${encodeURIComponent(name)}/submit`, LibraryChange, { message: a.message });
  printChange(c);
  console.log(`A person approves it with: cograph skills approve ${name}`);
  return 0;
}

async function promote(a: SkillsArgs): Promise<number> {
  const name = a.words[1];
  if (!name) die(USAGE);
  const r = await api("POST", `/api/skills/${encodeURIComponent(name)}/promote${query(a)}`, NewSkill, {});
  if (r.change) printChange(r.change);
  console.log(`A person approves it with: cograph skills approve ${name}`);
  return 0;
}

async function changes(): Promise<number> {
  const r = await api("GET", "/api/library/changes", z.array(LibraryChange));
  if (r.length === 0) console.log("no changes to the library");
  r.forEach(printChange);
  return 0;
}

async function approve(a: SkillsArgs): Promise<number> {
  const key = a.words[1];
  if (!key) die(USAGE);
  printChange(await api("POST", `/api/library/changes/${encodeURIComponent(key)}/approve`, LibraryChange, {}));
  return 0;
}

async function drop(a: SkillsArgs): Promise<number> {
  const key = a.words[1];
  if (!key) die(USAGE);
  printChange(await api("POST", `/api/library/changes/${encodeURIComponent(key)}/drop`, LibraryChange, {}));
  return 0;
}

async function scout(a: SkillsArgs): Promise<number> {
  const request = a.words.slice(1).join(" ").trim();
  if (!request) die(USAGE);
  const r = await api("POST", "/api/skills/scout", ScoutFound, { request });
  if (r.sources.length === 0) console.log("the scout found no public source for this skill.");
  for (const s of r.sources) console.log(`${s.url}\n  license: ${s.license}\n  ${s.note}`);
  console.log(`\nThe notes of the scout are in ${r.scratch}. Read a source before you use it, and name it in \`source\` of skill.json.`);
  return 0;
}

export async function cmdSkills(a: SkillsArgs): Promise<number> {
  switch (a.words[0]) {
    case "find": return find(a);
    case "read": return read(a);
    case "list": return list(a);
    case "new": return create(a);
    case "submit": return submit(a);
    case "promote": return promote(a);
    case "changes": return changes();
    case "approve": return approve(a);
    case "drop": return drop(a);
    case "scout": return scout(a);
    default: die(USAGE);
  }
}
