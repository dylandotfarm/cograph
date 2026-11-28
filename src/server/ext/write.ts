/**
 * A person changes a file of a thread from a panel: a timeline editor
 * writes the sequence, a color panel writes the palette. The file goes in
 * the worktree of the thread. With a message, the change is a commit with a
 * change record, in the name of the person, as `cograph change` makes for an
 * agent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { randomUUID } from "node:crypto";
import type { App, Actor } from "../app.js";
import { HttpError } from "../app.js";
import { authorEnv, git, gitOk } from "../git.js";
import { recordChange } from "../changes.js";
import { inside } from "../routes/common.js";
import { secretsIn } from "../secrets.js";
import type { Change } from "../../api/types.js";

const MAX_TEXT = 8 * 1024 * 1024;

/** The change of one file in the index, as a change record names it. */
async function stagedFiles(root: string, rel: string): Promise<{ path: string; before: string | null; after: string | null }[]> {
  // Only the file of the commit: the agent of the thread can have other files in the index.
  const raw = (await git(root, ["diff", "--cached", "--raw", "--no-abbrev", "HEAD", "--", rel])).stdout.trim();
  const zero = /^0+$/;
  return raw.split("\n").filter(Boolean).map((l) => {
    const [meta, ...paths] = l.split("\t");
    const parts = meta.split(" ");
    return { path: paths[paths.length - 1], before: zero.test(parts[2]) ? null : `git:${parts[2]}`, after: zero.test(parts[3]) ? null : `git:${parts[3]}` };
  });
}

/** Write a text file in the worktree of a thread. With a message, commit it and record the change. */
export async function writeThreadFile(app: App, threadId: string, actor: Actor, path: string, text: string, message?: string): Promise<{ path: string; change: Change | null }> {
  const t = app.thread(threadId);
  if (t.state !== "active") throw new HttpError(409, "the thread is not active");
  if (!existsSync(t.worktree)) throw new HttpError(409, "the thread has no worktree");
  if (text.length > MAX_TEXT) throw new HttpError(413, "the text is too large");
  const f = inside(t.worktree, path);
  const rel = relative(t.worktree, f);
  if (!rel || rel.split(/[\\/]/)[0] === ".git") throw new HttpError(400, "a panel cannot write this path");
  mkdirSync(dirname(f), { recursive: true });
  const same = existsSync(f) && readFileSync(f, "utf8") === text;
  if (!same) writeFileSync(f, text);
  if (!message?.trim()) return { path: rel, change: null };
  const leaked = secretsIn(app, text);
  if (leaked.length) throw new HttpError(400, `the file holds the value of the secret ${leaked.join(", ")}: it stays out of git. Read the secret from the environment instead`);
  const before = await gitOk(t.worktree, ["rev-parse", "HEAD"]);
  await gitOk(t.worktree, ["add", "--", rel]);
  const files = await stagedFiles(t.worktree, rel);
  if (!files.length) return { path: rel, change: null };
  const id = randomUUID();
  await gitOk(t.worktree, ["commit", "-q", "-m", `${message.trim()}\n\nCograph-Change: ${id}`, "--", rel], authorEnv(actor.name));
  const after = await gitOk(t.worktree, ["rev-parse", "HEAD"]);
  const change = recordChange(app, t.project_id, t.id, { id, reason: message.trim(), files, commitBefore: before, commitAfter: after }, actor);
  return { path: rel, change };
}
