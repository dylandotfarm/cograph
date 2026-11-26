/**
 * The space of a thread: a free canvas of the things that a person reviews.
 *
 * The agent and the people of a thread decide what goes in it. An item is a
 * render, a file (an image, a video, a sound, any other file), a board, a live
 * preview of a target, or a text. A person draws on an item, writes notes on
 * it, drops reference files next to it, and sends all of it to the agent as
 * one message of feedback. A file that a person drops becomes an asset of the
 * project of the thread (see intake.ts); meta.path names it.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { App, Actor } from "./app.js";
import { HttpError } from "./app.js";
import { now, type Fields, type RenderRow, type SpaceItemRow } from "./db.js";
import type { MediaClass, SpaceItem, SpaceItemKind, SpaceItemMeta } from "../api/types.js";
import type { Renders } from "./renders.js";

export const ITEM_KINDS: readonly SpaceItemKind[] = ["render", "media", "board", "preview", "text"];
export type ItemKind = SpaceItemKind;

/** A card of the space, with its file copied into the worktree for a message. */
export interface CardFile {
  item: SpaceItem;
  path: string;
  rel: string;
  isImage: boolean;
}

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".m4v": "video/mp4",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".flac": "audio/flac", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
  ".pdf": "application/pdf", ".json": "application/json", ".txt": "text/plain", ".md": "text/markdown",
};

export function mimeOf(name: string): string {
  return MIME[extname(name).toLowerCase()] ?? "application/octet-stream";
}

export function mediaClass(mime: string): MediaClass {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

export function publicItem(r: SpaceItemRow): SpaceItem {
  return { ...r, meta: parseMeta(r.meta), sent: !!r.sent, removed: !!r.removed };
}

function parseMeta(meta: string | null): SpaceItemMeta {
  return JSON.parse(meta ?? "{}");
}

export class Space {
  constructor(private app: App, private renders: Renders) {
    this.collapseRenderCards();
  }

  /**
   * Spaces from before one card stood for one target can hold a stack of
   * cards for one target, and cards of drafts. Keep the newest card of each
   * target, and remove the cards of drafts that the server added by itself.
   */
  private collapseRenderCards() {
    const rows = this.app.db.all<Pick<SpaceItemRow, "id" | "thread_id" | "author_kind" | "meta"> & Pick<RenderRow, "target" | "draft" | "created">>(
      "SELECT s.id, s.thread_id, s.author_kind, s.meta, r.target, r.draft, r.created FROM space_items s JOIN renders r ON r.id = s.ref WHERE s.kind = 'render' AND s.removed = 0 ORDER BY r.created DESC");
    const seen = new Set<string>();
    for (const r of rows) {
      // A card that a person or an agent put there on purpose stays.
      if (parseMeta(r.meta).shown) continue;
      const key = `${r.thread_id}|${r.target}`;
      if (r.draft) { this.app.db.update("space_items", r.id, { removed: 1 }); continue; }
      if (seen.has(key)) this.app.db.update("space_items", r.id, { removed: 1 });
      seen.add(key);
    }
  }

  items(threadId: string): SpaceItem[] {
    return this.app.db.all<SpaceItemRow>("SELECT * FROM space_items WHERE thread_id = ? AND removed = 0 ORDER BY created", threadId).map(publicItem);
  }

  item(id: string): SpaceItemRow {
    const r = this.app.db.get<SpaceItemRow>("SELECT * FROM space_items WHERE id = ?", id);
    if (!r) throw new HttpError(404, `no item "${id}"`);
    return r;
  }

  private emit(threadId: string, projectId: string, id?: string) {
    this.app.hub.emit({ type: "space", projectId, threadId, itemId: id });
  }

  /** The next free place on the canvas: a grid of three columns. */
  private nextPlace(threadId: string): { x: number; y: number } {
    const n = this.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM space_items WHERE thread_id = ? AND removed = 0", threadId)?.n ?? 0;
    return { x: (n % 3) * 540, y: Math.floor(n / 3) * 440 };
  }

  add(threadId: string, input: { kind: ItemKind; title?: string; ref?: string | null; meta?: SpaceItemMeta; x?: number; y?: number; w?: number }, actor: Actor): SpaceItem {
    const t = this.app.thread(threadId);
    if (!ITEM_KINDS.includes(input.kind)) throw new HttpError(400, `the kind of an item is one of ${ITEM_KINDS.join(", ")}`);
    const place = this.nextPlace(threadId);
    const id = randomUUID();
    this.app.db.insert("space_items", {
      id, project_id: t.project_id, thread_id: t.id, kind: input.kind,
      title: String(input.title ?? input.ref ?? input.kind).slice(0, 200),
      ref: input.ref ?? null,
      x: Number.isFinite(input.x) ? input.x : place.x, y: Number.isFinite(input.y) ? input.y : place.y,
      w: Math.max(120, Math.min(4000, Number(input.w) || 480)),
      meta: JSON.stringify(input.meta ?? {}), created_by: actor.name, author_kind: actor.kind,
      // What a person adds is feedback for the agent until it is sent: a file or a text.
      sent: actor.kind === "agent" || !["media", "text"].includes(input.kind) ? 1 : 0, created: now(), removed: 0,
    });
    this.emit(t.id, t.project_id, id);
    if (actor.kind === "agent") {
      this.app.addItem(t.id, "event", actor.name, { text: `the agent put ${input.kind === "media" ? "the file" : `the ${input.kind}`} "${input.title ?? input.ref ?? ""}" in the space`, event: "space", itemId: id, title: String(input.title ?? input.ref ?? input.kind).slice(0, 200) });
    }
    return publicItem(this.item(id));
  }

  /** Put a file of the asset store in the space. A video or a sound file gets a review package. */
  addFile(threadId: string, hash: string, name: string, actor: Actor, extra: { title?: string; x?: number; y?: number; note?: string; sent?: boolean; path?: string | null } = {}): SpaceItem {
    const t = this.app.thread(threadId);
    if (!this.app.store.has(hash)) throw new HttpError(404, "the file is not in the asset store");
    const mime = mimeOf(name);
    const cls = mediaClass(mime);
    let renderId: string | null = null;
    if (cls === "video" || cls === "audio") renderId = this.renders.ingest(t.project_id, t.id, hash, name, actor).id;
    const item = this.add(threadId, {
      kind: "media", title: extra.title ?? name, ref: hash, x: extra.x, y: extra.y,
      meta: { name: basename(name), mime, class: cls, size: this.app.store.sizeOf(hash), renderId, note: extra.note ?? null, path: extra.path ?? null },
    }, actor);
    if (extra.sent && !item.sent) this.markSent(threadId, [item.id]);
    return { ...item, sent: item.sent || !!extra.sent };
  }

  /**
   * Put a render in the space of its thread. One card stands for one target:
   * a new version of the target takes the card of the last version, so the
   * space never stacks copies. A draft is for the agent itself and gets no
   * card; the agent shows one with `cograph show render:<id>` if it wants.
   */
  addRender(render: RenderRow, actor: Actor): SpaceItem | null {
    if (!render.thread_id || String(render.target).startsWith("file:") || render.draft) return null;
    const title = `v${render.version} ${render.target}`;
    const prev = this.app.db.get<{ id: string }>(
      "SELECT s.id FROM space_items s JOIN renders r ON r.id = s.ref WHERE s.thread_id = ? AND s.kind = 'render' AND s.removed = 0 AND r.target = ? AND s.meta NOT LIKE ? ORDER BY s.created DESC LIMIT 1",
      render.thread_id, render.target, '%"shown":true%');
    if (prev) {
      this.app.db.update("space_items", prev.id, { ref: render.id, title });
      const t = this.app.thread(render.thread_id);
      this.emit(t.id, t.project_id, prev.id);
      return publicItem(this.item(prev.id));
    }
    return this.add(render.thread_id, { kind: "render", ref: render.id, title }, actor);
  }

  /** Move a card, change its size or its title. A client sends the fields, so each one is checked here. */
  move(id: string, fields: { x?: unknown; y?: unknown; w?: unknown; title?: unknown }, actor: Actor): SpaceItem {
    const it = this.item(id);
    const f: Fields = {};
    if (typeof fields.x === "number" && Number.isFinite(fields.x)) f.x = fields.x;
    if (typeof fields.y === "number" && Number.isFinite(fields.y)) f.y = fields.y;
    if (typeof fields.w === "number" && Number.isFinite(fields.w)) f.w = Math.max(120, Math.min(4000, fields.w));
    if (typeof fields.title === "string" && fields.title.trim()) f.title = fields.title.trim().slice(0, 200);
    this.app.db.update("space_items", id, f);
    this.emit(it.thread_id, it.project_id, id);
    void actor;
    return publicItem(this.item(id));
  }

  remove(id: string, actor: Actor) {
    const it = this.item(id);
    this.app.db.update("space_items", id, { removed: 1 });
    this.emit(it.thread_id, it.project_id, id);
    void actor;
  }

  /** Copy the files of these cards into the worktree, for a message. */
  copyToWorktree(threadId: string, cards: SpaceItemRow[]): CardFile[] {
    const t = this.app.thread(threadId);
    const dir = join(t.worktree, ".cograph", "files");
    mkdirSync(dir, { recursive: true });
    return cards.map((r) => {
      const it = publicItem(r);
      if (it.kind === "media" && it.ref && this.app.store.has(it.ref)) {
        const dest = join(dir, `${it.id.slice(0, 8)}-${String(it.meta.name ?? "file").replace(/[^A-Za-z0-9._-]/g, "_")}`);
        copyFileSync(this.app.store.pathOf(it.ref), dest);
        return { item: it, path: dest, rel: relative(t.worktree, dest), isImage: it.meta.class === "image" && it.meta.mime !== "image/svg+xml" };
      }
      return { item: it, path: "", rel: "", isImage: false };
    });
  }

  /** Mark items as sent, after the message that carries them went to the agent. */
  markSent(threadId: string, ids: string[]) {
    if (!ids.length) return;
    const t = this.app.thread(threadId);
    for (const id of ids) this.app.db.update("space_items", id, { sent: 1 });
    this.emit(t.id, t.project_id);
  }

  /**
   * The files that people added and the agent has not had yet. Each one is
   * copied into the worktree. The caller marks them as sent with markSent().
   */
  takeUnsentFiles(threadId: string): CardFile[] {
    const t = this.app.thread(threadId);
    const rows = this.app.db.all<SpaceItemRow>("SELECT * FROM space_items WHERE thread_id = ? AND removed = 0 AND sent = 0 AND author_kind = 'person' ORDER BY created", threadId);
    const out: Omit<CardFile, "rel">[] = [];
    const dir = join(t.worktree, ".cograph", "files");
    mkdirSync(dir, { recursive: true });
    for (const r of rows) {
      const meta = parseMeta(r.meta);
      if (r.kind === "media" && r.ref && this.app.store.has(r.ref)) {
        const dest = join(dir, `${r.id.slice(0, 8)}-${String(meta.name ?? "file").replace(/[^A-Za-z0-9._-]/g, "_")}`);
        copyFileSync(this.app.store.pathOf(r.ref), dest);
        out.push({ item: publicItem(r), path: dest, isImage: meta.class === "image" && meta.mime !== "image/svg+xml" });
      } else {
        out.push({ item: publicItem(r), path: "", isImage: false });
      }
    }
    return out.map((x) => ({ ...x, rel: x.path ? relative(t.worktree, x.path) : "" }));
  }
}
