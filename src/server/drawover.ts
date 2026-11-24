/**
 * Drawovers: a drawing that a person made on a frame, an image or a board
 * frame, and sent to the agent in the chat.
 *
 * The agent gets an image of the drawing, and a JSON description of each
 * shape: where it is (in pixels of the full-size source and from 0 to 1), its
 * colour, and the text of a text shape. It can then ask for more:
 * `cograph drawover <id>` prints the JSON, and `cograph crop <id> --shape N`
 * gives a full-size crop of the region of one shape.
 *
 * A drawover is a row of the notes table.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { App } from "./app.js";
import { HttpError } from "./app.js";
import type { Row } from "./db.js";
import type { Shape } from "../format/annotate.js";
import { renderDir } from "./renders.js";
import { FFMPEG, run } from "../node/media.js";
import { loadProject } from "../node/load.js";
import { renderShotFrame, sceneShot } from "../format/render.js";

export interface Source {
  /** What the drawing is on. */
  kind: "render" | "video" | "image" | "board-frame" | "contact-sheet";
  renderId?: string;
  target?: string;
  version?: number | null;
  frameIn?: number | null;
  frameOut?: number | null;
  itemId?: string | null;
  itemTitle?: string | null;
  board?: string | null;
  boardFrame?: string | null;
  /** The full size of the source, in pixels. */
  width: number;
  height: number;
}

function sourceOf(app: App, n: Row): Source {
  const item = n.item_id ? app.db.get("SELECT * FROM space_items WHERE id = ?", n.item_id) : null;
  const itemMeta = item ? JSON.parse(item.meta ?? "{}") : {};
  if (n.render_id && n.surface === "contact") {
    const r = app.db.get("SELECT * FROM renders WHERE id = ?", n.render_id);
    const isFile = String(r?.target ?? "").startsWith("file:");
    return { kind: "contact-sheet", renderId: n.render_id, target: isFile ? String(r?.target).slice(5) : r?.target, version: r?.version ?? null, itemId: n.item_id, width: 0, height: 0 };
  }
  if (n.render_id) {
    const r = app.db.get("SELECT * FROM renders WHERE id = ?", n.render_id);
    const info = r?.info ? JSON.parse(r.info) : {};
    const isFile = String(r?.target ?? "").startsWith("file:");
    return {
      kind: isFile ? "video" : "render", renderId: n.render_id, target: isFile ? String(r?.target).slice(5) : r?.target, version: r?.version ?? null,
      frameIn: n.frame_in, frameOut: n.frame_out, itemId: n.item_id, itemTitle: item?.title ?? null,
      width: info.width ?? 1920, height: info.height ?? 1080,
    };
  }
  if (item?.kind === "media" && itemMeta.class === "image") {
    return { kind: "image", itemId: item.id, itemTitle: item.title, width: itemMeta.width ?? 0, height: itemMeta.height ?? 0 };
  }
  if (n.board && n.board_frame) {
    const t = n.thread_id ? app.db.get("SELECT worktree FROM threads WHERE id = ?", n.thread_id) : null;
    const root = t && existsSync(t.worktree) ? t.worktree : app.project(n.project_id).repo;
    const { project } = loadProject(root);
    return { kind: "board-frame", board: n.board, boardFrame: n.board_frame, itemId: n.item_id, width: project.project.width, height: project.project.height };
  }
  return { kind: "image", itemId: n.item_id, itemTitle: item?.title ?? null, width: 0, height: 0 };
}

/** The full-size picture under a drawover. */
export async function sourcePicture(app: App, n: Row): Promise<{ img: any; width: number; height: number }> {
  const src = sourceOf(app, n);
  if (src.kind === "contact-sheet") {
    const f = join(renderDir(app, src.renderId!), "contact.png");
    if (!existsSync(f)) throw new HttpError(404, "the render has no contact sheet");
    const img = await loadImage(readFileSync(f));
    return { img, width: img.width, height: img.height };
  }
  if (src.renderId) {
    const dir = renderDir(app, src.renderId);
    const f = Math.max(0, n.frame_in ?? 0);
    const video = join(dir, "video.mp4");
    if (existsSync(video)) {
      // The exact frame from the full-size video, not the proxy.
      const r = await run(FFMPEG, ["-v", "error", "-i", video, "-vf", `select=eq(n\\,${f})`, "-vsync", "0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
      if (r.code === 0 && r.stdout.length) {
        const img = await loadImage(r.stdout);
        return { img, width: img.width, height: img.height };
      }
    }
    const jpg = join(dir, "frames", `${String(f).padStart(5, "0")}.jpg`);
    if (!existsSync(jpg)) throw new HttpError(404, `no frame ${f} in the render`);
    const img = await loadImage(readFileSync(jpg));
    return { img, width: img.width, height: img.height };
  }
  if (src.kind === "image" && src.itemId) {
    const it = app.db.get("SELECT * FROM space_items WHERE id = ?", src.itemId);
    if (!it || !app.store.has(it.ref)) throw new HttpError(404, "the image is gone");
    const img = await loadImage(readFileSync(app.store.pathOf(it.ref)));
    return { img, width: img.width, height: img.height };
  }
  if (src.kind === "board-frame") {
    const t = n.thread_id ? app.db.get("SELECT worktree FROM threads WHERE id = ?", n.thread_id) : null;
    const root = t && existsSync(t.worktree) ? t.worktree : app.project(n.project_id).repo;
    const { project } = loadProject(root);
    const fr = project.boards[n.board]?.frameMap[n.board_frame];
    if (!fr?.scene) throw new HttpError(404, "the board frame has no scene");
    const pf = project.project;
    const c = createCanvas(pf.width, pf.height);
    renderShotFrame(c.getContext("2d"), { project: pf, shot: sceneShot(fr), frame: fr.scene.frame ?? 0, scale: 1, env: { createCanvas: (w, h) => createCanvas(w, h) as any, image: () => null } });
    return { img: c, width: pf.width, height: pf.height };
  }
  throw new HttpError(404, "the drawover has nothing under it");
}

function bboxOf(s: Shape): { x: number; y: number; w: number; h: number } {
  switch (s.type) {
    case "pen": case "highlight": {
      const xs = s.points.map((p) => p[0]), ys = s.points.map((p) => p[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case "arrow": {
      const x = Math.min(s.from[0], s.to[0]), y = Math.min(s.from[1], s.to[1]);
      return { x, y, w: Math.abs(s.to[0] - s.from[0]), h: Math.abs(s.to[1] - s.from[1]) };
    }
    case "box": case "ellipse": return { x: s.x, y: s.y, w: s.w, h: s.h };
    case "text": return { x: s.x, y: s.y, w: Math.min(1 - s.x, s.text.length * s.size * 0.6), h: s.size * 1.2 };
  }
}

const r1 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * Where each frame is on the contact sheet of a render, from 0 to 1 of the
 * sheet. The layout is the one of contactSheet() in the renderer: twelve
 * frames at most, four in a row, 480 pixels wide, 8 pixels apart, with a
 * 28-pixel label under each.
 */
function contactTiles(app: App, renderId: string, sw: number, sh: number): { frame: number; x: number; y: number; w: number; h: number }[] | null {
  const r = app.db.get("SELECT info FROM renders WHERE id = ?", renderId);
  const info = r?.info ? JSON.parse(r.info) : null;
  if (!info?.frames || !sw || !sh) return null;
  const total = info.frames, n = Math.min(12, total);
  const tw = 480, th = Math.round(((info.proxyHeight ?? 540) * tw) / (info.proxyWidth ?? 960)), bar = 28;
  const out = [];
  for (let i = 0; i < n; i++) {
    const frame = n === 1 ? 0 : Math.round((i * (total - 1)) / (n - 1));
    const cx = 8 + (i % 4) * (tw + 8), cy = 8 + Math.floor(i / 4) * (th + bar + 8);
    out.push({ frame, x: cx / sw, y: cy / sh, w: tw / sw, h: (th + bar) / sh });
  }
  return out;
}

/** The JSON that describes a drawover to an agent. */
export async function describe(app: App, n: Row): Promise<Row> {
  const src = sourceOf(app, n);
  if (!src.width && (src.kind === "image" || src.kind === "contact-sheet")) {
    // The size of an image is in its file.
    try { const p = await sourcePicture(app, n); src.width = p.width; src.height = p.height; } catch { /* no size */ }
  }
  const shapes: Shape[] = JSON.parse(n.shapes ?? "[]");
  const px = (v: number, size: number) => Math.round(v * size);
  const tiles = src.kind === "contact-sheet" ? contactTiles(app, src.renderId!, src.width, src.height) : null;
  return {
    id: n.id.slice(0, 8),
    author: n.author,
    text: n.text || null,
    on: src,
    coordinates: "x right, y down, from the top left; \"norm\" is 0..1 of the source, \"px\" is pixels of the full-size source",
    shapes: shapes.map((s, i) => {
      const b = bboxOf(s);
      const out: Row = {
        index: i + 1,
        type: s.type,
        color: s.color,
        bbox: {
          norm: { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) },
          px: src.width ? { x: px(b.x, src.width), y: px(b.y, src.height), w: px(b.w, src.width), h: px(b.h, src.height) } : null,
        },
      };
      if (s.type === "text") out.text = s.text;
      if (s.type === "arrow") {
        out.from = src.width ? [px(s.from[0], src.width), px(s.from[1], src.height)] : s.from;
        out.to = src.width ? [px(s.to[0], src.width), px(s.to[1], src.height)] : s.to;
        out.points_to = "the arrow points at \"to\"";
      }
      if (s.type === "pen" || s.type === "highlight") out.points = s.points.length;
      if (tiles) {
        // The frames of the contact sheet that the shape covers.
        out.frames = tiles.filter((t) => b.x < t.x + t.w && b.x + b.w > t.x && b.y < t.y + t.h && b.y + b.h > t.y).map((t) => t.frame);
      }
      return out;
    }),
  };
}

/** A full-size crop of the region of one shape (or of a rectangle, or of all), as a PNG. */
export async function crop(app: App, n: Row, opts: { shape?: number; rect?: [number, number, number, number]; pad?: number }): Promise<Buffer> {
  const { img, width, height } = await sourcePicture(app, n);
  const shapes: Shape[] = JSON.parse(n.shapes ?? "[]");
  let box = { x: 0, y: 0, w: 1, h: 1 };
  if (opts.rect) box = { x: opts.rect[0], y: opts.rect[1], w: opts.rect[2], h: opts.rect[3] };
  else if (opts.shape !== undefined) {
    const s = shapes[opts.shape - 1];
    if (!s) throw new HttpError(404, `the drawover has ${shapes.length} shapes; there is no shape ${opts.shape}`);
    box = bboxOf(s);
  }
  // Some room round the shape, so the crop shows what is next to it.
  const pad = opts.pad ?? (opts.shape !== undefined ? 0.15 : 0);
  const padX = Math.max(box.w * pad, opts.shape !== undefined ? 16 / width : 0), padY = Math.max(box.h * pad, opts.shape !== undefined ? 16 / height : 0);
  const x0 = Math.max(0, Math.floor((box.x - padX) * width)), y0 = Math.max(0, Math.floor((box.y - padY) * height));
  const x1 = Math.min(width, Math.ceil((box.x + box.w + padX) * width)), y1 = Math.min(height, Math.ceil((box.y + box.h + padY) * height));
  if (x1 - x0 < 1 || y1 - y0 < 1) throw new HttpError(400, "the region is empty");
  const c = createCanvas(x1 - x0, y1 - y0);
  c.getContext("2d").drawImage(img as any, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
  return c.toBuffer("image/png");
}
