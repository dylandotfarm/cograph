/**
 * The state of a mounted space, and the pan and the zoom of its canvas.
 */
import type { Note, SpaceCard } from "../../api/types.js";
import type { Project } from "../../format/types.js";
import { drawShapes } from "../../format/annotate.js";
import type { Drawing } from "../draw.js";
import { currentThread } from "../state.js";
import { uploadFiles } from "./data.js";
import { paintGrid } from "./grid.js";

/** Drawings on the canvas use units of 1000 canvas pixels. */
export const UNIT = 1000;

/** The pan and the zoom of the canvas. */
export interface Camera {
  x: number;
  y: number;
  k: number;
}

/** The card that is open in the focus view, and the function that closes its view. */
export interface Focus {
  item: SpaceCard;
  unmount: () => void;
}

/** All of the state of one mounted space. Each handler of the space gets this object. */
export interface SpaceView {
  disposed: boolean;
  items: SpaceCard[];
  notes: Note[];
  source: Project | null;
  images: Map<string, HTMLImageElement>;
  view: Camera;
  focus: Focus | null;
  savedView: Map<string, Camera>;
  cardEls: Map<string, HTMLElement>;
  bar: HTMLElement;
  world: HTMLElement;
  /** An overlay in screen pixels, to draw on the canvas. */
  inkCanvas: HTMLCanvasElement;
  /** The dot grid, under the cards, in screen pixels. */
  gridCanvas: HTMLCanvasElement;
  stage: HTMLElement;
  focusEl: HTMLElement;
  fileInput: HTMLInputElement;
  ink: Drawing;
  inking: boolean;
  pan: { x: number; y: number; vx: number; vy: number } | null;
  /** The key of the saved view. It is fixed at mount, so a save that is late goes to this space, not to the next one. */
  viewKey: string;
  saveTimer: number | null;
  reloadTimer: number | null;
  /** The animation frame that applies the next change of the view, or null. */
  frame: number | null;
  /** The timer that ends the "moving" state of the canvas, or null. */
  idleTimer: number | null;
}

/** False when the thread is settled: then no person moves, resizes or removes a card. */
export function canChange(): boolean {
  const s = currentThread()?.state;
  return !(s === "merged" || s === "archived");
}

export function applyView(sv: SpaceView) {
  const { view } = sv;
  if (sv.frame !== null) { cancelAnimationFrame(sv.frame); sv.frame = null; }
  sv.world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
  // The grid moves and scales with the cards.
  paintGrid(sv.gridCanvas, view.x, view.y, view.k, window.devicePixelRatio || 1);
  // Far out, the cards have no shadow: the browser draws a shadow slowly.
  sv.world.classList.toggle("far", view.k < 0.5);
  markBig(sv);
  paintInk(sv);
  // Keep the pan and the zoom of each space, for the next visit.
  if (sv.saveTimer) clearTimeout(sv.saveTimer);
  sv.saveTimer = window.setTimeout(() => localStorage.setItem(sv.viewKey, JSON.stringify(sv.view)), 300);
}

/**
 * Apply the view in the next animation frame, one time for all of the events
 * of the frame. While the view moves, the browser keeps the cards as one
 * image and only moves it. When the view stops, it draws the cards sharp again.
 */
export function moveView(sv: SpaceView) {
  sv.world.classList.add("moving");
  if (sv.idleTimer) clearTimeout(sv.idleTimer);
  sv.idleTimer = window.setTimeout(() => { sv.idleTimer = null; sv.world.classList.remove("moving"); }, 200);
  if (sv.frame === null) sv.frame = requestAnimationFrame(() => { sv.frame = null; applyView(sv); });
}

/** The saved view of the space, or null. */
export function savedCamera(viewKey: string): Camera | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(viewKey) ?? "null");
    if (saved && typeof saved === "object" && Number.isFinite((saved as Partial<Camera>).k)) return saved as Camera;
  } catch { /* no saved view */ }
  return null;
}

/** A card that is large on the screen can play in place. */
export function markBig(sv: SpaceView) {
  for (const it of sv.items) sv.cardEls.get(it.id)?.classList.toggle("big", it.w * sv.view.k >= 300);
}

/** The point of the canvas at the center of the stage, less half of a card. */
export function center(sv: SpaceView): [number, number] {
  const { view, stage } = sv;
  return [(stage.clientWidth / 2 - view.x) / view.k - 160, (stage.clientHeight / 2 - view.y) / view.k - 100];
}

export function fit(sv: SpaceView) {
  const { items, view, stage } = sv;
  if (!items.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) { x0 = Math.min(x0, it.x); y0 = Math.min(y0, it.y); x1 = Math.max(x1, it.x + it.w); y1 = Math.max(y1, it.y + it.w * 0.7); }
  const W = stage.clientWidth, H = stage.clientHeight;
  view.k = Math.max(0.1, Math.min(1.2, Math.min((W - 40) / (x1 - x0), (H - 40) / (y1 - y0))));
  view.x = 20 - x0 * view.k;
  view.y = 20 - y0 * view.k;
  applyView(sv);
}

/**
 * Move the view to a card and mark it for a moment. Returns false when the
 * card is not in the space. An open focus view closes first.
 */
export function highlight(sv: SpaceView, itemId: string, closeFocus: () => void): boolean {
  const it = sv.items.find((x) => x.id === itemId);
  const el = sv.cardEls.get(itemId);
  if (!it || !el) return false;
  if (sv.focus) closeFocus();
  const { view, stage } = sv;
  const W = stage.clientWidth, H = stage.clientHeight;
  const h = el.offsetHeight || it.w * 0.7;
  // The card fills half of the stage at most, and a small card is not made larger than its own size.
  view.k = Math.max(0.1, Math.min(1, (W * 0.5) / it.w, (H * 0.5) / h));
  view.x = W / 2 - (it.x + it.w / 2) * view.k;
  view.y = H / 2 - (it.y + h / 2) * view.k;
  sv.world.classList.add("glide");
  applyView(sv);
  window.setTimeout(() => sv.world.classList.remove("glide"), 400);
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  window.setTimeout(() => el.classList.remove("flash"), 1800);
  return true;
}

export function paintInk(sv: SpaceView) {
  const { stage, inkCanvas, view } = sv;
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(stage.clientWidth * dpr), H = Math.round(stage.clientHeight * dpr);
  if (inkCanvas.width !== W || inkCanvas.height !== H) { inkCanvas.width = W; inkCanvas.height = H; }
  const x = inkCanvas.getContext("2d");
  // With no 2D context, the browser cannot show the drawing. Show nothing.
  if (!x) return;
  x.clearRect(0, 0, W, H);
  const k = view.k * dpr;
  drawShapes(x, sv.ink.shapes(), UNIT * k, UNIT * k, view.x * dpr, view.y * dpr);
}

/** Drag the empty canvas to pan, use the wheel to zoom, and drop files to add them. */
export function bindStage(sv: SpaceView) {
  const { stage, world } = sv;
  stage.addEventListener("pointerdown", (e) => {
    if (e.target !== stage && e.target !== world) return;
    stage.setPointerCapture(e.pointerId);
    sv.pan = { x: e.clientX, y: e.clientY, vx: sv.view.x, vy: sv.view.y };
  });
  stage.addEventListener("pointermove", (e) => {
    if (!sv.pan) return;
    sv.view.x = sv.pan.vx + e.clientX - sv.pan.x;
    sv.view.y = sv.pan.vy + e.clientY - sv.pan.y;
    moveView(sv);
  });
  stage.addEventListener("pointerup", () => { sv.pan = null; });
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const view = sv.view;
    const k2 = Math.max(0.1, Math.min(3, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = mx - ((mx - view.x) * k2) / view.k;
    view.y = my - ((my - view.y) * k2) / view.k;
    view.k = k2;
    moveView(sv);
  }, { passive: false });
  stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("drop"); });
  stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    stage.classList.remove("drop");
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    const r = stage.getBoundingClientRect();
    const { view } = sv;
    uploadFiles(sv, files, [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k]);
  });
}
