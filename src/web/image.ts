/**
 * The focus view of an image in a thread space: zoom and pan, draw on it,
 * and write notes. A note keeps its drawing in coordinates from 0 to 1 of the
 * image, like a note on a frame.
 */
import { h, clear, act, box } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent } from "./state.js";
import { drawShapes, type Shape } from "../format/annotate.js";

type Tool = "none" | "pen" | "arrow" | "box" | "ellipse" | "text";
const COLORS = ["#ef4444", "#f59e0b", "#10b981", "#7c87ff", "#f5f5f5"];

export function mountImage(el: HTMLElement, item: any, others: any[] = []): () => void {
  let disposed = false;
  let notes: any[] = [];
  let tool: Tool = "pen";
  let color = COLORS[0];
  let draft: Shape[] = [];
  let drawing: Shape | null = null;
  let selected: string | null = null;
  let dirty = true;
  const img = new Image();
  img.onload = () => { dirty = true; };
  img.src = mediaUrl(`/api/space/${item.id}/file`);
  // Another image of the space, to compare with: side by side, or a wipe.
  let other: HTMLImageElement | null = null;
  let otherItem: any = null;
  let mode: "side" | "wipe" = "side";
  let wipe = 0.5;

  const canvas = h("canvas.player") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const stage = h("div.stage", null, canvas);
  const tools = h("div.tools");
  const form = h("div.note-form");
  const list = h("div.notes");
  clear(el, h("div.review", null, h("div.review-main", null,
    h("div.review-left", null, stage, tools, form),
    h("div.review-right", null, box("notes", list, "notes-box")))));

  function fitIn(x: number, y: number, W: number, H: number, iw: number, ih: number): DOMRect {
    const k = Math.min(W / iw, H / ih);
    return new DOMRect(x + (W - iw * k) / 2, y + (H - ih * k) / 2, iw * k, ih * k);
  }

  /** The rectangle of the image that takes drawings; in side by side, the left one. */
  function rect(): DOMRect {
    const W = canvas.width, H = canvas.height;
    const iw = img.naturalWidth || 16, ih = img.naturalHeight || 9;
    if (other && mode === "side") return fitIn(0, 0, W / 2 - 3, H, iw, ih);
    return fitIn(0, 0, W, H, iw, ih);
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
    if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!img.complete || !img.naturalWidth) return;
    const r = rect();
    ctx.drawImage(img, r.x, r.y, r.width, r.height);
    if (other?.complete && other.naturalWidth) {
      const dpr = window.devicePixelRatio || 1;
      if (mode === "side") {
        const b = fitIn(canvas.width / 2 + 3, 0, canvas.width / 2 - 3, canvas.height, other.naturalWidth, other.naturalHeight);
        ctx.drawImage(other, b.x, b.y, b.width, b.height);
      } else {
        // The other image fills the same rectangle; the wipe shows it right of the line.
        const x = r.x + r.width * wipe;
        ctx.save();
        ctx.beginPath(); ctx.rect(x, r.y, r.x + r.width - x, r.height); ctx.clip();
        ctx.drawImage(other, r.x, r.y, r.width, r.height);
        ctx.restore();
        ctx.fillStyle = "#f5f5f5";
        ctx.fillRect(x - dpr, r.y, 2 * dpr, r.height);
      }
    }
    for (const n of notes) {
      if (n.parent_id || (n.status === "resolved" && selected !== n.id)) continue;
      ctx.globalAlpha = selected && selected !== n.id ? 0.35 : 1;
      drawShapes(ctx, n.shapes, r.width, r.height, r.x, r.y);
      ctx.globalAlpha = 1;
    }
    drawShapes(ctx, drawing ? [...draft, drawing] : draft, r.width, r.height, r.x, r.y);
  }

  let raf = 0;
  const loop = () => { if (disposed) return; raf = requestAnimationFrame(loop); if (dirty) { dirty = false; draw(); } };

  const norm = (e: PointerEvent): [number, number] => {
    const b = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, r = rect();
    return [((e.clientX - b.left) * dpr - r.x) / r.width, ((e.clientY - b.top) * dpr - r.y) / r.height];
  };
  let wiping = false;
  canvas.addEventListener("pointerdown", (e) => {
    if (tool === "none") {
      if (other && mode === "wipe") { wiping = true; canvas.setPointerCapture(e.pointerId); wipe = Math.max(0, Math.min(1, norm(e)[0])); dirty = true; }
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    const p = norm(e), w = 0.004;
    if (tool === "text") {
      const text = prompt("Text on the image:");
      if (text) { draft.push({ type: "text", x: p[0], y: p[1], text, color, size: 0.04 }); paintForm(); dirty = true; }
      return;
    }
    drawing = tool === "pen" ? { type: "pen", points: [p], color, width: w }
      : tool === "arrow" ? { type: "arrow", from: p, to: p, color, width: w }
      : { type: tool, x: p[0], y: p[1], w: 0, h: 0, color, width: w };
    dirty = true;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (wiping) { wipe = Math.max(0, Math.min(1, norm(e)[0])); dirty = true; return; }
    if (!drawing) return;
    const p = norm(e);
    if (drawing.type === "pen") drawing.points.push(p);
    else if (drawing.type === "arrow") drawing.to = p;
    else if (drawing.type === "box" || drawing.type === "ellipse") { drawing.w = p[0] - drawing.x; drawing.h = p[1] - drawing.y; }
    dirty = true;
  });
  canvas.addEventListener("pointerup", () => {
    wiping = false;
    if (!drawing) return;
    if (drawing.type === "box" || drawing.type === "ellipse") {
      if (drawing.w < 0) { drawing.x += drawing.w; drawing.w = -drawing.w; }
      if (drawing.h < 0) { drawing.y += drawing.h; drawing.h = -drawing.h; }
    }
    draft.push(drawing);
    drawing = null;
    dirty = true;
    paintForm();
  });

  function paintTools() {
    const t = (id: Tool, label: string) => h(`button.small${tool === id ? ".on" : ""}`, { onclick: () => { tool = tool === id ? "none" : id; paintTools(); } }, label);
    clear(tools, h("span.dim", null, "draw "), t("pen", "✎ pen"), t("arrow", "↗ arrow"), t("box", "▭ box"), t("ellipse", "◯ ellipse"), t("text", "T text"),
      h("span.swatches", null, COLORS.map((c) => h(`button.swatch${color === c ? ".on" : ""}`, { style: { background: c }, onclick: () => { color = c; paintTools(); } }))),
      h("button.small", { onclick: () => { draft.pop(); dirty = true; paintForm(); } }, "undo"),
      h("button.small", { onclick: () => { draft = []; dirty = true; paintForm(); } }, "clear"),
      h("span.spacer"),
      others.length ? h("select.input.small-select", { onchange: (e: Event) => setOther((e.target as HTMLSelectElement).value) },
        h("option", { value: "" }, "compare with…"),
        others.map((o) => h("option", { value: o.id, selected: otherItem?.id === o.id }, o.title))) : null,
      other ? (["side", "wipe"] as const).map((m) => h(`button.small${mode === m ? ".on" : ""}`, { onclick: () => { mode = m; tool = m === "wipe" ? "none" : tool; dirty = true; paintTools(); } }, m)) : null,
      h("a.small", { href: mediaUrl(`/api/space/${item.id}/file?download=1`) }, "⇩ download"));
  }

  function setOther(id: string) {
    otherItem = others.find((o) => o.id === id) ?? null;
    other = null;
    if (otherItem) {
      other = new Image();
      other.onload = () => { dirty = true; };
      other.src = mediaUrl(`/api/space/${otherItem.id}/file`);
      if (tool === "none" && mode === "side") tool = "pen";
    }
    dirty = true;
    paintTools();
  }

  function paintForm() {
    const ta = h("textarea.input", { rows: 2, placeholder: `Note on this image${draft.length ? ` with ${draft.length} drawn shape${draft.length > 1 ? "s" : ""}` : ""}. Enter adds it.` }) as HTMLTextAreaElement;
    const add = async () => {
      if (!ta.value.trim() && !draft.length) return;
      const n = await act(() => post(`/api/projects/${state.projectId}/notes`, { itemId: item.id, text: ta.value.trim(), shapes: draft }));
      if (n) { draft = []; selected = n.id; await load(); paintForm(); }
    };
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } });
    clear(form, ta, h("button.primary", { onclick: add }, "+ note"));
  }

  async function load() {
    notes = await get(`/api/projects/${state.projectId}/notes?item=${item.id}`);
    if (disposed) return;
    const top = notes.filter((n) => !n.parent_id);
    clear(list, top.length ? top.map((n) => h(`div.note.${n.status}${selected === n.id ? ".sel" : ""}`, { onclick: () => { selected = selected === n.id ? null : n.id; dirty = true; load(); } },
      h("div.nh", null, h("span.nauthor", null, n.author), h(`span.nstatus.${n.status}`, null, n.status), n.shapes.length ? h("span.dim", null, ` ✎${n.shapes.length}`) : null),
      h("div.ntext", null, n.text),
      notes.filter((r) => r.parent_id === n.id).map((r) => h("div.nreply", null, h("b", null, r.author), " ", r.text)),
      selected === n.id && n.status !== "resolved" ? h("div.nbtns", null, h("button.small", { onclick: (e: Event) => { e.stopPropagation(); act(() => post(`/api/notes/${n.id}/status`, { status: "resolved" })).then(load); } }, "resolve")) : null))
      : h("div.dim", null, "No notes. Draw on the image and write a note."));
    dirty = true;
  }

  const off = onEvent((e) => { if (e.type === "note" && e.threadId === state.threadId) load(); });
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(stage);
  paintTools();
  paintForm();
  loop();
  load();
  return () => { disposed = true; cancelAnimationFrame(raf); off(); ro.disconnect(); };
}
