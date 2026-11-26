/**
 * The routes of the change log, the merge queue and the artifacts.
 *
 * An artifact is a file that the thread delivers, in any format that a person
 * asks for: a PSD, an After Effects collect as a zip, p5.js code, a script as
 * text. It can deliver an approved item in a form other than the item itself.
 */
import { rmSync } from "node:fs";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import type { App, Actor } from "../app.js";
import { HttpError } from "../app.js";
import { now, type ApprovalRow, type ArtifactRow, type RenderRow, type ThreadRow } from "../db.js";
import { safeRef } from "../git.js";
import { recordChange, changesForRange, listChanges, type ChangeInput } from "../changes.js";
import { mimeOf } from "../space.js";
import { parseTarget } from "../../format/types.js";
import type { Approved, Artifact, Change, ChangeKind, Merge, Ok } from "../../api/types.js";
import { inProject, isRecord, json, list, optText, person, receiveFile, recordAsset, serveFile, type Body, type Ctx, type Route } from "./common.js";

function isChangeKind(v: unknown): v is ChangeKind {
  return v === "edit" || v === "import" || v === "merge";
}

/** The change record that a body describes. */
function changeInput(b: Body): ChangeInput {
  return {
    id: String(b.id ?? ""), kind: isChangeKind(b.kind) ? b.kind : undefined, reason: String(b.reason ?? ""),
    notes: list(b.notes).map(String), script: optText(b.script) ?? null,
    files: list(b.files).filter(isRecord).map((f) => ({ path: String(f.path), before: optText(f.before) ?? null, after: optText(f.after) ?? null })),
    commitBefore: optText(b.commitBefore) ?? null, commitAfter: optText(b.commitAfter) ?? null,
  };
}

async function changes(c: Ctx): Promise<Change[]> {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const rng = c.url.searchParams.get("range");
  if (rng) {
    const parts = rng.split("..");
    if (parts.length !== 2) throw new HttpError(400, "range must be A..B");
    const [a, b] = parts.map((x) => (x ? safeRef(x) : x));
    const thread = c.url.searchParams.get("thread");
    const root = thread ? app.sourceRoot(pid, thread) : app.project(pid).repo;
    return changesForRange(app, pid, root, a, b || "HEAD");
  }
  return listChanges(app, pid, { threadId: c.url.searchParams.get("thread") ?? undefined });
}

/**
 * The full form of what an artifact delivers. A short render id or thread id
 * must name one row; a board or a target must be in the source of the thread,
 * or of main when there is no thread.
 */
export function resolveOf(app: App, t: Pick<ThreadRow, "project_id"> & { id: string | null }, of: string | null): string | null {
  if (!of) return null;
  const unique = (table: string, kind: string, id: string) => {
    if (!/^[0-9a-f-]{4,36}$/.test(id)) throw new HttpError(400, `"${id}" is not a ${kind} id`);
    const rows = app.db.all<{ id: string }>(`SELECT id FROM ${table} WHERE project_id = ? AND id LIKE ? LIMIT 2`, t.project_id, `${id}%`);
    if (rows.length === 0) throw new HttpError(400, `no ${kind} "${id}" in the project`);
    if (rows.length > 1) throw new HttpError(400, `more than one ${kind} starts with "${id}"; give more of the id`);
    return `${kind}:${rows[0].id}`;
  };
  if (of.startsWith("render:")) return unique("renders", "render", of.slice(7));
  if (of.startsWith("thread:")) return unique("threads", "thread", of.slice(7));
  const { project } = app.source(t.project_id, t.id);
  const where = t.id ? "the source of the thread" : "main";
  if (of.startsWith("board:")) {
    if (!project.boards[of.slice(6)]) throw new HttpError(400, `no board "${of.slice(6)}" in ${where}`);
    return of;
  }
  const target = parseTarget(of);
  if (!target) throw new HttpError(400, `"${of}" is not an item: use render:<id>, board:<id>, thread:<id> or a target`);
  if (target.kind === "shot" && !project.shots[target.id]) throw new HttpError(400, `no shot "${target.id}" in ${where}`);
  if (target.kind === "sequence" && !project.sequences[target.id]) throw new HttpError(400, `no sequence "${target.id}" in ${where}`);
  return of;
}

function artifactRow(app: App, id: string): ArtifactRow {
  const a = app.db.get<ArtifactRow>("SELECT * FROM artifacts WHERE id = ? AND removed = 0", id);
  if (!a) throw new HttpError(404, `no artifact "${id}"`);
  return a;
}

/** A short name for what an artifact or an approval is of: "v3 shot:intro", "board main", a thread title. */
export function ofLabel(app: App, of: string | null): string | null {
  if (!of) return null;
  const [kind, id] = [of.slice(0, of.indexOf(":")), of.slice(of.indexOf(":") + 1)];
  if (kind === "render") {
    const r = app.db.get<Pick<RenderRow, "target" | "version" | "draft">>("SELECT target, version, draft FROM renders WHERE id = ?", id);
    return r ? `${r.draft ? "draft" : `v${r.version}`} ${r.target}` : of;
  }
  if (kind === "board") return `board ${id}`;
  if (kind === "thread") {
    const t = app.db.get<{ title: string }>("SELECT title FROM threads WHERE id = ?", id);
    return t ? `the thread "${t.title}"` : of;
  }
  return of;
}

function artifacts(c: Ctx): Artifact[] {
  const { app } = c.s;
  const pid = c.params[0];
  inProject(app, c.actor, pid);
  const thread = c.url.searchParams.get("thread");
  const rows = thread
    ? app.db.all<ArtifactRow>("SELECT * FROM artifacts WHERE project_id = ? AND thread_id = ? AND removed = 0 ORDER BY created DESC", pid, thread)
    : app.db.all<ArtifactRow>("SELECT * FROM artifacts WHERE project_id = ? AND removed = 0 ORDER BY created DESC", pid);
  return rows.map((a) => ({ ...a, ofLabel: ofLabel(app, a.of) }));
}

/** What a person approved: renders, boards and threads. An artifact can deliver each one. */
function approved(c: Ctx): Approved[] {
  inProject(c.s.app, c.actor, c.params[0]);
  return approvedItems(c.s.app, c.params[0], c.url.searchParams.get("thread"));
}

/** The approvals of people in a project, or in one thread of it, newest first. */
export function approvedItems(app: App, pid: string, thread: string | null): Approved[] {
  const rows = thread
    ? app.db.all<ApprovalRow>("SELECT * FROM approvals WHERE project_id = ? AND thread_id = ? AND decision = 'approve' AND author_kind = 'person' ORDER BY created DESC LIMIT 200", pid, thread)
    : app.db.all<ApprovalRow>("SELECT * FROM approvals WHERE project_id = ? AND decision = 'approve' AND author_kind = 'person' ORDER BY created DESC LIMIT 200", pid);
  return rows.map((a) => {
    const of = a.render_id ? `render:${a.render_id}` : a.board ? `board:${a.board}` : a.thread_id ? `thread:${a.thread_id}` : null;
    return { id: a.id, of, label: ofLabel(app, of), thread_id: a.thread_id, author: a.author, body: a.body, created: a.created };
  });
}

/** The file of an artifact, and what it delivers. */
export interface ArtifactInput {
  projectId: string;
  /** The thread that delivers it, or null for the project agent. */
  threadId: string | null;
  file: string;
  name: string;
  /** The full form, from resolveOf. */
  of: string | null;
  request: string | null;
  note: string | null;
}

/** Put the file of an artifact in the store, and list it. A thread gets an event in its chat. */
export async function recordArtifact(app: App, a: ArtifactInput, actor: Actor): Promise<Artifact> {
  const { hash, size } = await recordAsset(app, a.projectId, a.file, a.name, actor);
  const row: ArtifactRow = {
    id: randomUUID(), project_id: a.projectId, thread_id: a.threadId, name: a.name, hash, size, mime: mimeOf(a.name), of: a.of,
    request: a.request?.slice(0, 2000) || null, note: a.note?.slice(0, 2000) || null,
    author: actor.name, author_kind: actor.kind, created: now(), removed: 0,
  };
  app.db.insert("artifacts", { ...row });
  const label = ofLabel(app, a.of);
  if (a.threadId) app.addItem(a.threadId, "event", actor.name, { text: `${actor.name} delivered the artifact ${a.name}${label ? ` for ${label}` : ""}`, event: "artifact" });
  app.hub.emit({ type: "artifacts", projectId: a.projectId });
  return { ...row, ofLabel: label };
}

/** The body is the file. The agent runs `cograph artifact <file>`. */
async function deliver(c: Ctx): Promise<Artifact> {
  const { app } = c.s;
  const t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  if (c.actor.kind === "agent" && c.actor.threadId !== t.id) throw new HttpError(403, "an agent may deliver artifacts only in its own thread");
  const q = c.url.searchParams;
  const name = basename(q.get("name") ?? "file").slice(0, 200) || "file";
  const of = resolveOf(app, t, q.get("of")?.trim() || null);
  const tmp = await receiveFile(c);
  try {
    return await recordArtifact(app, { projectId: t.project_id, threadId: t.id, file: tmp, name, of, request: q.get("request"), note: q.get("note") }, c.actor);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export const changeRoutes: Route[] = [
  ["GET", "/api/projects/:p/changes", changes],
  ["POST", "/api/projects/:p/changes", async (c): Promise<Change> => {
    const pid = c.params[0];
    inProject(c.s.app, c.actor, pid);
    const b = await json(c);
    const threadId = c.actor.kind === "agent" ? c.actor.threadId! : (optText(b.thread) ?? null);
    return recordChange(c.s.app, pid, threadId, changeInput(b), c.actor);
  }],
  ["GET", "/api/projects/:p/merges", (c): Merge[] => { inProject(c.s.app, c.actor, c.params[0]); return c.s.merges.list(c.params[0]); }],
  ["POST", "/api/merges/:m/retry", async (c): Promise<Ok> => { person(c.actor); await c.s.merges.retry(c.params[0]); return { ok: true }; }],
  ["GET", "/api/projects/:p/artifacts", artifacts],
  ["GET", "/api/projects/:p/approved", approved],
  ["POST", "/api/threads/:t/artifacts", deliver],
  ["GET", "/api/artifacts/:a/file", (c) => {
    const a = artifactRow(c.s.app, c.params[0]);
    inProject(c.s.app, c.actor, a.project_id);
    if (!c.s.app.store.has(a.hash)) throw new HttpError(404, "the file of the artifact is not in the store");
    return serveFile(c.req, c.res, c.s.app.store.pathOf(a.hash), { cache: true, download: a.name, type: a.mime ?? undefined });
  }],
  // The file stays in the asset store; a person removes it there with cleanup.
  ["DELETE", "/api/artifacts/:a", (c): Ok => {
    person(c.actor);
    const a = artifactRow(c.s.app, c.params[0]);
    c.s.app.db.update("artifacts", a.id, { removed: 1 });
    c.s.app.hub.emit({ type: "artifacts", projectId: a.project_id });
    return { ok: true };
  }],
];
