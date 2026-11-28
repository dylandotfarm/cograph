/**
 * The canvas of the board tab: the geometry of the board, and the drawing of
 * its frames, arrows, sticky notes and text. board.ts holds the state and the
 * input.
 */
import { renderShotFrame, sceneShot } from "../format/render.js";
import { drawShapes } from "../format/annotate.js";
import { videoSource } from "./videosource.js";
import type { Drawing } from "./draw.js";
import type { Board, BoardFrame, BoardItem, Project } from "../format/types.js";
import type { Note } from "../api/types.js";

/** The state of a board tab. */
export interface BoardView {
  opts: { itemId?: string };
  disposed: boolean;
  project: Project | null;
  board: Board | null;
  notes: Note[];
  /** The pan and the zoom: a point of the board is at (x * k + view.x, y * k + view.y) on the screen. */
  view: { x: number; y: number; k: number };
  /** The frame that a person clicked. */
  selected: string | null;
  ink: Drawing;
  /** True when the canvas must paint again. */
  dirty: boolean;
  images: Map<string, HTMLImageElement>;
  /** The videos of the board scenes, by "frame:asset", so two frames can show one video at two times. */
  videos: Map<string, HTMLVideoElement>;
  thumbs: Map<string, HTMLCanvasElement>;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  stage: HTMLElement;
  bar: HTMLElement;
  side: HTMLElement;
  chat: HTMLElement;
  raf: number;
}

/** A sticky note or a text: an item of the board that is not an arrow. */
type PlacedItem = Exclude<BoardItem, { type: "arrow" }>;

/** The height of an item, when its file gives one. */
export function itemHeight(it: PlacedItem): number | undefined {
  return "h" in it && typeof it.h === "number" ? it.h : undefined;
}

// ------------------------------------------------------------ geometry

function aspect(v: BoardView): number {
  return v.project ? v.project.project.height / v.project.project.width : 9 / 16;
}

export function frameRect(v: BoardView, fr: BoardFrame) {
  const w = fr.w ?? 640;
  return { x: fr.x, y: fr.y, w, h: w * aspect(v) };
}

export function toBoard(v: BoardView, e: PointerEvent | WheelEvent): [number, number] {
  const r = v.canvas.getBoundingClientRect();
  return [((e.clientX - r.left) - v.view.x) / v.view.k, ((e.clientY - r.top) - v.view.y) / v.view.k];
}

function thumb(v: BoardView, fr: BoardFrame, pw: number): HTMLCanvasElement {
  const q = Math.max(160, Math.min(1280, Math.pow(2, Math.ceil(Math.log2(pw)))));
  const key = `${fr.id}:${q}`;
  let c = v.thumbs.get(key);
  if (c) return c;
  c = document.createElement("canvas");
  c.width = q;
  c.height = Math.round(q * aspect(v));
  const x = c.getContext("2d")!;
  const project = v.project;
  if (fr.scene && project) {
    try {
      renderShotFrame(x, {
        project: project.project, shot: sceneShot(fr), frame: fr.scene.frame ?? 0, scale: q / project.project.width,
        env: {
          createCanvas: (w, hh) => Object.assign(document.createElement("canvas"), { width: w, height: hh }),
          image: (p) => { const i = v.images.get(p); return i?.complete && i.naturalWidth ? i : null; },
          video: (p) => { const el = v.videos.get(`${fr.id}:${p}`); return el ? videoSource(el, project.project.rate) : null; },
        },
      });
    } catch (e) {
      x.fillStyle = "#401010"; x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = "#fff"; x.fillText(String(e), 10, 20);
    }
  } else if (fr.image && v.images.get(fr.image)?.complete) {
    x.drawImage(v.images.get(fr.image)!, 0, 0, c.width, c.height);
  } else {
    x.fillStyle = "#1c1924"; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = "#7d7690"; x.font = "16px monospace"; x.fillText("no scene", 12, 24);
  }
  v.thumbs.set(key, c);
  return c;
}

// ------------------------------------------------------------ drawing

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, font: string): string[] {
  ctx.font = font;
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(" ")) {
      const t = line ? `${line} ${w}` : w;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}

function center(v: BoardView, id: string | [number, number]): [number, number] | null {
  if (Array.isArray(id)) return id;
  const fr = v.board?.frameMap[id];
  if (fr) { const r = frameRect(v, fr); return [r.x + r.w / 2, r.y + r.h / 2]; }
  const it = v.board?.itemMap[id];
  if (it && it.type !== "arrow") return [it.x + (it.w ?? 0) / 2, it.y + (itemHeight(it) ?? 0) / 2];
  return null;
}

/** Paint the board: the dot grid, then the arrows, the frames, and the sticky notes and text. */
export function drawBoard(v: BoardView) {
  const { canvas, ctx, stage, view, board } = v;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
  if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#110f16";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // A dot grid.
  const step = 80 * view.k * dpr;
  if (step > 12) {
    ctx.fillStyle = "#2a2633";
    const ox = (view.x * dpr) % step, oy = (view.y * dpr) % step;
    for (let x = ox; x < canvas.width; x += step) for (let y = oy; y < canvas.height; y += step) ctx.fillRect(x, y, 2, 2);
  }
  if (!board) {
    ctx.fillStyle = "#aba4b5"; ctx.font = `${14 * dpr}px monospace`;
    ctx.fillText("This source has no board. Start a board thread to make one.", 20 * dpr, 40 * dpr);
    return;
  }
  const k = view.k * dpr;
  ctx.setTransform(k, 0, 0, k, view.x * dpr, view.y * dpr);
  drawArrows(v, board);
  board.frames.forEach((fid, i) => drawFrame(v, board, fid, i, k));
  drawItems(v, board);
}

/** The arrows go under the frames. */
function drawArrows(v: BoardView, board: Board) {
  const { ctx, view } = v;
  for (const id of board.items ?? []) {
    const it = board.itemMap[id];
    if (it?.type !== "arrow") continue;
    const a = center(v, it.from), b = center(v, it.to);
    if (!a || !b) continue;
    ctx.strokeStyle = it.color ?? "#ff48b0";
    ctx.fillStyle = it.color ?? "#ff48b0";
    ctx.lineWidth = 3 / view.k;
    ctx.setLineDash([12 / view.k, 8 / view.k]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.setLineDash([]);
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    ctx.beginPath();
    ctx.moveTo(mx + Math.cos(ang) * 16, my + Math.sin(ang) * 16);
    ctx.lineTo(mx + Math.cos(ang + 2.5) * 16, my + Math.sin(ang + 2.5) * 16);
    ctx.lineTo(mx + Math.cos(ang - 2.5) * 16, my + Math.sin(ang - 2.5) * 16);
    ctx.fill();
    if (it.label) {
      ctx.font = "22px 'DejaVu Sans Mono', monospace";
      const w = ctx.measureText(it.label).width;
      ctx.fillStyle = "#110f16"; ctx.fillRect(mx - w / 2 - 6, my + 18, w + 12, 30);
      ctx.fillStyle = "#aba4b5"; ctx.fillText(it.label, mx - w / 2, my + 40);
    }
  }
}

/** One frame, at place i in story order, with its number, its notes and its words. k is the scale to the canvas. */
function drawFrame(v: BoardView, board: Board, fid: string, i: number, k: number) {
  const { ctx, view, selected } = v;
  const fr = board.frameMap[fid];
  if (!fr) return;
  const r = frameRect(v, fr);
  const img = thumb(v, fr, r.w * k);
  ctx.drawImage(img, r.x, r.y, r.w, r.h);
  const frameNotes = v.notes.filter((n) => n.board_frame === fid && !n.parent_id);
  const open = frameNotes.filter((n) => n.status === "open" || n.status === "sent").length;
  ctx.lineWidth = (selected === fid ? 3 : 1) / view.k;
  ctx.strokeStyle = selected === fid ? "#ff48b0" : open ? "#ffe800" : "#3a3547";
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  for (const n of frameNotes) {
    if (n.status === "resolved" && selected !== fid) continue;
    drawShapes(ctx, n.shapes, r.w, r.h, r.x, r.y);
  }
  if (selected === fid) drawShapes(ctx, v.ink.shapes(), r.w, r.h, r.x, r.y);
  ctx.fillStyle = "#ece6da";
  ctx.font = "bold 24px 'DejaVu Sans Mono', monospace";
  ctx.fillText(`${fr.title ?? `${i + 1}. ${fid}`}`, r.x, r.y - 14);
  if (open) {
    ctx.fillStyle = "#ffe800";
    ctx.font = "20px 'DejaVu Sans Mono', monospace";
    ctx.fillText(`✎ ${open}`, r.x + r.w - 60, r.y - 14);
  }
  ctx.fillStyle = "#aba4b5";
  ctx.font = "18px 'DejaVu Sans', sans-serif";
  const lines = wrap(ctx, [fr.description, fr.motion ? `Motion: ${fr.motion}` : "", fr.sound ? `Sound: ${fr.sound}` : "", fr.duration ? `${fr.duration} frames` : ""].filter(Boolean).join("\n"), r.w, ctx.font);
  lines.slice(0, 8).forEach((l, li) => ctx.fillText(l, r.x, r.y + r.h + 28 + li * 24));
}

/** The sticky notes and the text go over the frames. */
function drawItems(v: BoardView, board: Board) {
  const { ctx } = v;
  for (const id of board.items ?? []) {
    const it = board.itemMap[id];
    if (!it || it.type === "arrow") continue;
    if (it.type === "sticky") {
      const w = it.w ?? 300, hh = it.h ?? 160;
      ctx.fillStyle = it.color ?? "#ffe800";
      ctx.globalAlpha = 0.9;
      ctx.fillRect(it.x, it.y, w, hh);
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#14121a";
      ctx.font = "22px 'DejaVu Sans', sans-serif";
      wrap(ctx, it.text, w - 24, ctx.font).forEach((l, li) => ctx.fillText(l, it.x + 12, it.y + 34 + li * 28));
    } else {
      const size = it.size ?? 32;
      ctx.fillStyle = it.color ?? "#ece6da";
      ctx.font = `${size}px 'DejaVu Sans', sans-serif`;
      wrap(ctx, it.text, it.w ?? 2000, ctx.font).forEach((l, li) => ctx.fillText(l, it.x, it.y + li * size * 1.25));
    }
  }
}
