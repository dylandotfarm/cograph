/**
 * The work of the project agent: what its tools do. Each function is plain,
 * so that a test can call it with no agent session.
 *
 * The project agent acts for the person who wrote the message. It writes to
 * a thread as "project agent". It settles and archives in the name of the
 * person, because a person asked for each of these.
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { HttpError, publicThread, THREAD_KINDS, type Actor, type App } from "./app.js";
import type { MergeRow, ThreadRow } from "./db.js";
import { UNTITLED, nameThread } from "./title.js";
import type { Approved, Artifact, Item, Merging, ThreadKind } from "../api/types.js";
import type { CoreServices } from "./routes/common.js";
import { settleThread } from "./routes/threads.js";
import { listChanges } from "./changes.js";
import { assetExplorer, exportFile, removeUnusedAssets } from "./routes/projects.js";
import { approvedItems, ofLabel, recordArtifact, resolveOf } from "./routes/changes.js";

/** The author of what the project agent writes. A person cannot take the name: it has a space. */
export const PROJECT_AGENT: Actor = { kind: "agent", name: "project agent" };

/** One turn of the project agent: the services, the project, and the person who wrote the message. */
export interface OpsCtx {
  s: CoreServices;
  projectId: string;
  asker: Actor;
}

/** The folder where the project agent writes files. It is not in git, so main stays clean. */
export function scratchDir(app: App, projectId: string): string {
  const d = join(app.projectDir(projectId), "agent");
  mkdirSync(d, { recursive: true });
  return d;
}

/** A thread of the project, from a full id, the start of an id (4 letters or more), or its title. */
export function threadIn(app: App, projectId: string, ref: string): ThreadRow {
  const r = ref.trim();
  const threads = app.threads(projectId);
  const byId = /^[0-9a-f-]{4,36}$/.test(r) ? threads.filter((t) => t.id.startsWith(r)) : [];
  const found = byId.length ? byId : threads.filter((t) => t.title.toLowerCase() === r.toLowerCase());
  if (found.length === 0) throw new HttpError(404, `no thread "${r}" in the project`);
  if (found.length > 1) throw new HttpError(400, `more than one thread matches "${r}"; give more of the id`);
  return found[0];
}

/** A short row for a thread. */
function threadRow(t: ThreadRow) {
  return {
    id: t.id.slice(0, 8), title: t.title, kind: t.kind, state: t.state, status: t.status, branch: t.branch,
    behind: t.behind, created_by: t.created_by, updated: t.updated,
  };
}

/** A short row for each thread. */
export function listThreads(app: App, projectId: string) {
  return app.threads(projectId).map(threadRow);
}

/** One line for an item of a chat. */
function itemLine(it: Item): string {
  const who = it.author ?? "cograph";
  switch (it.kind) {
    case "user": return `${who}: ${it.data.text}`;
    case "assistant": return `${who}: ${it.data.text}`;
    case "tool": return `  ▸ ${it.data.name} ${it.data.summary}`;
    case "result": return `— the turn ended${it.data.ok ? "" : ` with an error: ${it.data.error ?? "?"}`}${it.data.summary ? `: ${it.data.summary}` : ""}`;
    case "event": return `* ${it.data.text}`;
    case "error": return `! ${it.data.text}`;
    case "render": return `* render ${it.data.target}${it.data.draft ? " (draft)" : it.data.version ? ` v${it.data.version}` : ""}: ${it.data.status}${it.data.error ? ` (${it.data.error})` : ""}`;
    case "change": return `* commit: ${it.data.reason}`;
    case "review": return `* review of the render: ${it.data.decision}: ${it.data.summary}`;
  }
}

/** What a thread did: its row, and the last items of its chat as lines. */
export function readThread(app: App, projectId: string, ref: string, last = 40) {
  const t = threadIn(app, projectId, ref);
  const items = app.items(t.id);
  const lines = items.slice(-Math.max(1, Math.min(last, 200))).map((it) => {
    const line = itemLine(it);
    return line.length > 800 ? line.slice(0, 799) + "…" : line;
  });
  return { thread: { ...threadRow(t), id: t.id }, items: items.length, log: lines };
}

/** Write to the agent of a thread, as the project agent. */
export function messageThread(c: OpsCtx, ref: string, text: string) {
  const t = threadIn(c.s.app, c.projectId, ref);
  c.s.app.sendToThread(t.id, `(${c.asker.name} asked the project agent for this.) ${text}`, PROJECT_AGENT);
  return { sent: true, thread: t.id.slice(0, 8) };
}

function isThreadKind(v: unknown): v is ThreadKind {
  return (THREAD_KINDS as unknown[]).includes(v);
}

/** Make a thread for the person, and give its agent the first message. */
export async function makeThread(c: OpsCtx, o: { title?: string; kind?: string; prompt?: string }) {
  const { app } = c.s;
  const title = o.title?.trim() || UNTITLED;
  const t = await app.createThread(c.projectId, { title, kind: isThreadKind(o.kind) ? o.kind : "general" }, c.asker);
  const prompt = o.prompt?.trim();
  if (prompt) {
    if (app.config.agents) app.sendToThread(t.id, prompt, PROJECT_AGENT);
    if (title === UNTITLED) await nameThread(app, t.id, prompt).catch(() => {});
  }
  return publicThread(app.thread(t.id));
}

/** Settle a thread for the person: its branch goes into the merge queue. */
export async function settle(c: OpsCtx, ref: string): Promise<Merging> {
  return settleThread(c.s, threadIn(c.s.app, c.projectId, ref), c.asker, `settled through the project agent`);
}

/** Archive a thread: its agent stops and its worktree goes. The branch stays. */
export async function archive(c: OpsCtx, ref: string) {
  const t = threadIn(c.s.app, c.projectId, ref);
  await c.s.app.archiveThread(t.id);
  c.s.app.addItem(t.id, "event", c.asker.name, { text: `${c.asker.name} archived the thread through the project agent`, event: "archived" });
  return { archived: t.id.slice(0, 8) };
}

/** The merge queue, with the title of each thread and the reason when a branch waits or failed. */
export function mergeQueue(app: App, projectId: string) {
  const title = (id: string | null) => (id ? app.db.get<{ title: string }>("SELECT title FROM threads WHERE id = ?", id)?.title ?? null : null);
  return app.db.all<MergeRow>("SELECT * FROM merges WHERE project_id = ? ORDER BY created DESC LIMIT 50", projectId).map((m) => ({
    id: m.id.slice(0, 8), thread: m.thread_id.slice(0, 8), title: title(m.thread_id), status: m.status, reason: m.message,
    merge_thread: m.merge_thread_id?.slice(0, 8) ?? null, merge_thread_title: title(m.merge_thread_id),
    commit: m.commit_sha?.slice(0, 8) ?? null, approved_by: m.approved_by, created: m.created, updated: m.updated,
  }));
}

/** The change log of the project, or of one thread: who changed the source, why, and which files. The newest is first. */
export function changeLog(app: App, projectId: string, ref?: string, limit = 50) {
  const threadId = ref ? threadIn(app, projectId, ref).id : undefined;
  return listChanges(app, projectId, { threadId, limit: Math.min(Math.max(limit, 1), 200) }).map((ch) => ({
    id: ch.id.slice(0, 8), thread: ch.thread_id?.slice(0, 8) ?? null, kind: ch.kind, author: ch.author, reason: ch.reason,
    notes: ch.note_id ? ch.note_id.split(",").map((x) => x.slice(0, 8)) : [], script: ch.script,
    files: ch.files.map((f) => f.path), commit: ch.commit_after?.slice(0, 8) ?? null, created: ch.created,
  }));
}

/** Queue a merge that failed or conflicted again. */
export async function retryMerge(c: OpsCtx, ref: string) {
  if (!/^[0-9a-f-]{4,36}$/.test(ref.trim())) throw new HttpError(400, `"${ref}" is not a merge id`);
  const rows = c.s.app.db.all<{ id: string }>("SELECT id FROM merges WHERE project_id = ? AND id LIKE ?", c.projectId, `${ref.trim()}%`);
  if (rows.length !== 1) throw new HttpError(rows.length ? 400 : 404, rows.length ? `more than one merge starts with "${ref}"` : `no merge "${ref}" in the project`);
  await c.s.merges.retry(rows[0].id);
  return { queued: rows[0].id.slice(0, 8) };
}

/** The files of the asset store, and the files that nothing uses. */
export async function assets(app: App, projectId: string) {
  const all = await assetExplorer(app, projectId);
  const row = (a: (typeof all)[number]) => ({ hash: a.hash, name: a.name, size: a.size, supplied_by: a.supplied_by, created: a.created, used_by: a.branches.map((b) => `${b.branch}: ${b.path}`) });
  const unused = all.filter((a) => a.branches.length === 0);
  return { files: all.length, unused: unused.map(row), used: all.filter((a) => a.branches.length > 0).map(row), unusedBytes: unused.reduce((n, a) => n + a.size, 0) };
}

/** Remove files that main and each live branch do not use. A file in use stays. */
export async function cleanAssets(c: OpsCtx, hashes: string[]) {
  const removed = await removeUnusedAssets(c.s.app, c.projectId, hashes);
  return { removed, kept: hashes.filter((h) => !removed.includes(h)) };
}

/** What people approved, and the artifacts of the project. */
export function approvedWork(app: App, projectId: string): { approved: Approved[]; artifacts: { name: string; of: string | null; request: string | null; thread: string | null; author: string; created: string }[] } {
  const artifacts = app.db.all<{ name: string; of: string | null; request: string | null; thread_id: string | null; author: string; created: string }>(
    "SELECT name, of, request, thread_id, author, created FROM artifacts WHERE project_id = ? AND removed = 0 ORDER BY created DESC LIMIT 100", projectId);
  return {
    approved: approvedItems(app, projectId, null),
    artifacts: artifacts.map((a) => ({ name: a.name, of: ofLabel(app, a.of), request: a.request, thread: a.thread_id?.slice(0, 8) ?? null, author: a.author, created: a.created })),
  };
}

/** What an export or a file delivers, and why. */
export interface Delivery {
  of?: string;
  request?: string;
  note?: string;
}

/** Make a file with a converter of main (Lottie, OTIO, EDL, or the notes of a render), and deliver it as an artifact of the project. */
export async function exportArtifact(c: OpsCtx, o: { kind: string; target?: string; render?: string } & Delivery): Promise<Artifact> {
  const f = exportFile(c.s, c.projectId, { kind: o.kind, target: o.target ?? null, render: o.render ?? null, thread: null });
  const tmp = join(tmpdir(), `cograph-export-${randomUUID()}`);
  writeFileSync(tmp, f.text);
  try {
    const a = await deliver(c, tmp, f.name, o);
    return f.warnings.length ? { ...a, note: [a.note, `warnings: ${f.warnings.join("; ")}`].filter(Boolean).join("\n") } : a;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Deliver a file that the project agent made in its folder as an artifact of the project. */
export async function deliverFile(c: OpsCtx, path: string, o: Delivery): Promise<Artifact> {
  const dir = scratchDir(c.s.app, c.projectId);
  const file = resolve(dir, path);
  if (relative(dir, file).startsWith("..") || !file.startsWith(dir + sep)) throw new HttpError(400, `deliver only a file in ${dir}`);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, `no file ${file}`);
  return deliver(c, file, basename(file), o);
}

async function deliver(c: OpsCtx, file: string, name: string, o: Delivery): Promise<Artifact> {
  const of = resolveOf(c.s.app, { project_id: c.projectId, id: null }, o.of?.trim() || null);
  return recordArtifact(c.s.app, { projectId: c.projectId, threadId: null, file, name, of, request: o.request ?? null, note: o.note ?? null }, PROJECT_AGENT);
}
