/**
 * `cograph skills`: find, read and list the skills of the library.
 *
 * The library is on the server, not in the project. An agent finds the
 * skills of its request with `find`, and reads each one that it needs with
 * `read`.
 */
import { SkillDoc, SkillList, SkillsFound, type FoundSkill } from "../api/types.js";
import { api, die } from "./api.js";

const USAGE = `usage:
  cograph skills find "<request>" [--app <id>]   at most five skills for the request
  cograph skills read <name>                      print SKILL.md and the list of its files
  cograph skills list [--app <id>]                the catalog of the library
--app takes the ID of an app (com.adobe.PremierePro) or a part of it (premiere).`;

export interface SkillsArgs {
  /** The words after `skills`. */
  words: string[];
  app?: string;
}

function where(s: FoundSkill): string {
  const fleet = s.canRun === null ? "the fleet is not known yet" : s.canRun ? "the fleet can run it now" : "the fleet cannot run it now";
  return `route ${s.routes.join(", ")}, runs on the ${s.runsOn}; ${fleet}`;
}

async function find(a: SkillsArgs): Promise<number> {
  const request = a.words.slice(1).join(" ").trim();
  if (!request) die(USAGE);
  const r = await api("POST", "/api/skills/find", SkillsFound, { request, app: a.app });
  if (r.skills.length === 0) {
    console.log("no skill in the library fits this request. Run `cograph skills list` to see each skill.");
    return 0;
  }
  for (const s of r.skills) console.log(`${s.name}\n  ${s.why}\n  ${where(s)}`);
  console.log(`\nRead a skill before you use it: cograph skills read <name>`);
  return 0;
}

async function read(a: SkillsArgs): Promise<number> {
  const name = a.words[1];
  if (!name) die(USAGE);
  const s = await api("GET", `/api/skills/${encodeURIComponent(name)}`, SkillDoc);
  console.log(s.text.trimEnd());
  console.log(`\n---\nThe files of ${s.name}, in ${s.dir}:`);
  for (const f of s.files) console.log(`  ${f}`);
  return 0;
}

async function list(a: SkillsArgs): Promise<number> {
  const q = a.app ? `?app=${encodeURIComponent(a.app)}` : "";
  const r = await api("GET", `/api/skills${q}`, SkillList);
  if (r.skills.length === 0) console.log(a.app ? `the library has no skill for ${a.app}` : "the library has no skills");
  for (const s of r.skills) {
    console.log(`${s.name}  [${s.routes.join(", ")}; ${s.runsOn}]${s.apps.length ? `  ${s.apps.join(", ")}` : ""}\n  ${s.description}`);
  }
  return 0;
}

export async function cmdSkills(a: SkillsArgs): Promise<number> {
  switch (a.words[0]) {
    case "find": return find(a);
    case "read": return read(a);
    case "list": return list(a);
    default: die(USAGE);
  }
}
