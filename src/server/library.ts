/**
 * Changes to the skill library: one branch of the library repository for
 * each new or changed skill for all projects.
 *
 * The library folder is inside a git repository: the cograph repository, or
 * a repository of its own. A change gets a branch and a worktree in the home
 * of the server. The agent writes the skill there and submits it, and the
 * submit commits it. A person approves it, and then the server merges the
 * branch into the branch that the library repository has checked out.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type LibraryChangeRow } from "./db.js";
import { git, gitOk, authorEnv } from "./git.js";
import { PLACEHOLDER_DESCRIPTION, isSkillName, readSkill } from "../node/catalog.js";
import type { LibraryChange } from "../api/types.js";

interface LibraryRepo {
  /** The top folder of the repository. */
  top: string;
  /** The library folder, relative to `top`. */
  prefix: string;
  /** The branch that the repository has checked out. An approved change merges into it. */
  target: string;
}

export async function libraryRepo(app: App): Promise<LibraryRepo> {
  const lib = app.config.library;
  if (!existsSync(lib)) throw new HttpError(409, `the skill library ${lib} does not exist`);
  const r = await git(lib, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) {
    throw new HttpError(409, `the skill library ${lib} is not in a git repository, so a skill for all projects cannot have a branch. Make a skill for this project instead (--scope project).`);
  }
  const top = r.stdout.trim();
  const prefix = relative(realpathSync(top), realpathSync(lib));
  const target = await gitOk(top, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (target === "HEAD") throw new HttpError(409, `the library repository ${top} has no branch checked out, so a change has no branch to merge into`);
  return { top, prefix, target };
}

export function publicChange(r: LibraryChangeRow): LibraryChange {
  const { worktree: _worktree, target: _target, ...rest } = r;
  return rest;
}

export function libraryChanges(app: App): LibraryChangeRow[] {
  return app.db.all<LibraryChangeRow>("SELECT * FROM library_changes ORDER BY created DESC LIMIT 100");
}

function changeRow(app: App, id: string): LibraryChangeRow {
  const r = app.db.get<LibraryChangeRow>("SELECT * FROM library_changes WHERE id = ?", id);
  if (!r) throw new HttpError(404, "no such library change");
  return r;
}

/** The change that holds a skill now: a draft, or a change that waits for approval. */
function openChange(app: App, skill: string): LibraryChangeRow | undefined {
  return app.db.get<LibraryChangeRow>("SELECT * FROM library_changes WHERE skill = ? AND status IN ('draft', 'submitted')", skill);
}

/** Who makes a change: the agent of a thread, or a person. */
export interface Origin {
  actor: Actor;
  threadId: string | null;
  projectId: string | null;
}

/**
 * Open a branch of the library for one skill. The worktree holds the library
 * as it is now, so a skill that exists is there to change. `fill` writes the
 * folder of the skill; it gets true when the library has the skill already.
 */
export async function openBranch(app: App, skill: string, origin: Origin, fill: (dir: string, existed: boolean) => void): Promise<{ row: LibraryChangeRow; existed: boolean }> {
  if (!isSkillName(skill)) throw new HttpError(400, `"${skill}" cannot be a skill name: use lower-case letters, digits and "-"`);
  const repo = await libraryRepo(app);
  // The check and the insert have no await between them, so two requests for one skill cannot both pass.
  const held = openChange(app, skill);
  if (held) throw new HttpError(409, `the library change ${held.id.slice(0, 8)} holds the skill "${skill}" already (${held.status}). Finish it, or drop it with \`cograph skills drop ${skill}\`.`);
  const id = randomUUID();
  const branch = `skill/${skill}-${id.slice(0, 8)}`;
  const worktree = join(app.config.home, "library", id.slice(0, 8));
  const dir = join(worktree, repo.prefix, skill);
  app.db.insert("library_changes", {
    id, skill, branch, worktree, dir, target: repo.target, status: "draft",
    thread_id: origin.threadId, project_id: origin.projectId, created_by: origin.actor.name, created: now(), updated: now(),
  });
  let existed: boolean;
  try {
    mkdirSync(join(app.config.home, "library"), { recursive: true });
    await gitOk(repo.top, ["worktree", "add", "-q", "-b", branch, worktree, repo.target]);
    existed = existsSync(join(dir, "SKILL.md"));
    fill(dir, existed);
  } catch (e) {
    await removeBranch(repo.top, worktree, branch);
    app.db.run("DELETE FROM library_changes WHERE id = ?", id);
    throw e;
  }
  if (origin.threadId) app.addItem(origin.threadId, "event", origin.actor.name, { text: `${origin.actor.name} opened the library branch ${branch} for the skill "${skill}"`, event: "library-change" });
  return { row: changeRow(app, id), existed };
}

/** Remove the worktree and the branch of a change. Each step may fail when the other is gone already. */
async function removeBranch(top: string, worktree: string, branch: string): Promise<void> {
  await git(top, ["worktree", "remove", "--force", worktree]);
  await git(top, ["worktree", "prune"]);
  await git(top, ["branch", "-D", branch]);
}

/** An agent may change only the drafts of its own thread. A person may change each one. */
function mayChange(row: LibraryChangeRow, actor: Actor) {
  if (actor.kind === "agent" && actor.threadId !== row.thread_id) throw new HttpError(403, `the library change of "${row.skill}" belongs to another thread`);
}

/** Check the skill in the worktree and commit it. A change that is submitted already can be submitted again with more commits. */
export async function submitChange(app: App, actor: Actor, skill: string, why: string): Promise<LibraryChangeRow> {
  const row = openChange(app, skill);
  if (!row) throw new HttpError(404, `no open library change holds "${skill}". Start one with \`cograph skills new ${skill} --scope all\`.`);
  mayChange(row, actor);
  const s = readSkill(row.dir, skill);
  if (typeof s === "string") throw new HttpError(400, `the skill is not correct: ${s}`);
  if (s.description === PLACEHOLDER_DESCRIPTION) throw new HttpError(400, "write the description in the frontmatter of SKILL.md first: one line on what the skill does and when to use it");
  const rel = relative(row.worktree, row.dir);
  await gitOk(row.worktree, ["add", "-A", "--", rel]);
  const staged = (await git(row.worktree, ["diff", "--cached", "--quiet"])).code !== 0;
  if (!staged) throw new HttpError(409, row.status === "draft" ? `the skill "${skill}" has no change to submit` : `the skill "${skill}" has no change since the last submit`);
  const msg = [`Skill "${skill}": ${why}`, "", ...(row.thread_id ? [`Cograph-Thread: ${row.thread_id}`] : [])].join("\n");
  await gitOk(row.worktree, ["commit", "-q", "-m", msg], authorEnv(actor.name));
  app.db.update("library_changes", row.id, { status: "submitted", message: null, updated: now() });
  if (row.thread_id) app.addItem(row.thread_id, "event", actor.name, { text: `${actor.name} submitted the skill "${skill}" for the library. A person approves it with \`cograph skills approve ${skill}\`.`, event: "library-submit" });
  return changeRow(app, row.id);
}

/** A change from the start of its id, or from the name of its skill. */
function findChange(app: App, key: string): LibraryChangeRow {
  const byId = app.db.all<LibraryChangeRow>("SELECT * FROM library_changes WHERE id LIKE ? ORDER BY created DESC", `${key.replace(/[%_]/g, "")}%`);
  const row = (key.length >= 8 && byId.length === 1 ? byId[0] : undefined) ?? openChange(app, key);
  if (!row) throw new HttpError(404, `no open library change for "${key}". Run \`cograph skills changes\`.`);
  return row;
}

/** The approvals and the drops, one at a time, so that two of them never run git in the library checkout together. */
let queue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(f: () => Promise<T>): Promise<T> {
  const next = queue.then(f, f);
  queue = next.catch(() => {});
  return next;
}

/** A person approves a submitted change, and the server merges its branch into the library repository. */
export function approveChange(app: App, actor: Actor, key: string): Promise<LibraryChangeRow> {
  return oneAtATime(() => approveOne(app, actor, key));
}

async function approveOne(app: App, actor: Actor, key: string): Promise<LibraryChangeRow> {
  if (actor.kind !== "person") throw new HttpError(403, "only a person can approve a change to the skill library");
  const row = findChange(app, key);
  if (row.status === "draft") throw new HttpError(409, `the skill "${row.skill}" is a draft: its author has not submitted it`);
  if (row.status === "merged" || row.status === "dropped") throw new HttpError(409, `the change of "${row.skill}" is ${row.status} already`);
  const repo = await libraryRepo(app);
  if (repo.target !== row.target) throw new HttpError(409, `the library repository has ${repo.target} checked out, but the change goes into ${row.target}`);
  const dirty = await gitOk(repo.top, ["status", "--porcelain", "--", repo.prefix || "."]);
  if (dirty) throw new HttpError(409, `the library has changes that nobody committed: ${dirty.split("\n").slice(0, 5).map((l) => l.slice(3)).join(", ")}`);
  const msg = [`Merge the skill "${row.skill}"`, "", `Approved by ${actor.name}.`, ...(row.thread_id ? ["", `Cograph-Thread: ${row.thread_id}`] : [])].join("\n");
  const r = await git(repo.top, ["merge", "--no-ff", "-m", msg, row.branch], authorEnv(actor.name));
  if (r.code !== 0) {
    await git(repo.top, ["merge", "--abort"]);
    const problem = `git merge failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`;
    app.db.update("library_changes", row.id, { message: problem, updated: now() });
    throw new HttpError(409, problem);
  }
  const sha = await gitOk(repo.top, ["rev-parse", "HEAD"]);
  app.db.update("library_changes", row.id, { status: "merged", approved_by: actor.name, commit_sha: sha, message: null, updated: now() });
  await git(repo.top, ["worktree", "remove", "--force", row.worktree]);
  await git(repo.top, ["branch", "-d", row.branch]);
  if (row.thread_id) app.addItem(row.thread_id, "event", actor.name, { text: `${actor.name} approved the skill "${row.skill}", and it merged into the library (${sha.slice(0, 8)})`, event: "library-merged" });
  return changeRow(app, row.id);
}

/**
 * Close a change without a merge: a draft that nobody finishes, a change
 * that a person does not want, or a merge that failed. The worktree and the
 * branch go away, and the skill is free for a new change. A person may drop
 * each change; an agent may drop the changes of its own thread.
 */
export function dropChange(app: App, actor: Actor, key: string): Promise<LibraryChangeRow> {
  return oneAtATime(async () => {
    const row = findChange(app, key);
    mayChange(row, actor);
    if (row.status === "merged" || row.status === "dropped") throw new HttpError(409, `the change of "${row.skill}" is ${row.status} already`);
    const top = await git(row.worktree, ["rev-parse", "--git-common-dir"]);
    const repo = top.code === 0 ? dirname(resolve(row.worktree, top.stdout.trim())) : (await libraryRepo(app)).top;
    await removeBranch(repo, row.worktree, row.branch);
    app.db.update("library_changes", row.id, { status: "dropped", updated: now() });
    if (row.thread_id) app.addItem(row.thread_id, "event", actor.name, { text: `${actor.name} dropped the library change of the skill "${row.skill}"`, event: "library-dropped" });
    return changeRow(app, row.id);
  });
}
