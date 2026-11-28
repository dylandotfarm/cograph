/**
 * The routes of the space of a thread: its cards, the file of a card, and
 * the feedback that goes from the space to the agent.
 */
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { HttpError } from "../app.js";
import type { SpaceItemRow, ThreadRow } from "../db.js";
import { publicRender, renderRow } from "../renders.js";
import { ITEM_KINDS, publicItem } from "../space.js";
import { importIntoThread } from "../intake.js";
import { thumbnail } from "../thumbs.js";
import type { FeedbackSent, Ok, Render, SpaceCard, SpaceItem, SpaceItemKind, SpaceItemMeta } from "../../api/types.js";
import { inProject, isRecord, json, optString, optText, person, receiveFile, recordAsset, serveFile, type Ctx, type Route } from "./common.js";

function isItemKind(v: unknown): v is SpaceItemKind {
  return (ITEM_KINDS as unknown[]).includes(v);
}

/** A person of the project, or the agent of this thread. */
function threadActor(c: Ctx, t: ThreadRow) {
  if (c.actor.kind === "agent" && c.actor.threadId !== t.id) throw new HttpError(403, "an agent may change only the space of its own thread");
}

/** An agent may move or remove only the cards that agents added: a card of a person is feedback. */
function cardActor(c: Ctx, it: SpaceItemRow) {
  threadActor(c, c.s.app.thread(it.thread_id));
  if (c.actor.kind === "agent" && it.author_kind !== "agent") throw new HttpError(403, "an agent may not move or remove a card that a person added");
}

/** The render of a card, or null when it is gone. */
function cardRender(c: Ctx, id: string | null | undefined): Render | null {
  try { return publicRender(renderRow(c.s.app, id!)); } catch { return null; }
}

function cards(c: Ctx): SpaceCard[] {
  const t = c.s.app.thread(c.params[0]);
  inProject(c.s.app, c.actor, t.project_id);
  return c.s.space.items(t.id).map((it) => {
    if (it.kind === "render") return { ...it, render: cardRender(c, it.ref) };
    if (it.kind === "media" && it.meta.renderId) return { ...it, render: cardRender(c, it.meta.renderId) };
    return it;
  });
}

async function addCard(c: Ctx): Promise<SpaceItem> {
  const { app, renders, space } = c.s;
  const t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  threadActor(c, t);
  const b = await json(c);
  const kind = b.kind;
  if (!isItemKind(kind) || kind === "media") throw new HttpError(400, "the kind is render, board, preview or text; send a file to /space/file");
  const meta = isRecord(b.meta) ? b.meta : undefined;
  const place = { x: typeof b.x === "number" ? b.x : undefined, y: typeof b.y === "number" ? b.y : undefined, w: Number(b.w) };
  let title = optText(b.title);
  if (kind === "render") {
    const r = renderRow(app, String(b.ref ?? ""));
    if (r.project_id !== t.project_id) throw new HttpError(400, "the render is not in the project");
    title ??= String(r.target).startsWith("file:") ? r.target.slice(5) : `${r.draft ? "draft" : `v${r.version}`} ${r.target}`;
  }
  if (kind === "board") title ??= `board ${b.ref}`;
  if (kind === "preview") {
    // A preview is a draft render of the worktree, made by the server: each machine then shows the same pixels.
    const r = await renders.request(t.project_id, t.id, String(b.ref ?? ""), true, c.actor);
    return space.add(t.id, { kind: "render", ref: r.id, title: title ?? `draft ${r.target}`, meta: { shown: true }, ...place }, c.actor);
  }
  if (kind === "text") title ??= String(meta?.text ?? "").slice(0, 40);
  if (kind === "text" && !String(meta?.text ?? "").trim()) throw new HttpError(400, "a text item needs meta.text");
  // A card placed on purpose; the server never folds it into another.
  const cardMeta: SpaceItemMeta = kind === "text" ? { text: String(meta!.text).slice(0, 4000), color: optString(meta!.color) } : { ...meta, shown: true };
  return space.add(t.id, { kind, ref: optText(b.ref) ?? null, title, meta: cardMeta, ...place }, c.actor);
}

/** The body is the file. A person drops it, or an agent runs `cograph show <file>`. */
async function addFileCard(c: Ctx): Promise<SpaceItem> {
  const { app, space } = c.s;
  const t = app.thread(c.params[0]);
  inProject(app, c.actor, t.project_id);
  threadActor(c, t);
  const q = c.url.searchParams;
  const name = basename(q.get("name") ?? "file").slice(0, 200) || "file";
  const tmp = await receiveFile(c);
  try {
    const { hash } = await recordAsset(app, t.project_id, tmp, name, c.actor);
    const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
    // A file from a person is part of the project. A file that an agent shows is its own output, and stays in its worktree.
    const imported = c.actor.kind === "person" ? await importIntoThread(app, t, hash, name, c.actor) : null;
    return space.addFile(t.id, hash, name, c.actor, { title: q.get("title") ?? undefined, x: num("x"), y: num("y"), note: q.get("note") ?? undefined, path: imported?.path });
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The card of the path, after the checks of who may change it. */
function card(c: Ctx): SpaceItemRow {
  const it = c.s.space.item(c.params[0]);
  inProject(c.s.app, c.actor, it.project_id);
  cardActor(c, it);
  return it;
}

export const spaceRoutes: Route[] = [
  ["GET", "/api/threads/:t/space", cards],
  ["POST", "/api/threads/:t/space", addCard],
  ["POST", "/api/threads/:t/space/file", addFileCard],
  ["PATCH", "/api/space/:i", async (c) => {
    const it = card(c);
    return c.s.space.move(it.id, await json(c), c.actor);
  }],
  ["DELETE", "/api/space/:i", (c): Ok => {
    const it = card(c);
    c.s.space.remove(it.id, c.actor);
    return { ok: true };
  }],
  ["GET", "/api/space/:i/file", (c) => {
    const it = c.s.space.item(c.params[0]);
    inProject(c.s.app, c.actor, it.project_id);
    if (it.kind !== "media" || !it.ref || !c.s.app.store.has(it.ref)) throw new HttpError(404, "the item has no file");
    const meta = publicItem(it).meta;
    return serveFile(c.req, c.res, c.s.app.store.pathOf(it.ref), { cache: true, download: c.url.searchParams.get("download") ? meta.name : undefined, name: meta.name, type: meta.mime });
  }],
  // A small copy of an image, for the card on the canvas. An image that is already small comes back as it is.
  ["GET", "/api/space/:i/thumb", async (c) => {
    const it = c.s.space.item(c.params[0]);
    inProject(c.s.app, c.actor, it.project_id);
    if (it.kind !== "media" || !it.ref || !c.s.app.store.has(it.ref)) throw new HttpError(404, "the item has no file");
    const meta = publicItem(it).meta;
    const small = await thumbnail(c.s.app.store, it.ref, meta.mime, join(c.s.app.config.home, "thumbs"));
    return small ? serveFile(c.req, c.res, small, { cache: true, type: "image/webp" })
      : serveFile(c.req, c.res, c.s.app.store.pathOf(it.ref), { cache: true, type: meta.mime });
  }],
  ["POST", "/api/threads/:t/feedback", async (c): Promise<FeedbackSent> => {
    person(c.actor);
    const t = c.s.app.thread(c.params[0]);
    inProject(c.s.app, c.actor, t.project_id);
    const b = await json(c);
    return c.s.review.sendFeedback(t.id, c.actor, String(b.text ?? ""));
  }],
];
