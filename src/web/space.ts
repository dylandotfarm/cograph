/**
 * The space of a thread: a free canvas of cards. The agent puts there what a
 * person should review (renders, files, a board, a live preview, a text), and
 * a person adds references by dropping files on it. Each card opens into a
 * focus view to play it, draw on it and write notes. One button sends all of
 * the feedback to the agent.
 */
import { h, clear, act, toast } from "./dom.js";
import { get, post, api, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { mountReview } from "./review.js";
import { mountBoard } from "./board.js";
import { mountPreview } from "./preview.js";
import { mountImage, itemSource } from "./image.js";
import { addToChat, addFileToChat } from "./thread.js";
import { renderShotFrame, renderTimelineFrame, sceneShot } from "../format/render.js";
import { buildTarget } from "../format/timeline.js";
import { parseTarget, type Project } from "../format/types.js";
import { drawShapes, type Shape } from "../format/annotate.js";
import { Drawing } from "./draw.js";
import { loadProjectFonts } from "./fonts.js";

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function kindLabel(it: any): string {
  if (it.kind === "media") return it.meta.class;
  return it.kind;
}

const canvasEnv = (images: Map<string, HTMLImageElement>) => ({
  createCanvas: (w: number, hh: number) => Object.assign(document.createElement("canvas"), { width: w, height: hh }),
  image: (p: string) => { const i = images.get(p); return i?.complete && i.naturalWidth ? i : null; },
});

export function mountSpace(el: HTMLElement): () => void {
  let disposed = false;
  let items: any[] = [];
  let notes: any[] = [];
  let source: Project | null = null;
  const images = new Map<string, HTMLImageElement>();
  let view = { x: 30, y: 30, k: 0.8 };
  let focus: { item: any; unmount: () => void } | null = null;
  const savedView = new Map<string, typeof view>();

  const bar = h("div.space-bar");
  const world = h("div.space-world");
  // Drawing on the canvas itself: an overlay in screen pixels, with shapes in
  // units of 1000 canvas pixels, so the shared tools work here too.
  const inkCanvas = h("canvas.space-ink") as HTMLCanvasElement;
  const stage = h("div.space-stage", null, world, inkCanvas);
  const UNIT = 1000;
  const ink = new Drawing(() => { paintInk(); paintBar(); }, "none", (t) => { stage.classList.toggle("drawing", t !== "none"); paintBar(); });
  const focusEl = h("div.space-focus");
  const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
  clear(el, h("div.space", null, bar, stage, focusEl, fileInput));
  focusEl.hidden = true;

  const t = () => currentThread();
  const viewKey = () => `cograph-space-view:${t()?.id ?? ""}`;
  let saveTimer: number | null = null;
  const applyView = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    markBig();
    paintInk();
    // Keep the pan and the zoom of each space, for the next visit.
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => localStorage.setItem(viewKey(), JSON.stringify(view)), 300);
  };
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey()) ?? "null");
    if (saved && Number.isFinite(saved.k)) view = saved;
  } catch { /* no saved view */ }
  const hadView = !!localStorage.getItem(viewKey());

  // ------------------------------------------------------------ data

  async function load() {
    const th = t();
    if (!th) return;
    const [its, ns, src] = await Promise.all([
      get(`/api/threads/${th.id}/space`),
      get(`/api/projects/${state.projectId}/notes?thread=${th.id}`),
      get(`/api/projects/${state.projectId}/source?thread=${th.id}`).catch(() => null),
    ]);
    if (disposed) return;
    items = its;
    notes = ns;
    source = src?.project ?? null;
    // Board and preview cards draw text: load the fonts of the project first, then draw them again.
    loadProjectFonts(source, state.projectId!, th.id).then(() => {
      if (disposed) return;
      for (const it of items) if (it.kind === "board" || it.kind === "preview") {
        const c = cardEls.get(it.id)?.querySelector("canvas.card-canvas") as HTMLCanvasElement | null;
        if (c) drawThumb(it, c);
      }
    });
    for (const path of Object.keys(source?.assets.assets ?? {})) {
      if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(path) || images.has(path)) continue;
      const img = new Image();
      img.src = mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(path)}&thread=${th.id}`);
      images.set(path, img);
    }
    paintBar();
    paintCards();
    if (focus) {
      const fresh = items.find((x) => x.id === focus!.item.id);
      if (!fresh) closeFocus();
    }
  }

  // ------------------------------------------------------------ the bar

  function paintBar() {
    const th = t();
    if (!th) return;

    const closed = th.state === "merged" || th.state === "archived";
    clear(bar,
      focus
        ? [h("button.small", { onclick: closeFocus, title: "back to the space (esc)" }, "◀ space"), h("span.ftitle", null, ` ${focus.item.title} `), h("span.dim", null, kindLabel(focus.item))]
        : [h("span.stitle", null, "space"), h("span.dim", null, ` · ${items.length} item${items.length === 1 ? "" : "s"} · drop or paste files here; double-click a card to open it; → puts a card in the chat`)],
      h("span.spacer"),
      !focus && !closed ? [
        ink.bar,
        ink.draft.length ? h("button.primary.small", { title: "a drawing on one card becomes a drawover on that card; a drawing across the canvas goes as a snapshot", onclick: inkToChat }, "→ add to chat") : null,
        h("button.small", { onclick: () => fileInput.click(), title: "add an image, a video, a sound or any file" }, "+ file"),
        h("button.small", { onclick: addText }, "+ text"),
        h("button.small", { onclick: fit }, "fit"),
      ] : null,
      null);
  }

  async function addText() {
    const th = t();
    if (!th) return;
    const text = prompt("Text for the card:");
    if (!text?.trim()) return;
    const c = center();
    const it = await act(() => post(`/api/threads/${th.id}/space`, { kind: "text", title: text.slice(0, 40), meta: { text }, x: c[0], y: c[1], w: 320 }));
    if (it) toChat(it);
  }

  /** Put a card into the chat composer, to go with the next message. */
  function toChat(it: any) {
    const th = t();
    if (!th) return;
    const thumb = it.kind === "media" && it.meta?.class === "image" ? mediaUrl(`/api/space/${it.id}/file`)
      : it.render?.status === "done" ? mediaUrl(`/api/renders/${it.render.id}/file/frames/00000.jpg`) : undefined;
    addToChat(th.id, { kind: "item", id: it.id, label: it.title, thumb });
  }

  function center(): [number, number] {
    return [(stage.clientWidth / 2 - view.x) / view.k - 160, (stage.clientHeight / 2 - view.y) / view.k - 100];
  }

  async function uploadFiles(files: File[], at?: [number, number]) {
    const th = t();
    if (!th) return;
    let i = 0;
    for (const f of files) {
      const p = at ?? center();
      const q = new URLSearchParams({ name: f.name, x: String(Math.round(p[0] + i * 30)), y: String(Math.round(p[1] + i * 30)) });
      i++;
      const it = await act(async () => {
        const res = await fetch(`/api/threads/${th.id}/space/file?${q}`, { method: "POST", body: f, headers: { "content-type": "application/octet-stream" } });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error);
        return j;
      });
      // What a person adds goes to the agent with the next message.
      if (it) toChat(it);
    }
  }
  fileInput.addEventListener("change", () => { uploadFiles(Array.from(fileInput.files ?? [])); fileInput.value = ""; });
  // Paste a screenshot (or any file) from the clipboard into the space.
  const onPaste = (e: ClipboardEvent) => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (focus || tag === "INPUT" || tag === "TEXTAREA") return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    uploadFiles(files.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `pasted-${stamp}${i ? `-${i}` : ""}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }))));
  };
  document.addEventListener("paste", onPaste);

  // ------------------------------------------------------------ cards

  function poster(it: any): HTMLElement {
    const r = it.render;
    if (it.kind === "text") return h("div.card-text", { style: { background: it.meta.color ?? "#3a3220" } }, it.meta.text);
    if (it.kind === "render" || (it.kind === "media" && (it.meta.class === "video" || it.meta.class === "audio"))) {
      if (!r) return h("div.card-empty", null, "the render is gone");
      if (r.status !== "done") {
        const pct = Math.round((r.progress ?? 0) * 100);
        return h("div.card-empty", null, r.status === "failed" ? h("span.err", null, `failed: ${r.error ?? ""}`) : `${r.status}… ${pct}%`);
      }
      const mid = Math.floor((r.info?.frames ?? 1) / 2);
      const media = h("div.card-media", null,
        h("img", { src: mediaUrl(`/api/renders/${r.id}/file/frames/${String(mid).padStart(5, "0")}.jpg`), loading: "lazy", draggable: "false" }),
        h("span.badge", null, `▶ ${r.info?.frames ?? "?"} frames${r.info?.hasAudio ? " ♪" : ""}`),
        r.checks && it.kind === "render" ? h(`span.badge.right.${r.checks.status}`, null, `checks ${r.checks.status}`) : null,
        r.review && r.review !== "none" ? h(`span.badge.bottom.review-state.${r.review}`, null, r.review) : null);
      // Zoomed in far enough, a card plays where it is, with no need to open it.
      if (r.info?.width) {
        const playBtn = h("button.card-play", { title: "play here" }, "▶") as HTMLButtonElement;
        playBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
        playBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const v = h("video", { src: mediaUrl(`/api/renders/${r.id}/file/video.mp4`), controls: true, autoplay: true, playsinline: true, preload: "auto" }) as HTMLVideoElement;
          v.dataset.fps = String(r.info.rate ? r.info.rate[0] / r.info.rate[1] : 30);
          v.addEventListener("pointerdown", (ev) => ev.stopPropagation());
          v.addEventListener("dblclick", (ev) => ev.stopPropagation());
          media.querySelector("img")?.replaceWith(v);
          playBtn.remove();
        });
        media.append(playBtn);
      }
      return media;
    }
    if (it.kind === "media" && it.meta.class === "image") {
      const shapes = notes.filter((n) => n.item_id === it.id && !n.parent_id && n.status !== "resolved").flatMap((n) => n.shapes);
      const img = h("img", { src: mediaUrl(`/api/space/${it.id}/file`), loading: "lazy", draggable: "false" }) as HTMLImageElement;
      const wrap = h("div.card-media", null, img);
      if (shapes.length) {
        // The drawings of the open notes, over the image.
        const c = h("canvas.card-overlay") as HTMLCanvasElement;
        img.addEventListener("load", () => {
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          drawShapes(c.getContext("2d"), shapes, c.width, c.height);
        });
        wrap.append(c);
      }
      return wrap;
    }
    if (it.kind === "media") return h("div.card-file", null, h("div.big", null, "▤"), h("div", null, it.meta.name), h("div.dim", null, size(it.meta.size ?? 0)),
      h("a.small", { href: mediaUrl(`/api/space/${it.id}/file?download=1`), onclick: (e: Event) => e.stopPropagation() }, "⇩ download"));
    if (it.kind === "board" || it.kind === "preview") {
      const c = h("canvas.card-canvas") as HTMLCanvasElement;
      requestAnimationFrame(() => drawThumb(it, c));
      return h("div.card-media", null, c, it.kind === "preview" ? h("span.badge", null, "● live") : null);
    }
    return h("div.card-empty", null, it.kind);
  }

  function drawThumb(it: any, c: HTMLCanvasElement) {
    if (!source) return;
    const pf = source.project;
    const W = 480, H = Math.round((pf.height * W) / pf.width);
    c.width = W; c.height = H;
    const x = c.getContext("2d")!;
    x.fillStyle = "#101010"; x.fillRect(0, 0, W, H);
    try {
      if (it.kind === "preview") {
        const target = parseTarget(it.ref);
        if (!target) return;
        const b = buildTarget(source, target);
        renderTimelineFrame(x, pf, b.timeline, Math.floor(b.timeline.duration / 2), canvasEnv(images), W / pf.width);
      } else {
        const board = source.boards[it.ref];
        if (!board) { x.fillStyle = "#a3a3a3"; x.font = "16px monospace"; x.fillText(`no board "${it.ref}"`, 12, 30); return; }
        const frames = board.frames.map((f) => board.frameMap[f]).filter(Boolean).slice(0, 6);
        const cols = Math.min(3, frames.length), rows = Math.ceil(frames.length / cols);
        const cw = W / cols, chh = H / rows;
        frames.forEach((fr, i) => {
          const cx = (i % cols) * cw, cy = Math.floor(i / cols) * chh;
          const off = document.createElement("canvas");
          off.width = Math.round(cw - 6); off.height = Math.round((off.width * pf.height) / pf.width);
          if (fr.scene) renderShotFrame(off.getContext("2d"), { project: pf, shot: sceneShot(fr), frame: fr.scene.frame ?? 0, env: canvasEnv(images), scale: off.width / pf.width });
          x.drawImage(off, cx + 3, cy + (chh - off.height) / 2);
        });
      }
    } catch (e: any) {
      x.fillStyle = "#f8b4b4"; x.font = "14px monospace"; x.fillText(String(e?.message ?? e).slice(0, 60), 10, 24);
    }
  }

  const cardEls = new Map<string, HTMLElement>();
  function paintCards() {
    world.replaceChildren();
    cardEls.clear();
    for (const it of items) {
      const el = card(it);
      cardEls.set(it.id, el);
      world.append(el);
    }
    applyView();
  }

  /** A card that is large on the screen can play in place. */
  function markBig() {
    for (const it of items) cardEls.get(it.id)?.classList.toggle("big", it.w * view.k >= 300);
  }

  function card(it: any): HTMLElement {
    const itemNotes = notes.filter((n) => !n.parent_id && (n.item_id === it.id || (it.render && n.render_id === it.render.id) || (it.kind === "board" && n.board === it.ref)));
    const open = itemNotes.filter((n) => n.status === "open" || n.status === "sent").length;
    const canChange = !(t()?.state === "merged" || t()?.state === "archived");
    const el = h(`div.card.k-${it.kind}${it.author_kind === "person" ? ".by-person" : ""}`, { style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px` } },
      h("div.card-head", null,
        h("span.ckind", null, kindLabel(it)),
        h("span.ctitle", { title: it.title }, it.title),
        open ? h("span.cnotes", null, `✎${open}`) : null,
        h("span.cby", null, it.created_by),
        h("button.x", { title: "put it in the chat, to go with your next message", onclick: (e: Event) => { e.stopPropagation(); toChat(it); } }, "→"),
        h("button.x", { title: "open (double-click)", onclick: (e: Event) => { e.stopPropagation(); openFocus(it); } }, "⤢"),
        canChange ? h("button.x", { title: "remove from the space", onclick: (e: Event) => {
          e.stopPropagation();
          if (confirm(`Remove "${it.title}" from the space?`)) act(() => api("DELETE", `/api/space/${it.id}`));
        } }, "×") : null),
      poster(it),
      it.meta?.note ? h("div.card-note", null, it.meta.note) : null,
      h("div.card-resize", { title: "drag to resize" }));
    el.addEventListener("dblclick", () => openFocus(it));
    // Drag the head to move the card; drag the corner to resize it.
    const head = el.querySelector(".card-head") as HTMLElement;
    const grip = el.querySelector(".card-resize") as HTMLElement;
    const drag = (handle: HTMLElement, mode: "move" | "size") => {
      let start: { x: number; y: number; ix: number; iy: number; iw: number } | null = null;
      handle.addEventListener("pointerdown", (e) => {
        if ((e.target as HTMLElement).tagName === "BUTTON" || !canChange) return;
        e.stopPropagation();
        handle.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w };
      });
      handle.addEventListener("pointermove", (e) => {
        if (!start) return;
        const dx = (e.clientX - start.x) / view.k, dy = (e.clientY - start.y) / view.k;
        if (mode === "move") { it.x = start.ix + dx; it.y = start.iy + dy; el.style.left = `${it.x}px`; el.style.top = `${it.y}px`; }
        else { it.w = Math.max(160, start.iw + dx); el.style.width = `${it.w}px`; }
      });
      handle.addEventListener("pointerup", () => {
        if (!start) return;
        const moved = it.x !== start.ix || it.y !== start.iy || it.w !== start.iw;
        start = null;
        if (moved) act(() => api("PATCH", `/api/space/${it.id}`, { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w) }));
      });
    };
    drag(head, "move");
    drag(grip, "size");
    return el;
  }

  // ------------------------------------------------------------ drawing on the canvas

  function paintInk() {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(stage.clientWidth * dpr), H = Math.round(stage.clientHeight * dpr);
    if (inkCanvas.width !== W || inkCanvas.height !== H) { inkCanvas.width = W; inkCanvas.height = H; }
    const x = inkCanvas.getContext("2d")!;
    x.clearRect(0, 0, W, H);
    const k = view.k * dpr;
    drawShapes(x, ink.shapes(), UNIT * k, UNIT * k, view.x * dpr, view.y * dpr);
  }

  /** A point on the canvas, in units of 1000 canvas pixels. */
  function inkPoint(e: PointerEvent): [number, number] {
    const r = stage.getBoundingClientRect();
    return [((e.clientX - r.left - view.x) / view.k) / UNIT, ((e.clientY - r.top - view.y) / view.k) / UNIT];
  }

  let inking = false;
  inkCanvas.addEventListener("pointerdown", (e) => { inkCanvas.setPointerCapture(e.pointerId); inking = true; ink.down(inkPoint(e)); });
  inkCanvas.addEventListener("pointermove", (e) => ink.move(inkPoint(e), inking));
  inkCanvas.addEventListener("pointerup", () => { inking = false; ink.up(); });

  /** The rectangle of the picture of a card, in canvas pixels. */
  function pictureRect(it: any): DOMRect | null {
    const el = cardEls.get(it.id);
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

  async function inkToChat() {
    const th = t();
    if (!th || !ink.draft.length) return;
    const shapes = ink.draft;
    const boxes = shapes.map(shapeBox);
    const all = boxes.reduce((a, b) => {
      const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
      return new DOMRect(x0, y0, Math.max(a.right, b.right) - x0, Math.max(a.bottom, b.bottom) - y0);
    });
    // On one card: a drawover on that card, so its JSON names real pixels.
    const inside = (b: DOMRect, r: DOMRect) => {
      const ix = Math.max(0, Math.min(b.right, r.right) - Math.max(b.x, r.x)), iy = Math.max(0, Math.min(b.bottom, r.bottom) - Math.max(b.y, r.y));
      const area = Math.max(1, b.width * b.height);
      return (ix * iy) / area >= 0.6 || (b.width < 2 && b.height < 2 && ix >= 0 && iy >= 0 && b.x >= r.x && b.x <= r.right && b.y >= r.y && b.y <= r.bottom);
    };
    const target = items.find((it) => {
      const r = pictureRect(it);
      return r && (it.kind === "render" || (it.kind === "media" && (it.meta.class === "image" || it.render))) && inside(all, r);
    });
    if (target) {
      const r = pictureRect(target)!;
      const local = shapes.map((s) => toPicture(s, r));
      const v = cardEls.get(target.id)?.querySelector("video") as HTMLVideoElement | null;
      const rr = target.render;
      const frame = rr ? (v ? Math.round(v.currentTime * Number(v.dataset.fps ?? 30)) : Math.floor((rr.info?.frames ?? 1) / 2)) : null;
      const body: any = { threadId: th.id, itemId: target.id, shapes: local };
      if (frame !== null) { body.frameIn = frame; body.frameOut = frame; }
      const d = await act(() => post(`/api/projects/${state.projectId}/drawovers`, body));
      if (!d) return;
      addToChat(th.id, { kind: "drawover", id: d.id, label: `${target.title}${frame !== null ? ` · frame ${frame}` : ""} · ${local.length} shape${local.length > 1 ? "s" : ""}`, thumb: mediaUrl(`/api/drawovers/${d.id}/image`) });
      ink.clear();
      return;
    }
    // Across cards or on the empty canvas: a snapshot of the region, as an image file.
    const pad = 40;
    const reg = new DOMRect(all.x - pad, all.y - pad, all.width + pad * 2, all.height + pad * 2);
    const scale = Math.min(2, 1600 / Math.max(reg.width, reg.height));
    const c = document.createElement("canvas");
    c.width = Math.round(reg.width * scale); c.height = Math.round(reg.height * scale);
    const x = c.getContext("2d")!;
    x.fillStyle = "#101010"; x.fillRect(0, 0, c.width, c.height);
    x.setTransform(scale, 0, 0, scale, -reg.x * scale, -reg.y * scale);
    for (const it of items) {
      const el = cardEls.get(it.id);
      if (!el) continue;
      const cr = new DOMRect(it.x, it.y, el.offsetWidth, el.offsetHeight);
      if (cr.right < reg.x || cr.x > reg.right || cr.bottom < reg.y || cr.y > reg.bottom) continue;
      x.fillStyle = "#1b1b1b"; x.fillRect(cr.x, cr.y, cr.width, cr.height);
      x.fillStyle = "#a3a3a3"; x.font = "14px monospace"; x.fillText(it.title, cr.x + 6, cr.y + 14);
      const pr = pictureRect(it);
      const pic = el.querySelector(".card-media img, .card-media canvas, .card-media video") as any;
      if (pr && pic) { try { x.drawImage(pic, pr.x, pr.y, pr.width, pr.height); } catch { /* not loaded */ } }
      if (it.kind === "text") { x.fillStyle = "#f5f0e0"; x.fillText(String(it.meta.text).slice(0, 80), cr.x + 8, cr.y + 40); }
    }
    x.setTransform(1, 0, 0, 1, 0, 0);
    drawShapes(x, shapes, UNIT * scale, UNIT * scale, -reg.x * scale, -reg.y * scale);
    const blob: Blob | null = await new Promise((res) => c.toBlob(res, "image/png"));
    if (!blob) return;
    addFileToChat(new File([blob], `canvas-drawing-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, { type: "image/png" }));
    ink.clear();
  }

  // ------------------------------------------------------------ pan, zoom, drop

  let pan: { x: number; y: number; vx: number; vy: number } | null = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.target !== stage && e.target !== world) return;
    stage.setPointerCapture(e.pointerId);
    pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pan) return;
    view.x = pan.vx + e.clientX - pan.x;
    view.y = pan.vy + e.clientY - pan.y;
    applyView();
  });
  stage.addEventListener("pointerup", () => { pan = null; });
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k2 = Math.max(0.1, Math.min(3, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = mx - ((mx - view.x) * k2) / view.k;
    view.y = my - ((my - view.y) * k2) / view.k;
    view.k = k2;
    applyView();
  }, { passive: false });
  stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("drop"); });
  stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    stage.classList.remove("drop");
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    const r = stage.getBoundingClientRect();
    uploadFiles(files, [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k]);
  });

  function fit() {
    if (!items.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of items) { x0 = Math.min(x0, it.x); y0 = Math.min(y0, it.y); x1 = Math.max(x1, it.x + it.w); y1 = Math.max(y1, it.y + it.w * 0.7); }
    const W = stage.clientWidth, H = stage.clientHeight;
    view.k = Math.max(0.1, Math.min(1.2, Math.min((W - 40) / (x1 - x0), (H - 40) / (y1 - y0))));
    view.x = 20 - x0 * view.k;
    view.y = 20 - y0 * view.k;
    applyView();
  }

  // ------------------------------------------------------------ focus

  function openFocus(it: any) {
    closeFocus();
    savedView.set("v", { ...view });
    clear(focusEl);
    const body = h("div.focus-body");
    focusEl.append(body);
    let unmount: () => void = () => {};
    if (it.kind === "render" || (it.kind === "media" && it.render)) {
      unmount = mountReview(body, { renderId: it.render?.id ?? it.ref, itemId: it.id, fileItem: it.kind === "media" });
    } else if (it.kind === "media" && it.meta.class === "image") {
      unmount = mountImage(body, itemSource(it, items.filter((x) => x.kind === "media" && x.meta.class === "image" && x.id !== it.id)));
    } else if (it.kind === "board") {
      state.boardId = it.ref;
      unmount = mountBoard(body, { itemId: it.id });
    } else if (it.kind === "preview") {
      unmount = mountPreview(body, { target: it.ref });
    } else if (it.kind === "text") {
      body.append(h("div.focus-text", null, it.meta.text));
    } else {
      body.append(h("div.focus-file", null, h("div.big", null, "▤"), h("h3", null, it.meta.name), h("div.dim", null, `${it.meta.mime} · ${size(it.meta.size ?? 0)}`),
        h("a.button", { href: mediaUrl(`/api/space/${it.id}/file?download=1`) }, "⇩ download")));
    }
    focus = { item: it, unmount };
    stage.hidden = true;
    focusEl.hidden = false;
    paintBar();
  }

  function closeFocus() {
    if (!focus) return;
    focus.unmount();
    focus = null;
    focusEl.replaceChildren();
    focusEl.hidden = true;
    stage.hidden = false;
    paintBar();
    load();
  }

  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Escape" && focus) { closeFocus(); return; }
    // The drawing keys work on the canvas when no card is open.
    if (!focus && ink.key(e)) e.preventDefault();
  };
  document.addEventListener("keydown", onKey);

  let reloadTimer: number | null = null;
  const reload = () => {
    if (reloadTimer) return;
    reloadTimer = window.setTimeout(() => { reloadTimer = null; if (!disposed) load(); }, 150);
  };
  function focusRender(renderId: string) {
    const it = items.find((x) => x.render?.id === renderId || (x.kind === "render" && x.ref === renderId));
    if (it) { state.renderId = null; openFocus(it); }
  }
  const ro = new ResizeObserver(() => paintInk());
  ro.observe(stage);
  const off = onEvent((e) => {
    if (e.type === "focus-render") { focusRender(e.renderId); return; }
    if (e.type === "focus-item") { const it = items.find((x) => x.id === e.itemId); if (it) openFocus(it); return; }
    if (e.threadId !== state.threadId) return;
    if (e.type === "space" || e.type === "note" || e.type === "change") { if (!focus) reload(); else load(); }
    if (e.type === "render") {
      const it = items.find((x) => x.render?.id === e.render?.id);
      if (it) { it.render = e.render; if (!focus) paintCards(); }
    }
  });
  applyView();
  load().then(() => { if (items.length && !hadView) fit(); if (state.renderId) focusRender(state.renderId); }).catch((e) => toast(String(e?.message ?? e), "error"));
  return () => { disposed = true; ro.disconnect(); focus?.unmount(); off(); document.removeEventListener("keydown", onKey); document.removeEventListener("paste", onPaste); };
}
