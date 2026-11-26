/**
 * A file that a person gives to a thread becomes part of its project.
 *
 * A person drops a file into the space, attaches it to a chat message, or
 * gives it from the asset store. The server puts it in the asset manifest of
 * the thread worktree, under assets/<kind>/<name>, links it into place, and
 * commits the manifest with a change record. The agent then finds it with
 * `cograph files`, as any other asset of the project.
 *
 * The folders keep three things apart:
 *   assets/     the files that people supply (references, fonts, images, sound)
 *   docs/       the notes that the agents keep (a style guide, decisions)
 *   artifacts   the files that the threads deliver; these are not in git
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { extname, join } from "node:path";
import type { App, Actor } from "./app.js";
import { git, authorEnv } from "./git.js";
import { readManifest, writeManifest, materialize } from "./store.js";
import { recordChange } from "./changes.js";
import type { ThreadRow } from "./db.js";
import { fileKind, ASSET_FOLDERS } from "../format/filekind.js";
import { importReason } from "../api/imports.js";

/** The folder under assets/ for a file name. */
export function assetFolder(name: string): string {
  return ASSET_FOLDERS[fileKind(name)];
}

export interface Imported {
  path: string;
  /** False when the manifest is changed in the worktree but not committed; the next `cograph change` commits it. */
  committed: boolean;
  /** True when the project already held the same file. */
  existed: boolean;
}

/**
 * Put a file of the asset store into the project of a thread, as a reference.
 * Returns null when the thread has no worktree.
 */
export async function importIntoThread(app: App, t: ThreadRow, hash: string, name: string, actor: Actor): Promise<Imported | null> {
  if (!t.worktree || !existsSync(join(t.worktree, "cograph.json"))) return null;
  const m = readManifest(t.worktree);
  // The same file is in the project already: use its path.
  const same = Object.entries(m.assets).find(([, e]) => e.hash === hash);
  if (same) return { path: same[0], committed: true, existed: true };
  const safe = name.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "") || "file";
  const dir = `assets/${assetFolder(safe)}`;
  const ext = extname(safe), stem = safe.slice(0, safe.length - ext.length);
  let path = `${dir}/${safe}`;
  for (let i = 2; m.assets[path] || occupied(join(t.worktree, path)); i++) path = `${dir}/${stem}-${i}${ext}`;
  m.assets[path] = { hash, kind: "reference", size: app.store.sizeOf(hash) };
  writeManifest(t.worktree, m);
  materialize(t.worktree, app.store);

  // Commit only the manifest, so the other uncommitted files of the agent stay out of the commit.
  // Two limits: an entry that the agent imported and did not commit yet goes into this commit too,
  // and an agent that writes assets.json at the same moment as the read and the write above can lose
  // one of the two entries. Both need the agent and a person to act within the same second.
  const id = randomUUID();
  const reason = importReason(actor.name, name, path);
  const before = (await git(t.worktree, ["rev-parse", "HEAD"])).stdout.trim();
  const blobBefore = await blob(t.worktree);
  const r = await git(t.worktree, ["commit", "-q", "-m", `${reason}\n\nCograph-Change: ${id}`, "--", "assets.json"], authorEnv(actor.name));
  if (r.code !== 0) return { path, committed: false, existed: false };
  const after = (await git(t.worktree, ["rev-parse", "HEAD"])).stdout.trim();
  recordChange(app, t.project_id, t.id, {
    id, kind: "import", reason, script: null, commitBefore: before, commitAfter: after,
    files: [{ path: "assets.json", before: blobBefore, after: await blob(t.worktree) }],
  }, actor);
  return { path, committed: true, existed: false };
}

/** The blob of assets.json at HEAD, or null when HEAD has no assets.json. */
async function blob(root: string): Promise<string | null> {
  const r = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD:assets.json"]);
  return r.code === 0 && r.stdout.trim() ? `git:${r.stdout.trim()}` : null;
}

function occupied(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

/** One line for the agent about an imported file. */
export function importedLine(imp: Imported | null): string {
  if (!imp) return "";
  if (imp.existed) return ` — already in the project as ${imp.path}`;
  return ` — added to the project as ${imp.path}${imp.committed ? "" : " (not committed yet; your next `cograph change` commits it)"}`;
}
