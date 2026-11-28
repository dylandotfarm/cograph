/**
 * The drawing view of a still picture: an image of the space, or the contact
 * sheet of a render. Draw on it, compare it with another image, and put the
 * drawing into the chat. The agent gets the picture with the drawing, and the
 * JSON of each shape.
 */
import { h, clear, act } from "./dom.js";
import { post, mediaUrl } from "./api.js";
import { state, currentThread } from "./state.js";
import { drawShapes } from "../format/annotate.js";
import { Drawing } from "./draw.js";
import { addToChat } from "./thread.js";
import { Note, type SpaceItem } from "../api/types.js";
import { tok } from "./theme.js";

export interface ImageSource {
  url: string;
  /** A short name for the chip in the chat. */
  label: string;
  /** What the drawover is on, for POST /drawovers: { itemId } or { renderId, surface: "contact" }. */
  base: Record<string, unknown>;
  downloadUrl?: string;
  /** Other images to compare with. */
  others?: { id: string; title: string; url: string }[];
  /** A button back to the view that opened this one. */
  back?: { label: string; go: () => void };
}

/** An image of the space, as a source. */
export function itemSource(item: ImageItem, others: ImageItem[] = []): ImageSource {
  return {
    url: mediaUrl(`/api/space/${item.id}/file`),
    label: item.title,
    base: { itemId: item.id },
    downloadUrl: mediaUrl(`/api/space/${item.id}/file?download=1`),
    others: others.map((o) => ({ id: o.id, title: o.title, url: mediaUrl(`/api/space/${o.id}/file`) })),
  };
}

type ImageItem = Pick<SpaceItem, "id" | "title">;

/** The state of the image view. */
interface ImageView {
  src: ImageSource;
  disposed: boolean;
  dirty: boolean;
  img: HTMLImageElement;
  /** The image to compare with. */
  other: HTMLImageElement | null;
  otherId: string;
  mode: "side" | "wipe";
  /** Where the wipe is, from 0 to 1 of the picture. */
  wipe: number;
  draw: Drawing;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  stage: HTMLElement;
  bar: HTMLElement;
  chat: HTMLElement;
  raf: number;
}

export function mountImage(el: HTMLElement, src: ImageSource): () => void {
  const canvas = h("canvas.player") as HTMLCanvasElement;
  const v: ImageView = {
    src, disposed: false, dirty: true, img: new Image(), other: null, otherId: "", mode: "side", wipe: 0.5,
    draw: new Drawing(() => { v.dirty = true; paintChat(v); }, "pen", () => paintBar(v)),
    canvas, ctx: canvas.getContext("2d")!, stage: h("div.stage", null, canvas), bar: h("div.tools"), chat: h("div.add-chat"), raf: 0,
  };
  v.img.onload = () => { v.dirty = true; };
  v.img.src = src.url;
  clear(el, h("div.review", null, h("div.review-main.single", null, h("div.review-left", null, v.bar, v.stage, v.chat))));
  listen(v);
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (v.draw.key(e)) e.preventDefault();
  };
  document.addEventListener("keydown", onKey);
  const ro = new ResizeObserver(() => { v.dirty = true; });
  ro.observe(v.stage);
  paintBar(v);
  paintChat(v);
  const loop = () => { if (v.disposed) return; v.raf = requestAnimationFrame(loop); if (v.dirty) { v.dirty = false; paint(v); } };
  loop();
  return () => { v.disposed = true; cancelAnimationFrame(v.raf); ro.disconnect(); document.removeEventListener("keydown", onKey); };
}

function fitIn(x: number, y: number, W: number, H: number, iw: number, ih: number): DOMRect {
  const k = Math.min(W / iw, H / ih);
  return new DOMRect(x + (W - iw * k) / 2, y + (H - ih * k) / 2, iw * k, ih * k);
}

/** The rectangle of the picture that takes the drawing; in side by side, the left one. */
function rect(v: ImageView): DOMRect {
  const W = v.canvas.width, H = v.canvas.height;
  const iw = v.img.naturalWidth || 16, ih = v.img.naturalHeight || 9;
  return v.other && v.mode === "side" ? fitIn(0, 0, W / 2 - 3, H, iw, ih) : fitIn(0, 0, W, H, iw, ih);
}

function paint(v: ImageView) {
  const { canvas, ctx, img, other } = v;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(v.stage.clientWidth * dpr), ch = Math.round(v.stage.clientHeight * dpr);
  if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
  ctx.fillStyle = tok("--stage");
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!img.complete || !img.naturalWidth) return;
  const r = rect(v);
  ctx.drawImage(img, r.x, r.y, r.width, r.height);
  if (other?.complete && other.naturalWidth) {
    if (v.mode === "side") {
      const b = fitIn(canvas.width / 2 + 3, 0, canvas.width / 2 - 3, canvas.height, other.naturalWidth, other.naturalHeight);
      ctx.drawImage(other, b.x, b.y, b.width, b.height);
    } else {
      const x = r.x + r.width * v.wipe;
      ctx.save();
      ctx.beginPath(); ctx.rect(x, r.y, r.x + r.width - x, r.height); ctx.clip();
      ctx.drawImage(other, r.x, r.y, r.width, r.height);
      ctx.restore();
      ctx.fillStyle = tok("--text");
      ctx.fillRect(x - dpr, r.y, 2 * dpr, r.height);
    }
  }
  drawShapes(ctx, v.draw.shapes(), r.width, r.height, r.x, r.y);
}

/** The pointer on the canvas: it draws, or it moves the wipe. */
function listen(v: ImageView) {
  const { canvas } = v;
  const norm = (e: PointerEvent): [number, number] => {
    const b = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, r = rect(v);
    return [((e.clientX - b.left) * dpr - r.x) / r.width, ((e.clientY - b.top) * dpr - r.y) / r.height];
  };
  let pressed = false, wiping = false;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pressed = true;
    if (!v.draw.down(norm(e)) && v.other && v.mode === "wipe") { wiping = true; v.wipe = Math.max(0, Math.min(1, norm(e)[0])); v.dirty = true; }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (wiping) { v.wipe = Math.max(0, Math.min(1, norm(e)[0])); v.dirty = true; return; }
    v.draw.move(norm(e), pressed);
  });
  canvas.addEventListener("pointerup", () => { pressed = false; wiping = false; v.draw.up(); });
}

function setOther(v: ImageView, id: string) {
  v.otherId = id;
  const o = v.src.others?.find((x) => x.id === id);
  v.other = null;
  if (o) {
    const other = new Image();
    other.onload = () => { v.dirty = true; };
    other.src = o.url;
    v.other = other;
  }
  v.dirty = true;
  paintBar(v);
}

function paintBar(v: ImageView) {
  const { src, draw } = v;
  clear(v.bar,
    src.back ? h("button.small", { onclick: src.back.go }, `◀ ${src.back.label}`) : null,
    draw.bar,
    h("span.spacer"),
    src.others?.length ? h("select.input.small-select", { onchange: (e: Event) => setOther(v, (e.target as HTMLSelectElement).value) },
      h("option", { value: "" }, "compare with…"),
      src.others.map((o) => h("option", { value: o.id, selected: v.otherId === o.id }, o.title))) : null,
    v.other ? (["side", "wipe"] as const).map((m) => h(`button.small${v.mode === m ? ".on" : ""}`, { onclick: () => { v.mode = m; if (m === "wipe" && draw.active) draw.setTool(draw.tool); v.dirty = true; paintBar(v); } }, m)) : null,
    src.downloadUrl ? h("a.small", { href: src.downloadUrl }, "⇩ download") : null);
}

function paintChat(v: ImageView) {
  const t = currentThread();
  const n = v.draw.draft.length;
  clear(v.chat,
    t ? h("button.primary", { title: "put the picture with the drawing into the chat; write your words there", onclick: async () => {
      const d = await act(() => post(`/api/projects/${state.projectId}/drawovers`, Note, { ...v.src.base, threadId: t.id, shapes: v.draw.draft }));
      if (!d) return;
      addToChat(t.id, { kind: "drawover", id: d.id, label: `${v.src.label}${n ? ` · ${n} shape${n > 1 ? "s" : ""}` : ""}`, thumb: mediaUrl(`/api/drawovers/${d.id}/image`) });
      v.draw.clear();
    } }, "→ add to chat") : null);
}
