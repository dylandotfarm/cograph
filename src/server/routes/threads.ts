/**
 * The routes of threads: make one, read it and its timeline, settle or
 * approve it, give it a file, and bring main into it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { HttpError, THREAD_KINDS, publicThread, type Actor } from "../app.js";
import { now, type ThreadRow } from "../db.js";
import { git } from "../git.js";
import { countBehind } from "../behind.js";
import { materialize } from "../store.js";
import { importIntoThread, importedLine } from "../intake.js";
import { UNTITLED, nameThread } from "../title.js";
import type { Item, Merging, Ok, Thread, ThreadDetail, ThreadDiff, ThreadKind, ThreadWait } from "../../api/types.js";
import { inProject, isRecord, json, MIME, optString, optText, person, type Ctx, type Route, type Services } from "./common.js";
import { sendMessage } from "./messages.js";
import { waitInThread } from "../wake.js";
import { publicRender, renderRow } from "../renders.js";

function isThreadKind(v: unknown): v is ThreadKind {
  return (THREAD_KINDS as unknown[]).includes(v);
}

async function createThread(c: Ctx): Promise<Thread> {
  const { app } = c.s;
  person(c.actor);
  const b = await json(c);
  const kind: ThreadKind = isThreadKind(b.kind) ? b.kind : "general";
  // A thread may start empty; the first message names it.
  const title = String(b.title ?? "").trim() || UNTITLED;
  const meta = isRecord(b.meta) ? b.meta : undefined;
  const t = await app.createThread(c.params[0], { title, kind, base: optString(b.base), target: optText(b.target) ?? null, meta }, c.actor);
  if (b.prompt && String(b.prompt).trim()) {
    app.sendToThread(t.id, String(b.prompt), c.actor);
    if (title === UNTITLED) nameThread(app, t.id, String(b.prompt)).catch(() => {});
  }
  return publicThread(app.thread(t.id));
}

/** Settle a thread: the person is done with it, and its branch goes into the merge queue. */
async function settle(c: Ctx): Promise<Merging> {
  person(c.actor);
  const t = c.s.app.thread(c.params[0]);
  inProject(c.s.app, c.actor, t.project_id);
  return settleThread(c.s, t, c.actor, optText((await json(c)).body));
}

/** Settle a thread for a person: an approval, an event in its chat, and its branch in the merge queue. */
export async function settleThread(s: Pick<Services, "app" | "agents" | "merges">, t: ThreadRow, actor: Actor, body?: string): Promise<Merging> {
  const { app } = s;
  if (t.state === "merged" || t.state === "archived") throw new HttpError(409, `the thread is ${t.state === "merged" ? "settled" : "archived"}`);
  app.db.insert("approvals", { id: randomUUID(), project_id: t.project_id, thread_id: t.id, decision: "approve", author: actor.name, author_kind: "person", body: body ?? "settled", created: now() });
  app.addItem(t.id, "event", actor.name, { text: `${actor.name} settled the thread; its branch goes into the merge queue`, event: "settled" });
  app.updateThread(t.id, { state: "approved" });
  await s.agents?.interrupt(t.id);
  return { merge: await s.merges.enqueue(t, null, actor) };
}

async function approve(c: Ctx): Promise<Merging> {
  const { app } = c.s;
  person(c.actor);
  const t = app.thread(c.params[0]);
  const body = optText((await json(c)).body);
  app.db.insert("approvals", { id: randomUUID(), project_id: t.project_id, thread_id: t.id, decision: "approve", author: c.actor.name, author_kind: "person", body: body ?? null, created: now() });
  app.addItem(t.id, "event", c.actor.name, { text: `${c.actor.name} approved the thread${body ? `: ${body}` : ""}`, event: "approved" });
  app.updateThread(t.id, { state: "approved" });
  return { merge: await c.s.merges.enqueue(t, null, c.actor) };
}

async function diff(c: Ctx): Promise<ThreadDiff> {
  const { app } = c.s;
  const t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  const root = existsSync(t.worktree) ? t.worktree : app.project(t.project_id).repo;
  const head = existsSync(t.worktree) ? "HEAD" : t.branch;
  const stat = (await git(root, ["diff", "--stat", `${t.base}..${head}`])).stdout;
  const patch = (await git(root, ["diff", `${t.base}..${head}`])).stdout;
  const dirty = existsSync(t.worktree) ? (await git(t.worktree, ["status", "--short"])).stdout : "";
  const log = (await git(root, ["log", "--format=%h%x09%an%x09%s", `${t.base}..${head}`])).stdout;
  return { stat, patch: patch.slice(0, 400_000), dirty, log };
}

/** A person gives a file of the store to a thread: it goes into the thread file store, and the agent hears about it. */
async function giveAsset(c: Ctx): Promise<{ path: string }> {
  const { app } = c.s;
  person(c.actor);
  const t = app.thread(c.params[0]);
  const b = await json(c);
  const hash = String(b.hash ?? "");
  if (!app.store.has(hash)) throw new HttpError(404, "no such asset in the store");
  const name = basename(String(b.name ?? "asset")).replace(/[^A-Za-z0-9._-]/g, "_");
  const imp = await importIntoThread(app, t, hash, name, c.actor);
  let where: string, image: string;
  if (imp) {
    where = `It is part of the project${importedLine(imp)}.`;
    image = join(t.worktree, imp.path);
  } else {
    const dest = join(app.threadFilesDir(t.id), name);
    writeFileSync(dest, readFileSync(app.store.pathOf(hash)));
    where = `It is at ${relative(t.worktree, dest)}. Bring it into the project with \`cograph import\`.`;
    image = dest;
  }
  const note = b.text ? `${String(b.text).trim()}\n\n` : "";
  app.sendToThread(t.id, `${note}${c.actor.name} supplied the file ${name} (${hash.slice(0, 19)}…). ${where} Use it where the message asks.`, c.actor,
    /\.(png|jpe?g|webp|gif)$/i.test(name) ? [{ path: image, mime: MIME[extname(name).toLowerCase()] }] : undefined);
  return { path: imp?.path ?? relative(t.worktree, image) };
}

async function rename(c: Ctx): Promise<Thread> {
  const { app } = c.s;
  person(c.actor);
  const t = app.thread(c.params[0]);
  const b = await json(c);
  const title = String(b.title ?? "").trim().slice(0, 120);
  if (!title) throw new HttpError(400, "a title is needed");
  app.updateThread(t.id, { title });
  return publicThread(app.thread(t.id));
}

/** The agent of a thread asks a person a question. The thread shows "question" until a person answers. */
async function ask(c: Ctx): Promise<Ok> {
  const { app } = c.s;
  const t = app.thread(c.params[0]);
  if (c.actor.kind !== "agent" || c.actor.threadId !== t.id) throw new HttpError(403, "only the agent of this thread can ask its question");
  const question = optText((await json(c)).question);
  if (!question) throw new HttpError(400, "a question is needed");
  app.addItem(t.id, "event", "agent", { text: `the agent asks: ${question}`, event: "question" });
  if (t.status === "running") app.asked.add(t.id);
  else app.updateThread(t.id, { status: "question" });
  return { ok: true };
}

/** A render that ended: it waits for nothing more. */
const ENDED = ["done", "failed", "cancelled"];

/** The wait of the agent of a thread: `cograph wait`. A message to the thread ends it, so the agent can read the message. */
async function wait(c: Ctx): Promise<ThreadWait> {
  const { app } = c.s;
  const t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  const renderId = c.url.searchParams.get("render");
  const r0 = renderId ? renderRow(app, renderId) : null;
  if (r0 && r0.project_id !== t.project_id) throw new HttpError(404, "the render is not in the project of this thread");
  if (r0 && ENDED.includes(r0.status)) return { reason: "done", render: publicRender(r0) };
  const reason = await waitInThread(app, c.req, {
    threadId: t.id,
    ms: Number(c.url.searchParams.get("ms") ?? 0) || 0,
    waiting: c.s.agents?.queueLength(t.id) ?? 0,
    done: (e) => !!renderId && e.type === "render" && e.render?.id === renderId && ENDED.includes(renderRow(app, renderId).status),
  });
  return { reason, render: renderId ? publicRender(renderRow(app, renderId)) : null };
}

export const threadRoutes: Route[] = [
  ["GET", "/api/projects/:p/threads", (c): Thread[] => { inProject(c.s.app, c.actor, c.params[0]); return c.s.app.threads(c.params[0]).map(publicThread); }],
  ["POST", "/api/projects/:p/threads", createThread],
  ["GET", "/api/threads/:t", (c): ThreadDetail => {
    const t = c.s.app.thread(c.params[0]);
    inProject(c.s.app, c.actor, t.project_id);
    return { ...publicThread(t), queue: c.s.agents?.queueLength(t.id) ?? 0 };
  }],
  ["GET", "/api/threads/:t/items", (c): Item[] => {
    const t = c.s.app.thread(c.params[0]);
    inProject(c.s.app, c.actor, t.project_id);
    return c.s.app.items(t.id, Number(c.url.searchParams.get("after") ?? 0));
  }],
  ["POST", "/api/threads/:t/messages", sendMessage],
  ["POST", "/api/threads/:t/interrupt", async (c): Promise<Ok> => { person(c.actor); await c.s.agents?.interrupt(c.params[0]); return { ok: true }; }],
  ["POST", "/api/threads/:t/archive", async (c): Promise<Ok> => { person(c.actor); await c.s.app.archiveThread(c.params[0]); return { ok: true }; }],
  ["POST", "/api/threads/:t/settle", settle],
  ["POST", "/api/threads/:t/approve", approve],
  ["GET", "/api/threads/:t/diff", diff],
  // Put the files of the manifest into the worktree, after an import.
  ["POST", "/api/threads/:t/materialize", (c) => {
    const t = c.s.app.thread(c.params[0]);
    inProject(c.s.app, c.actor, t.project_id);
    return materialize(t.worktree, c.s.app.store);
  }],
  ["POST", "/api/threads/:t/give-asset", giveAsset],
  // Merge main into the thread branch, so the thread sees work that merged since it started.
  ["POST", "/api/threads/:t/sync", async (c): Promise<{ ok: boolean; output: string }> => {
    const t = c.s.app.thread(c.params[0]);
    inProject(c.s.app, c.actor, t.project_id);
    const r = await git(t.worktree, ["merge", "--no-edit", "main"]);
    await countBehind(c.s.app, t.project_id);
    if (r.code !== 0) return { ok: false, output: (r.stdout + r.stderr).trim() };
    return { ok: true, output: r.stdout.trim() };
  }],
  ["POST", "/api/threads/:t/rename", rename],
  ["POST", "/api/threads/:t/ask", ask],
  ["GET", "/api/threads/:t/wait", wait],
];
