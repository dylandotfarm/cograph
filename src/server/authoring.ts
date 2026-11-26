/**
 * Make a skill in a conversation: `cograph skills new` and
 * `cograph skills promote`.
 *
 * A skill for one project goes in `skills/` of the worktree of the thread,
 * and lands with `cograph change`, as other work. A skill for all projects
 * goes on a branch of the library (library.ts). `skills/` is not
 * `.claude/skills/`: Claude Code lists each skill of `.claude/skills/` in
 * each turn, so that folder keeps only the loop skills.
 */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import type { ThreadRow } from "./db.js";
import { git } from "./git.js";
import { PLACEHOLDER_DESCRIPTION, SkillMeta, isSkillName, readSkill, writeSkeleton } from "../node/catalog.js";
import { checkAnswer } from "../api/check.js";
import { dropChange, openBranch, publicChange, submitChange, type Origin } from "./library.js";
import type { NewSkill } from "../api/types.js";

/** The folder of the project skills that a request sees: the worktree of the thread of an agent, or main of a project that a person names. */
export function projectSkillsDir(app: App, actor: Actor, projectId?: string): string | null {
  if (actor.kind === "agent") {
    const t = app.thread(actor.threadId!);
    return join(existsSync(t.worktree) ? t.worktree : app.project(t.project_id).repo, "skills");
  }
  return projectId ? join(app.project(projectId).repo, "skills") : null;
}

/** The source of a skill from the work of a thread: the thread and the commits of its branch. */
export async function threadSource(t: ThreadRow): Promise<SkillMeta["source"]> {
  const r = await git(t.worktree, ["rev-list", "--reverse", `${t.base}..HEAD`]);
  const commits = r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
  return { kind: "thread", project: t.project_id, thread: t.id, branch: t.branch, commits };
}

function origin(app: App, actor: Actor, projectId: string | null = null): Origin {
  const t = actor.kind === "agent" ? app.thread(actor.threadId!) : null;
  return { actor, threadId: t?.id ?? null, projectId: t?.project_id ?? projectId };
}

/** The meta of a skill folder that readSkill accepted. */
function readMeta(dir: string): SkillMeta {
  const r = checkAnswer(SkillMeta, JSON.parse(readFileSync(join(dir, "skill.json"), "utf8")));
  if (!r.ok) throw new HttpError(400, `skill.json is not correct: ${r.problem}`);
  return r.data;
}

export async function newSkill(app: App, actor: Actor, name: string, scope: "project" | "all", description: string): Promise<NewSkill> {
  if (!isSkillName(name)) throw new HttpError(400, `"${name}" cannot be a skill name: use lower-case letters, digits and "-"`);
  const t = actor.kind === "agent" ? app.thread(actor.threadId!) : null;
  const source = t ? await threadSource(t) : { kind: "person", name: actor.name };
  if (scope === "project") {
    if (!t || !existsSync(t.worktree)) throw new HttpError(400, "a skill for a project is made in a thread: run `cograph skills new` from the agent of the thread");
    const dir = join(t.worktree, "skills", name);
    const existed = existsSync(join(dir, "SKILL.md"));
    if (!existed) writeSkeleton(dir, name, description, source);
    return { name, scope, dir, existed, change: null };
  }
  const { row, existed } = await openBranch(app, name, origin(app, actor), (dir, had) => {
    if (!had) writeSkeleton(dir, name, description, source);
  });
  return { name, scope: "library", dir: row.dir, existed, change: publicChange(row) };
}

/** Copy a project skill to a new branch of the library, with its source, and submit it for approval. */
export async function promoteSkill(app: App, actor: Actor, name: string, projectSkills: string | null, projectId: string | null): Promise<NewSkill> {
  if (!projectSkills) throw new HttpError(400, "name the project of the skill");
  if (!isSkillName(name)) throw new HttpError(400, `"${name}" cannot be a skill name`);
  const from = join(projectSkills, name);
  if (!existsSync(from)) throw new HttpError(404, `the project has no skill "${name}" in skills/`);
  const s = readSkill(from, name, "project");
  if (typeof s === "string") throw new HttpError(400, `the project skill is not correct: ${s}`);
  if (s.description === PLACEHOLDER_DESCRIPTION) throw new HttpError(400, "write the description in the frontmatter of SKILL.md first");
  const o = origin(app, actor, projectId);
  const meta = readMeta(from);
  meta.source = { kind: "project", project: o.projectId, thread: o.threadId, from: meta.source };
  const { row, existed } = await openBranch(app, name, o, (dir) => {
    rmSync(dir, { recursive: true, force: true });
    cpSync(from, dir, { recursive: true });
    writeFileSync(join(dir, "skill.json"), JSON.stringify(meta, null, 2) + "\n");
  });
  let submitted;
  try {
    submitted = await submitChange(app, actor, name, `promote the skill of the project ${o.projectId ?? "?"}`);
  } catch (e) {
    // A failed submit must not leave a draft that holds the skill.
    await dropChange(app, actor, row.id);
    throw e;
  }
  return { name, scope: "library", dir: row.dir, existed, change: publicChange(submitted) };
}
