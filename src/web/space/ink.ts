/**
 * Drawings on the canvas of a space. A drawing on one card goes to the chat
 * as a drawover on that card. A drawing across cards goes as a snapshot of
 * the region, as an image file.
 */
import { Note, type SpaceCard } from "../../api/types.js";
import { drawShapes, type Shape } from "../../format/annotate.js";
import { mediaUrl, post } from "../api.js";
import { act, toast } from "../dom.js";
import { currentThread, state } from "../state.js";
import { addFileToChat, addToChat } from "../thread.js";
import { UNIT, type SpaceView } from "./view.js";
import { tok } from "../theme.js";

/** The body of POST /api/projects/:p/drawovers. */
interface DrawoverBody {
  threadId: string;
  itemId: string;
  shapes: Shape[];
  frameIn?: number;
  frameOut?: number;
}

/** A point on the canvas, in units of 1000 canvas pixels. */
function inkPoint(sv: SpaceView, e: PointerEvent): [number, number] {
  const r = sv.stage.getBoundingClientRect();
  const { view } = sv;
  return [((e.clientX - r.left - view.x) / view.k) / UNIT, ((e.clientY - r.top - view.y) / view.k) / UNIT];
}

export function bindInk(sv: SpaceView) {
  const { inkCanvas, ink } = sv;
  inkCanvas.addEventListener("pointerdown", (e) => { inkCanvas.setPointerCapture(e.pointerId); sv.inking = true; ink.down(inkPoint(sv, e)); });
  inkCanvas.addEventListener("pointermove", (e) => ink.move(inkPoint(sv, e), sv.inking));
  inkCanvas.addEventListener("pointerup", () => { sv.inking = false; ink.up(); });
}

/** The rectangle of the picture of a card, in canvas pixels. */
function pictureRect(sv: SpaceView, it: SpaceCard): DOMRect | null {
  const el = sv.cardEls.get(it.id);
  const pic = el?.querySelector(".card-media img, .card-media video, .card-media canvas") as HTMLElement | null;
  if (!el || !pic) return null;
  let x = 0, y = 0, n: HTMLElement | null = pic;
  while (n && n !== el) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent as HTMLElement | null; }
  return new DOMRect(it.x + x, it.y + y, pic.offsetWidth, pic.offsetHeight);
}

function shapeBox(s: Shape): DOMRect {
  let xs: number[], ys: number[];
  if (s.type === "pen" || s.type === "highlight") { xs = s.points.map((p) => p[0]); ys = s.points.map((p) => p[1]); }
  else if (s.type === "arrow") { xs = [s.from[0], s.to[0]]; ys = [s.from[1], s.to[1]]; }
  else if (s.type === "text") { xs = [s.x, s.x + s.text.length * s.size * 0.6]; ys = [s.y, s.y + s.size * 1.2]; }
  else { xs = [s.x, s.x + s.w]; ys = [s.y, s.y + s.h]; }
  return new DOMRect(Math.min(...xs) * UNIT, Math.min(...ys) * UNIT, (Math.max(...xs) - Math.min(...xs)) * UNIT, (Math.max(...ys) - Math.min(...ys)) * UNIT);
}

/** Move a shape from canvas units into 0..1 of a picture rectangle. */
function toPicture(s: Shape, r: DOMRect): Shape {
  const P = (p: [number, number]): [number, number] => [(p[0] * UNIT - r.x) / r.width, (p[1] * UNIT - r.y) / r.height];
  const sz = (v: number) => (v * UNIT) / r.height;
  switch (s.type) {
    case "pen": case "highlight": return { ...s, points: s.points.map(P), width: sz(s.width) };
    case "arrow": return { ...s, from: P(s.from), to: P(s.to), width: sz(s.width) };
    case "text": { const [x, y] = P([s.x, s.y]); return { ...s, x, y, size: sz(s.size) }; }
    default: { const [x, y] = P([s.x, s.y]); return { ...s, x, y, w: (s.w * UNIT) / r.width, h: (s.h * UNIT) / r.height, width: sz(s.width) }; }
  }
}

/** True when most of box b is in rectangle r, or when b is a dot in r. */
function inside(b: DOMRect, r: DOMRect): boolean {
  const ix = Math.max(0, Math.min(b.right, r.right) - Math.max(b.x, r.x)), iy = Math.max(0, Math.min(b.bottom, r.bottom) - Math.max(b.y, r.y));
  const area = Math.max(1, b.width * b.height);
  return (ix * iy) / area >= 0.6 || (b.width < 2 && b.height < 2 && ix >= 0 && iy >= 0 && b.x >= r.x && b.x <= r.right && b.y >= r.y && b.y <= r.bottom);
}

export async function inkToChat(sv: SpaceView) {
  const th = currentThread();
  const { ink } = sv;
  if (!th || !ink.draft.length) return;
  const shapes = ink.draft;
  const all = shapes.map(shapeBox).reduce((a, b) => {
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    return new DOMRect(x0, y0, Math.max(a.right, b.right) - x0, Math.max(a.bottom, b.bottom) - y0);
  });
  // On one card: a drawover on that card, so its JSON names real pixels.
  const target = sv.items.find((it) => {
    const r = pictureRect(sv, it);
    return r && (it.kind === "render" || (it.kind === "media" && (it.meta.class === "image" || it.render))) && inside(all, r);
  });
  if (target) {
    if (await drawoverToChat(sv, th.id, target, shapes)) ink.clear();
    return;
  }
  // Across cards or on the empty canvas: a snapshot of the region, as an image file.
  if (await snapshotToChat(sv, all, shapes)) ink.clear();
}

/** Save the shapes as a drawover on the card, and put it in the chat. Returns false when the save fails. */
async function drawoverToChat(sv: SpaceView, threadId: string, target: SpaceCard, shapes: Shape[]): Promise<boolean> {
  const r = pictureRect(sv, target)!;
  const local = shapes.map((s) => toPicture(s, r));
  const v = sv.cardEls.get(target.id)?.querySelector("video") as HTMLVideoElement | null;
  const rr = target.render;
  const frame = rr ? (v ? Math.round(v.currentTime * Number(v.dataset.fps ?? 30)) : Math.floor((rr.info?.frames ?? 1) / 2)) : null;
  const body: DrawoverBody = { threadId, itemId: target.id, shapes: local };
  if (frame !== null) { body.frameIn = frame; body.frameOut = frame; }
  const d = await act(() => post(`/api/projects/${state.projectId}/drawovers`, Note, body));
  if (!d) return false;
  addToChat(threadId, { kind: "drawover", id: d.id, label: `${target.title}${frame !== null ? ` · frame ${frame}` : ""} · ${local.length} shape${local.length > 1 ? "s" : ""}`, thumb: mediaUrl(`/api/drawovers/${d.id}/image`) });
  return true;
}

/** Put a picture of the region, with the cards and the shapes in it, in the chat as a file. Returns false when it makes no picture. */
async function snapshotToChat(sv: SpaceView, all: DOMRect, shapes: Shape[]): Promise<boolean> {
  const pad = 40;
  const reg = new DOMRect(all.x - pad, all.y - pad, all.width + pad * 2, all.height + pad * 2);
  const scale = Math.min(2, 1600 / Math.max(reg.width, reg.height));
  const c = document.createElement("canvas");
  c.width = Math.round(reg.width * scale); c.height = Math.round(reg.height * scale);
  const x = c.getContext("2d");
  if (!x) { toast("The browser gave no 2D context, so it cannot make a snapshot of the drawing.", "error"); return false; }
  x.fillStyle = tok("--canvas"); x.fillRect(0, 0, c.width, c.height);
  x.setTransform(scale, 0, 0, scale, -reg.x * scale, -reg.y * scale);
  for (const it of sv.items) drawCardSnapshot(sv, x, it, reg);
  x.setTransform(1, 0, 0, 1, 0, 0);
  drawShapes(x, shapes, UNIT * scale, UNIT * scale, -reg.x * scale, -reg.y * scale);
  const blob: Blob | null = await new Promise((res) => c.toBlob(res, "image/png"));
  if (!blob) return false;
  addFileToChat(new File([blob], `canvas-drawing-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, { type: "image/png" }));
  return true;
}

/** Draw a card that is in the region: its box, its title, its picture and its text. */
function drawCardSnapshot(sv: SpaceView, x: CanvasRenderingContext2D, it: SpaceCard, reg: DOMRect) {
  const el = sv.cardEls.get(it.id);
  if (!el) return;
  const cr = new DOMRect(it.x, it.y, el.offsetWidth, el.offsetHeight);
  if (cr.right < reg.x || cr.x > reg.right || cr.bottom < reg.y || cr.y > reg.bottom) return;
  x.fillStyle = tok("--surface"); x.fillRect(cr.x, cr.y, cr.width, cr.height);
  x.fillStyle = tok("--muted"); x.font = "14px monospace"; x.fillText(it.title, cr.x + 6, cr.y + 14);
  const pr = pictureRect(sv, it);
  const pic = el.querySelector<HTMLImageElement | HTMLCanvasElement | HTMLVideoElement>(".card-media img, .card-media canvas, .card-media video");
  if (pr && pic) { try { x.drawImage(pic, pr.x, pr.y, pr.width, pr.height); } catch { /* not loaded */ } }
  if (it.kind === "text") { x.fillStyle = tok("--text"); x.fillText(String(it.meta.text).slice(0, 80), cr.x + 8, cr.y + 40); }
}
