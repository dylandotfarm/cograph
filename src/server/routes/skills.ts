/**
 * The routes of the skill library: the catalog, one skill, and the finder.
 * A person and the agent of a thread can call each one.
 */
import { HttpError } from "../app.js";
import { findSkills, listSkills, readSkillDoc } from "../skills.js";
import type { SkillDoc, SkillList, SkillsFound } from "../../api/types.js";
import { json, type Ctx, type Route } from "./common.js";

function appParam(c: Ctx): string | undefined {
  return c.url.searchParams.get("app")?.trim() || undefined;
}

async function find(c: Ctx): Promise<SkillsFound> {
  const b = await json(c);
  const request = typeof b.request === "string" ? b.request.trim() : "";
  if (!request) throw new HttpError(400, "say what the skill is for: give the request");
  const app = typeof b.app === "string" && b.app.trim() ? b.app.trim() : undefined;
  return findSkills(c.s.app, request, app);
}

export const skillRoutes: Route[] = [
  ["GET", "/api/skills", (c): SkillList => ({ skills: listSkills(c.s.app, appParam(c)) })],
  ["POST", "/api/skills/find", find],
  ["GET", "/api/skills/:name", (c): SkillDoc => readSkillDoc(c.s.app, c.params[0])],
];
