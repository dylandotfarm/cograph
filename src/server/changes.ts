/**
 * The change log. Each record says who changed the source, why, which note
 * the change answers, the script that ran, and the files before and after by
 * hash. Each commit carries a `Cograph-Change:` trailer that names its record.
 * Records never change, so the logs of two branches merge as a plain union.
 */
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type ChangeRow } from "./db.js";
import type { Change, ChangeFile, ChangeKind } from "../api/types.js";
import { git, safeRef } from "./git.js";
import { scheduleImportsSummary } from "./summary.js";
import { recountBehind } from "./behind.js";

export interface ChangeInput {
  id: string;
  kind?: ChangeKind;
  reason: string;
  notes?: string[];
  script?: string | null;
  files: ChangeFile[];
  commitBefore?: string | null;
  commitAfter?: string | null;
}

export function publicChange(c: ChangeRow): Change {
  return { ...c, files: JSON.parse(c.files ?? "[]") };
}

export function recordChange(app: App, projectId: string, threadId: string | null, input: ChangeInput, actor: Actor): Change {
  if (!/^[0-9a-f-]{8,36}$/.test(input.id)) throw new HttpError(400, "a change ID must be a UUID");
  if (!input.reason?.trim()) throw new HttpError(400, "a change needs a reason");
  if (app.db.get("SELECT id FROM changes WHERE id = ?", input.id)) throw new HttpError(409, "the change exists; records never change");
  const notes = input.notes ?? [];
  const noteIds: string[] = [];
  for (const n of notes) {
    if (!/^[0-9a-f-]{8,36}$/.test(n)) throw new HttpError(400, `"${n}" is not a note ID: give eight or more hex digits`);
    const rows = app.db.all<{ id: string }>("SELECT id FROM notes WHERE project_id = ? AND id LIKE ? LIMIT 2", projectId, `${n}%`);
    if (rows.length !== 1) throw new HttpError(rows.length ? 409 : 404, rows.length ? `"${n}" names more than one note` : `no note "${n}" in the project`);
    noteIds.push(rows[0].id);
  }
  app.db.insert("changes", {
    id: input.id, project_id: projectId, thread_id: threadId, kind: input.kind ?? "edit", author: actor.name,
    reason: input.reason.slice(0, 2000), note_id: noteIds.join(",") || null, script: input.script ?? null,
    files: JSON.stringify(input.files ?? []), commit_before: input.commitBefore ?? null, commit_after: input.commitAfter ?? null, created: now(),
  });
  for (const id of noteIds) {
    app.db.update("notes", id, { status: "addressed" });
    app.hub.emit({ type: "note", projectId, threadId: threadId ?? undefined });
  }
  if (threadId) {
    app.addItem(threadId, "change", actor.name, {
      changeId: input.id, reason: input.reason, notes: noteIds, files: (input.files ?? []).map((f) => f.path), commit: input.commitAfter ?? null, kind: input.kind ?? "edit",
    });
    if (input.kind === "import") scheduleImportsSummary(app, threadId);
  }
  app.hub.emit({ type: "change", projectId, threadId: threadId ?? undefined });
  recountBehind(app, projectId);
  return publicChange(app.db.get<ChangeRow>("SELECT * FROM changes WHERE id = ?", input.id)!);
}

/** The change records of the commits in base..head, oldest first. */
export async function changesForRange(app: App, projectId: string, repo: string, base: string, head: string): Promise<Change[]> {
  const r = await git(repo, ["log", "--reverse", "--format=%(trailers:key=Cograph-Change,valueonly,separator=%x2C)", "--end-of-options", `${safeRef(base)}..${safeRef(head)}`]);
  const ids = r.stdout.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return [];
  const rows = app.db.all<ChangeRow>(`SELECT * FROM changes WHERE project_id = ? AND id IN (${ids.map(() => "?").join(",")})`, projectId, ...ids);
  const order = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).map(publicChange);
}

export function listChanges(app: App, projectId: string, opts: { threadId?: string; limit?: number } = {}): Change[] {
  const rows = opts.threadId
    ? app.db.all<ChangeRow>("SELECT * FROM changes WHERE project_id = ? AND thread_id = ? ORDER BY created DESC LIMIT ?", projectId, opts.threadId, opts.limit ?? 200)
    : app.db.all<ChangeRow>("SELECT * FROM changes WHERE project_id = ? ORDER BY created DESC LIMIT ?", projectId, opts.limit ?? 200);
  return rows.map(publicChange);
}
