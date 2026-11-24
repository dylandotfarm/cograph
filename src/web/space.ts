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
import { mountImage } from "./image.js";
import { renderShotFrame, renderTimelineFrame, sceneShot } from "../format/render.js";
import { buildTarget } from "../format/timeline.js";
import { parseTarget, type Project } from "../format/types.js";
import { drawShapes } from "../format/annotate.js";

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
  const stage = h("div.space-stage", null, world);
  const focusEl = h("div.space-focus");
  const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
  clear(el, h("div.space", null, bar, stage, focusEl, fileInput));
  focusEl.hidden = true;

  const t = () => currentThread();
  const viewKey = () => `cograph-space-view:${t()?.id ?? ""}`;
  let saveTimer: number | null = null;
  const applyView = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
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

  function feedbackCount() {
    const open = notes.filter((n) => !n.parent_id && n.status === "open").length;
    const files = items.filter((x) => x.author_kind === "person" && !x.sent).length;
    return { open, files };
  }

  // ------------------------------------------------------------ the bar

  function paintBar() {
    const th = t();
    if (!th) return;
    const { open, files } = feedbackCount();

    const closed = th.state === "merged" || th.state === "archived";
    const sendLabel = open || files ? `✎ send feedback: ${open} note${open === 1 ? "" : "s"}${files ? `, ${files} file${files === 1 ? "" : "s"}` : ""}` : "✎ send feedback";
    clear(bar,
      focus
        ? [h("button.small", { onclick: closeFocus, title: "back to the space (esc)" }, "◀ space"), h("span.ftitle", null, ` ${focus.item.title} `), h("span.dim", null, kindLabel(focus.item))]
        : [h("span.stitle", null, "space"), h("span.dim", null, ` · ${items.length} item${items.length === 1 ? "" : "s"} · drop files here, double-click a card to open it`)],
      h("span.spacer"),
      !focus && !closed ? [
        h("button.small", { onclick: () => fileInput.click(), title: "add an image, a video, a sound or any file" }, "+ file"),
        h("button.small", { onclick: addText }, "+ text"),
        h("button.small", { onclick: fit }, "fit"),
      ] : null,
      !closed ? h("button.primary.small", { disabled: !open && !files, title: "send all open notes, drawings and new files to the agent, as one message", onclick: sendFeedback }, sendLabel) : null,
      null);
  }

  async function sendFeedback() {
    const th = t();
    if (!th) return;
    const text = prompt("A message to go with the feedback (optional):", "");
    if (text === null) return;
    const r = await act(() => post(`/api/threads/${th.id}/feedback`, { text }));
    if (r) { toast(`sent ${r.notes} notes and ${r.files} files to the agent`); load(); }
  }

  async function addText() {
    const th = t();
    if (!th) return;
    const text = prompt("Text for the card:");
    if (!text?.trim()) return;
    const c = center();
    await act(() => post(`/api/threads/${th.id}/space`, { kind: "text", title: text.slice(0, 40), meta: { text }, x: c[0], y: c[1], w: 320 }));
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
      await act(async () => {
        const res = await fetch(`/api/threads/${th.id}/space/file?${q}`, { method: "POST", body: f, headers: { "content-type": "application/octet-stream" } });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error);
        return j;
      });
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
      return h("div.card-media", null,
        h("img", { src: mediaUrl(`/api/renders/${r.id}/file/frames/${String(mid).padStart(5, "0")}.jpg`), loading: "lazy", draggable: "false" }),
        h("span.badge", null, `▶ ${r.info?.frames ?? "?"} frames${r.info?.hasAudio ? " ♪" : ""}`),
        r.checks && it.kind === "render" ? h(`span.badge.right.${r.checks.status}`, null, `checks ${r.checks.status}`) : null,
        r.review && r.review !== "none" ? h(`span.badge.bottom.review-state.${r.review}`, null, r.review) : null);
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

  function paintCards() {
    world.replaceChildren();
    for (const it of items) world.append(card(it));
    applyView();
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
      unmount = mountImage(body, it, items.filter((x) => x.kind === "media" && x.meta.class === "image" && x.id !== it.id));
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
    if (e.key === "Escape" && focus && tag !== "INPUT" && tag !== "TEXTAREA") closeFocus();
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
  const off = onEvent((e) => {
    if (e.type === "focus-render") { focusRender(e.renderId); return; }
    if (e.threadId !== state.threadId) return;
    if (e.type === "space" || e.type === "note" || e.type === "change") { if (!focus) reload(); else load(); }
    if (e.type === "render") {
      const it = items.find((x) => x.render?.id === e.render?.id);
      if (it) { it.render = e.render; if (!focus) paintCards(); }
    }
  });
  applyView();
  load().then(() => { if (items.length && !hadView) fit(); if (state.renderId) focusRender(state.renderId); }).catch((e) => toast(String(e?.message ?? e), "error"));
  return () => { disposed = true; focus?.unmount(); off(); document.removeEventListener("keydown", onKey); document.removeEventListener("paste", onPaste); };
}
