/**
 * The board tab: an infinite canvas of storyboard frames, sticky notes and
 * arrows. The cograph renderer draws each frame from its scene, so the board
 * shows what the source says. A person draws on a frame, writes notes,
 * approves the board, and starts shot threads from its frames.
 */
import * as z from "zod/mini";
import { h, clear, act, toast } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { Drawing } from "./draw.js";
import { loadProjectFonts } from "./fonts.js";
import { addToChat } from "./thread.js";
import { drawBoard, frameRect, itemHeight, toBoard, type BoardView } from "./boarddraw.js";
import { errorMessage } from "../node/errors.js";
import type { ImageLayer, Layer, VideoLayer } from "../format/types.js";
import { videoElement } from "./videosource.js";
import { BoardApproved, Note, ProjectSource, Thread } from "../api/types.js";

export function mountBoard(el: HTMLElement, opts: { itemId?: string } = {}): () => void {
  const canvas = h("canvas.boardcanvas") as HTMLCanvasElement;
  const v: BoardView = {
    opts, disposed: false, project: null, board: null, notes: [], view: { x: 40, y: 80, k: 0.6 }, selected: null,
    ink: new Drawing(() => { v.dirty = true; paintChat(v); }, "none", () => paintBar(v)),
    dirty: true, images: new Map(), videos: new Map(), thumbs: new Map(),
    canvas, ctx: canvas.getContext("2d")!, stage: h("div.board-stage", null, canvas),
    bar: h("div.board-bar"), side: h("div.board-side"), chat: h("div.add-chat"), raf: 0,
  };
  clear(el, h("div.board", null, v.bar, h("div.board-main", null, v.stage, v.side)));

  const loop = () => {
    if (v.disposed) return;
    v.raf = requestAnimationFrame(loop);
    if (v.dirty) { v.dirty = false; drawBoard(v); }
  };
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (v.ink.key(e)) e.preventDefault();
  };
  document.addEventListener("keydown", onKey);
  listen(v);

  const off = onEvent((e) => {
    if (e.projectId !== state.projectId) return;
    if (e.type === "note" || e.type === "board") loadNotes(v).then(() => paintSide(v));
    if (e.type === "change" || (e.type === "project")) load(v);
  });
  const ro = new ResizeObserver(() => { v.dirty = true; });
  ro.observe(v.stage);
  loop();
  load(v).then(() => fit(v)).catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { v.disposed = true; cancelAnimationFrame(v.raf); off(); ro.disconnect(); document.removeEventListener("keydown", onKey); };
}

async function load(v: BoardView) {
  const t = currentThread();
  const src = await get(`/api/projects/${state.projectId}/source${t ? `?thread=${t.id}` : ""}`, ProjectSource);
  if (v.disposed) return;
  const project = src.project;
  v.project = project;
  const ids = Object.keys(project.boards);
  if (!state.boardId || !project.boards[state.boardId]) state.boardId = ids[0] ?? null;
  v.board = state.boardId ? project.boards[state.boardId] : null;
  v.thumbs.clear();
  loadProjectFonts(project, state.projectId!, t?.id ?? null).then(() => { if (!v.disposed) { v.thumbs.clear(); v.dirty = true; } });
  loadImages(v, t);
  await loadNotes(v);
  paintBar(v);
  paintSide(v);
  v.dirty = true;
}

const isImage = (l: Layer): l is ImageLayer => l.type === "image";
const isVideo = (l: Layer): l is VideoLayer => l.type === "video";

/** Load the images and the videos of the board frames. */
function loadImages(v: BoardView, t: Thread | null) {
  for (const fr of Object.values(v.board?.frameMap ?? {})) {
    const paths = [fr.image, ...(fr.scene?.layers ?? []).filter(isImage).map((l) => l.props.asset)].filter(Boolean) as string[];
    for (const p of paths) {
      if (v.images.has(p)) continue;
      const img = new Image();
      img.onload = () => { v.thumbs.clear(); v.dirty = true; };
      img.src = assetUrl(p, t);
      v.images.set(p, img);
    }
    for (const l of (fr.scene?.layers ?? []).filter(isVideo)) {
      const key = `${fr.id}:${l.props.asset}`;
      if (!v.videos.has(key)) v.videos.set(key, videoElement(assetUrl(l.props.asset, t), () => { v.thumbs.clear(); v.dirty = true; }));
    }
  }
}

function assetUrl(path: string, t: Thread | null): string {
  return mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(path)}${t ? `&thread=${t.id}` : ""}`);
}

async function loadNotes(v: BoardView) {
  if (!v.board) { v.notes = []; return; }
  v.notes = await get(`/api/projects/${state.projectId}/notes?board=${encodeURIComponent(v.board.id)}`, z.array(Note));
  v.dirty = true;
}

// ------------------------------------------------------------ input

function hitFrame(v: BoardView, p: [number, number]): string | null {
  const board = v.board;
  if (!board) return null;
  for (const fid of [...board.frames].reverse()) {
    const fr = board.frameMap[fid];
    if (!fr) continue;
    const r = frameRect(v, fr);
    if (p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h) return fid;
  }
  return null;
}

/** A point of the board, from 0 to 1 of the selected frame. */
function inFrame(v: BoardView, p: [number, number]): [number, number] | null {
  const fr = v.selected ? v.board?.frameMap[v.selected] : null;
  if (!fr) return null;
  const r = frameRect(v, fr);
  return [(p[0] - r.x) / r.w, (p[1] - r.y) / r.h];
}

/** The pointer and the wheel: draw on the selected frame, select a frame, pan and zoom. */
function listen(v: BoardView) {
  const { canvas, view } = v;
  let pan: { x: number; y: number; vx: number; vy: number } | null = null;
  let drawingDown = false;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = toBoard(v, e);
    const hit = hitFrame(v, p);
    if (v.ink.active && v.selected && hit === v.selected) {
      drawingDown = true;
      v.ink.down(inFrame(v, p)!);
      return;
    }
    if (hit && hit !== v.selected) { v.selected = hit; v.ink.clear(); paintSide(v); v.dirty = true; }
    pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (drawingDown) {
      v.ink.move(inFrame(v, toBoard(v, e))!, true);
    } else if (pan) {
      view.x = pan.vx + (e.clientX - pan.x);
      view.y = pan.vy + (e.clientY - pan.y);
      v.dirty = true;
    }
  });
  canvas.addEventListener("pointerup", () => {
    if (drawingDown) { drawingDown = false; v.ink.up(); }
    pan = null;
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k2 = Math.max(0.05, Math.min(4, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = mx - ((mx - view.x) * k2) / view.k;
    view.y = my - ((my - view.y) * k2) / view.k;
    view.k = k2;
    v.dirty = true;
  }, { passive: false });
}

/** Zoom and pan so that the whole board shows. */
function fit(v: BoardView) {
  const { board, view, stage } = v;
  if (!board) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const fr of Object.values(board.frameMap)) {
    const r = frameRect(v, fr);
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y - 40); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h + 200);
  }
  for (const it of Object.values(board.itemMap)) {
    if (it.type === "arrow") continue;
    x0 = Math.min(x0, it.x); y0 = Math.min(y0, it.y); x1 = Math.max(x1, it.x + (it.w ?? 300)); y1 = Math.max(y1, it.y + (itemHeight(it) ?? 60));
  }
  if (!Number.isFinite(x0)) return;
  const W = stage.clientWidth, H = stage.clientHeight;
  view.k = Math.min(2, Math.min((W - 60) / (x1 - x0), (H - 60) / (y1 - y0)));
  view.x = 30 - x0 * view.k + (W - 60 - (x1 - x0) * view.k) / 2;
  view.y = 30 - y0 * view.k;
  v.dirty = true;
}

// ------------------------------------------------------------ panels

function paintBar(v: BoardView) {
  const t = currentThread();
  const project = v.project;
  const ids = Object.keys(project?.boards ?? {});
  const sel = h("select.input", { onchange: (e: Event) => { state.boardId = (e.target as HTMLSelectElement).value; load(v).then(() => fit(v)); } },
    ids.map((id) => h("option", { value: id, selected: id === state.boardId }, project!.boards[id].name ?? id)));
  clear(v.bar,
    ids.length ? sel : h("span.dim", null, "no board"),
    h("span.dim", null, t ? ` source: thread "${t.title}"` : " source: main"),
    h("span.spacer"),
    v.board ? [h("span.dim", null, "draw on the selected frame "), v.ink.bar] : null,
    h("button.small", { onclick: () => fit(v) }, "fit"),
    h("button.small", { onclick: () => load(v) }, "reload"));
}

function paintSide(v: BoardView) {
  const board = v.board;
  if (!board) { clear(v.side, h("div.dim", null, "Start a thread of kind \"board\" and ask for a board.")); return; }
  const t = currentThread();
  const fr = v.selected ? board.frameMap[v.selected] : null;
  const head = h("div.side-actions", null,
    h("button.ok.wide", { onclick: () => {
      // Read the board at the click. The side can show the last board until the notes of a new board load.
      const board = v.board;
      if (!board) return;
      if (!confirm(`Approve board "${board.name ?? board.id}"${t ? ` of the thread "${t.title}"` : " on main"}?${t ? " The branch goes into the merge queue." : ""}`)) return;
      act(() => post(`/api/projects/${state.projectId}/boards/${encodeURIComponent(board.id)}/approve`, BoardApproved, { thread: t?.id ?? null }), "the board is approved");
    } }, "✓ approve board"),
    h("button.wide", { title: "one shot thread for each frame of the approved board", onclick: () => {
      const board = v.board;
      if (!board) return;
      if (!confirm("Start one shot thread for each frame of this approved board? Each agent starts at once.")) return;
      act(async () => {
        const r = await post(`/api/projects/${state.projectId}/boards/${encodeURIComponent(board.id)}/shots`, z.object({ threads: z.array(Thread) }), { thread: t?.id ?? null });
        toast(`started ${r.threads.length} shot threads`);
        if (r.threads[0]) selectThread(r.threads[0].id);
      });
    } }, "▶ start shot threads from the frames"));
  if (!fr) { clear(v.side, head, h("div.dim", null, "Click a frame to see it, draw on it and write notes. Drag to pan; the wheel zooms.")); return; }
  clear(v.side, head,
    h("h3", null, fr.title ?? fr.id),
    fr.description ? h("p", null, fr.description) : null,
    fr.motion ? h("p", null, h("b", null, "Motion: "), fr.motion) : null,
    fr.sound ? h("p", null, h("b", null, "Sound: "), fr.sound) : null,
    h("p.dim", null, `${fr.duration ?? "?"} frames${fr.shot ? ` · shot ${fr.shot}` : ""} · boards/${board.id}/frames/${fr.id}.json`),
    v.chat);
  paintChat(v);
}

/** Put the selected frame, with the drawing, into the chat. */
function paintChat(v: BoardView) {
  const t = currentThread();
  const board = v.board;
  const fr = v.selected && board ? board.frameMap[v.selected] : null;
  if (!fr || !board) { clear(v.chat); return; }
  const n = v.ink.draft.length;
  clear(v.chat,
    h("span.dim", null, n ? `${n} shape${n > 1 ? "s" : ""} drawn` : "pick a tool (s h a r d t) to draw on the frame"),
    h("span.spacer"),
    t ? h("button.primary", { onclick: async () => {
      // Do nothing for a board that is not open now. The chat bar shows the new board soon.
      if (v.board !== board) return;
      const d = await act(() => post(`/api/projects/${state.projectId}/drawovers`, Note, { ...(v.opts.itemId ? { itemId: v.opts.itemId } : {}), board: board.id, boardFrame: fr.id, threadId: t.id, shapes: v.ink.draft }));
      if (!d) return;
      addToChat(t.id, { kind: "drawover", id: d.id, label: `board ${board.id} · ${fr.title ?? fr.id}${n ? ` · ${n} shape${n > 1 ? "s" : ""}` : ""}`, thumb: mediaUrl(`/api/drawovers/${d.id}/image`) });
      v.ink.clear();
    } }, "→ add to chat") : null);
}
