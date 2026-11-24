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
export function itemSource(item: any, others: any[] = []): ImageSource {
  return {
    url: mediaUrl(`/api/space/${item.id}/file`),
    label: item.title,
    base: { itemId: item.id },
    downloadUrl: mediaUrl(`/api/space/${item.id}/file?download=1`),
    others: others.map((o) => ({ id: o.id, title: o.title, url: mediaUrl(`/api/space/${o.id}/file`) })),
  };
}

export function mountImage(el: HTMLElement, src: ImageSource): () => void {
  let disposed = false;
  let dirty = true;
  const img = new Image();
  img.onload = () => { dirty = true; };
  img.src = src.url;
  let other: HTMLImageElement | null = null;
  let otherId = "";
  let mode: "side" | "wipe" = "side";
  let wipe = 0.5;
  const draw = new Drawing(() => { dirty = true; paintChat(); }, "pen", () => paintBar());

  const canvas = h("canvas.player") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const stage = h("div.stage", null, canvas);
  const bar = h("div.tools");
  const chat = h("div.add-chat");
  clear(el, h("div.review", null, h("div.review-main.single", null, h("div.review-left", null, stage, bar, chat))));

  function fitIn(x: number, y: number, W: number, H: number, iw: number, ih: number): DOMRect {
    const k = Math.min(W / iw, H / ih);
    return new DOMRect(x + (W - iw * k) / 2, y + (H - ih * k) / 2, iw * k, ih * k);
  }

  /** The rectangle of the picture that takes the drawing; in side by side, the left one. */
  function rect(): DOMRect {
    const W = canvas.width, H = canvas.height;
    const iw = img.naturalWidth || 16, ih = img.naturalHeight || 9;
    return other && mode === "side" ? fitIn(0, 0, W / 2 - 3, H, iw, ih) : fitIn(0, 0, W, H, iw, ih);
  }

  function paint() {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
    if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!img.complete || !img.naturalWidth) return;
    const r = rect();
    ctx.drawImage(img, r.x, r.y, r.width, r.height);
    if (other?.complete && other.naturalWidth) {
      if (mode === "side") {
        const b = fitIn(canvas.width / 2 + 3, 0, canvas.width / 2 - 3, canvas.height, other.naturalWidth, other.naturalHeight);
        ctx.drawImage(other, b.x, b.y, b.width, b.height);
      } else {
        const x = r.x + r.width * wipe;
        ctx.save();
        ctx.beginPath(); ctx.rect(x, r.y, r.x + r.width - x, r.height); ctx.clip();
        ctx.drawImage(other, r.x, r.y, r.width, r.height);
        ctx.restore();
        ctx.fillStyle = "#f5f5f5";
        ctx.fillRect(x - dpr, r.y, 2 * dpr, r.height);
      }
    }
    drawShapes(ctx, draw.shapes(), r.width, r.height, r.x, r.y);
  }

  let raf = 0;
  const loop = () => { if (disposed) return; raf = requestAnimationFrame(loop); if (dirty) { dirty = false; paint(); } };

  const norm = (e: PointerEvent): [number, number] => {
    const b = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, r = rect();
    return [((e.clientX - b.left) * dpr - r.x) / r.width, ((e.clientY - b.top) * dpr - r.y) / r.height];
  };
  let pressed = false, wiping = false;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pressed = true;
    if (!draw.down(norm(e)) && other && mode === "wipe") { wiping = true; wipe = Math.max(0, Math.min(1, norm(e)[0])); dirty = true; }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (wiping) { wipe = Math.max(0, Math.min(1, norm(e)[0])); dirty = true; return; }
    draw.move(norm(e), pressed);
  });
  canvas.addEventListener("pointerup", () => { pressed = false; wiping = false; draw.up(); });

  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (draw.key(e)) e.preventDefault();
  };
  document.addEventListener("keydown", onKey);

  function setOther(id: string) {
    otherId = id;
    const o = src.others?.find((x) => x.id === id);
    other = null;
    if (o) {
      other = new Image();
      other.onload = () => { dirty = true; };
      other.src = o.url;
    }
    dirty = true;
    paintBar();
  }

  function paintBar() {
    clear(bar,
      src.back ? h("button.small", { onclick: src.back.go }, `◀ ${src.back.label}`) : null,
      draw.bar,
      h("span.spacer"),
      src.others?.length ? h("select.input.small-select", { onchange: (e: Event) => setOther((e.target as HTMLSelectElement).value) },
        h("option", { value: "" }, "compare with…"),
        src.others.map((o) => h("option", { value: o.id, selected: otherId === o.id }, o.title))) : null,
      other ? (["side", "wipe"] as const).map((m) => h(`button.small${mode === m ? ".on" : ""}`, { onclick: () => { mode = m; if (m === "wipe" && draw.active) draw.setTool(draw.tool); dirty = true; paintBar(); } }, m)) : null,
      src.downloadUrl ? h("a.small", { href: src.downloadUrl }, "⇩ download") : null);
  }

  function paintChat() {
    const t = currentThread();
    const n = draw.draft.length;
    clear(chat,
      h("span.dim", null, n ? `${n} shape${n > 1 ? "s" : ""} drawn` : "draw on it, or send the plain picture"),
      h("span.spacer"),
      t ? h("button.primary", { title: "put the picture with the drawing into the chat; write your words there", onclick: async () => {
        const d = await act(() => post(`/api/projects/${state.projectId}/drawovers`, { ...src.base, threadId: t.id, shapes: draw.draft }));
        if (!d) return;
        addToChat(t.id, { kind: "drawover", id: d.id, label: `${src.label}${n ? ` · ${n} shape${n > 1 ? "s" : ""}` : ""}`, thumb: mediaUrl(`/api/drawovers/${d.id}/image`) });
        draw.clear();
      } }, "→ add to chat") : null);
  }

  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(stage);
  paintBar();
  paintChat();
  loop();
  return () => { disposed = true; cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener("keydown", onKey); };
}
