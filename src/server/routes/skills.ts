/**
 * The routes of the skills: the catalog, one skill, the finder, the scout,
 * a new skill, and the changes to the library. A person and the agent of a
 * thread can call each one, but only a person approves a library change.
 * An agent may drop only the library changes of its own thread.
 *
 * An agent sees the skills in `skills/` of its worktree first. A person sees
 * them in main of the project that `?project=` names.
 */
import { HttpError } from "../app.js";
import { findSkills, listSkills, readSkillDoc } from "../skills.js";
import { newSkill, projectSkillsDir, promoteSkill } from "../authoring.js";
import { approveChange, dropChange, libraryChanges, publicChange, submitChange } from "../library.js";
import { scout } from "../scout.js";
import type { LibraryChange, NewSkill, ScoutFound, SkillDoc, SkillList, SkillsFound } from "../../api/types.js";
import { inProject, json, optText, type Ctx, type Route } from "./common.js";
import { extSkillDirs } from "../ext/registry.js";

function appParam(c: Ctx): string | undefined {
  return c.url.searchParams.get("app")?.trim() || undefined;
}

/** The project that a person names with `?project=`, or the project of the thread of an agent. */
function projectParam(c: Ctx): string | null {
  if (c.actor.kind === "agent") return c.s.app.thread(c.actor.threadId!).project_id;
  const p = c.url.searchParams.get("project")?.trim();
  if (!p) return null;
  inProject(c.s.app, c.actor, p);
  return p;
}

function skillsDir(c: Ctx): string | null {
  return projectSkillsDir(c.s.app, c.actor, projectParam(c) ?? undefined);
}

/** The folders of the skills of the extensions that the actor sees. */
function extDirs(c: Ctx): string[] {
  return extSkillDirs(c.s.app, c.actor, projectParam(c));
}

function requestText(b: Record<string, unknown>): string {
  const request = typeof b.request === "string" ? b.request.trim() : "";
  if (!request) throw new HttpError(400, "say what the skill is for: give the request");
  return request;
}

async function find(c: Ctx): Promise<SkillsFound> {
  const b = await json(c);
  const request = requestText(b);
  const app = typeof b.app === "string" && b.app.trim() ? b.app.trim() : undefined;
  return findSkills(c.s.app, request, app, skillsDir(c), extDirs(c));
}

async function create(c: Ctx): Promise<NewSkill> {
  const b = await json(c);
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (b.scope !== "project" && b.scope !== "all") throw new HttpError(400, "say the scope of the skill: project (this project) or all (all projects)");
  return newSkill(c.s.app, c.actor, name, b.scope, optText(b.description) ?? "");
}

async function promote(c: Ctx): Promise<NewSkill> {
  return promoteSkill(c.s.app, c.actor, c.params[0], skillsDir(c), projectParam(c));
}

async function submit(c: Ctx): Promise<LibraryChange> {
  const why = optText((await json(c)).message);
  if (!why) throw new HttpError(400, "say why: give a message");
  return publicChange(await submitChange(c.s.app, c.actor, c.params[0], why));
}

export const skillRoutes: Route[] = [
  ["GET", "/api/skills", (c): SkillList => listSkills(c.s.app, appParam(c), skillsDir(c), extDirs(c))],
  ["POST", "/api/skills/find", find],
  ["POST", "/api/skills/scout", async (c): Promise<ScoutFound> => scout(c.s.app, requestText(await json(c)))],
  ["POST", "/api/skills/new", create],
  ["GET", "/api/skills/:name", (c): SkillDoc => readSkillDoc(c.s.app, c.params[0], skillsDir(c), extDirs(c))],
  ["POST", "/api/skills/:name/promote", promote],
  ["POST", "/api/skills/:name/submit", submit],
  ["GET", "/api/library/changes", (c): LibraryChange[] => libraryChanges(c.s.app).map(publicChange)],
  ["POST", "/api/library/changes/:id/drop", async (c): Promise<LibraryChange> => publicChange(await dropChange(c.s.app, c.actor, c.params[0]))],
  ["POST", "/api/library/changes/:id/approve", async (c): Promise<LibraryChange> => publicChange(await approveChange(c.s.app, c.actor, c.params[0]))],
];
