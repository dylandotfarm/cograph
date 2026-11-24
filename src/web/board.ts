/**
 * The board tab: an infinite canvas of storyboard frames, sticky notes and
 * arrows. The cograph renderer draws each frame from its scene, so the board
 * shows what the source says. A person draws on a frame, writes notes,
 * approves the board, and starts shot threads from its frames.
 */
import { h, clear, act, toast } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { renderShotFrame, sceneShot } from "../format/render.js";
import { drawShapes, type Shape } from "../format/annotate.js";
import type { Board, BoardFrame, Project } from "../format/types.js";

type Tool = "none" | "pen" | "arrow" | "box" | "ellipse";
const COLORS = ["#ef4444", "#f59e0b", "#10b981", "#7c87ff", "#f5f5f5"];

export function mountBoard(el: HTMLElement): () => void {
  let disposed = false;
  let project: Project | null = null;
  let board: Board | null = null;
  let notes: any[] = [];
  let view = { x: 40, y: 80, k: 0.6 };
  let selected: string | null = null;
  let tool: Tool = "none";
  let color = COLORS[0];
  let draft: Shape[] = [];
  let drawing: Shape | null = null;
  let dirty = true;
  const images = new Map<string, HTMLImageElement>();
  const thumbs = new Map<string, HTMLCanvasElement>();

  const canvas = h("canvas.boardcanvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const bar = h("div.board-bar");
  const side = h("div.board-side");
  const stage = h("div.board-stage", null, canvas);
  clear(el, h("div.board", null, bar, h("div.board-main", null, stage, side)));

  const thread = () => currentThread();
  const aspect = () => (project ? project.project.height / project.project.width : 9 / 16);

  async function load() {
    const t = thread();
    const src = await get(`/api/projects/${state.projectId}/source${t ? `?thread=${t.id}` : ""}`);
    if (disposed) return;
    project = src.project;
    const ids = Object.keys(project!.boards);
    if (!state.boardId || !project!.boards[state.boardId]) state.boardId = ids[0] ?? null;
    board = state.boardId ? project!.boards[state.boardId] : null;
    thumbs.clear();
    // Load the images of the board frames.
    for (const fr of Object.values(board?.frameMap ?? {})) {
      const paths = [fr.image, ...(fr.scene?.layers ?? []).filter((l) => l.type === "image").map((l: any) => l.props.asset)].filter(Boolean) as string[];
      for (const p of paths) {
        if (images.has(p)) continue;
        const img = new Image();
        img.onload = () => { thumbs.clear(); dirty = true; };
        img.src = mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(p)}${t ? `&thread=${t.id}` : ""}`);
        images.set(p, img);
      }
    }
    await loadNotes();
    paintBar();
    paintSide();
    dirty = true;
  }

  async function loadNotes() {
    if (!board) { notes = []; return; }
    notes = await get(`/api/projects/${state.projectId}/notes?board=${encodeURIComponent(board.id)}`);
    dirty = true;
  }

  // ------------------------------------------------------------ geometry

  function frameRect(fr: BoardFrame) {
    const w = fr.w ?? 640;
    return { x: fr.x, y: fr.y, w, h: w * aspect() };
  }

  function toScreen(x: number, y: number): [number, number] {
    const dpr = window.devicePixelRatio || 1;
    return [(x * view.k + view.x) * dpr, (y * view.k + view.y) * dpr];
  }

  function toBoard(e: PointerEvent | WheelEvent): [number, number] {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) - view.x) / view.k, ((e.clientY - r.top) - view.y) / view.k];
  }

  function thumb(fr: BoardFrame, pw: number): HTMLCanvasElement {
    const q = Math.max(160, Math.min(1280, Math.pow(2, Math.ceil(Math.log2(pw)))));
    const key = `${fr.id}:${q}`;
    let c = thumbs.get(key);
    if (c) return c;
    c = document.createElement("canvas");
    c.width = q;
    c.height = Math.round(q * aspect());
    const x = c.getContext("2d")!;
    if (fr.scene && project) {
      try {
        renderShotFrame(x, {
          project: project.project, shot: sceneShot(fr), frame: fr.scene.frame ?? 0, scale: q / project.project.width,
          env: { createCanvas: (w, hh) => Object.assign(document.createElement("canvas"), { width: w, height: hh }), image: (p) => { const i = images.get(p); return i?.complete && i.naturalWidth ? i : null; } },
        });
      } catch (e) {
        x.fillStyle = "#401010"; x.fillRect(0, 0, c.width, c.height);
        x.fillStyle = "#fff"; x.fillText(String(e), 10, 20);
      }
    } else if (fr.image && images.get(fr.image)?.complete) {
      x.drawImage(images.get(fr.image)!, 0, 0, c.width, c.height);
    } else {
      x.fillStyle = "#1b1b1b"; x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = "#737373"; x.font = "16px monospace"; x.fillText("no scene", 12, 24);
    }
    thumbs.set(key, c);
    return c;
  }

  // ------------------------------------------------------------ drawing

  function wrap(text: string, maxW: number, font: string): string[] {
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

  function center(id: string | [number, number]): [number, number] | null {
    if (Array.isArray(id)) return id;
    const fr = board?.frameMap[id];
    if (fr) { const r = frameRect(fr); return [r.x + r.w / 2, r.y + r.h / 2]; }
    const it = board?.itemMap[id] as any;
    if (it && "x" in it) return [it.x + (it.w ?? 0) / 2, it.y + (it.h ?? 0) / 2];
    return null;
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
    if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#101010";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // A dot grid.
    const step = 80 * view.k * dpr;
    if (step > 12) {
      ctx.fillStyle = "#262626";
      const ox = (view.x * dpr) % step, oy = (view.y * dpr) % step;
      for (let x = ox; x < canvas.width; x += step) for (let y = oy; y < canvas.height; y += step) ctx.fillRect(x, y, 2, 2);
    }
    if (!board) {
      ctx.fillStyle = "#a3a3a3"; ctx.font = `${14 * dpr}px monospace`;
      ctx.fillText("This source has no board. Start a board thread to make one.", 20 * dpr, 40 * dpr);
      return;
    }
    const k = view.k * dpr;
    ctx.setTransform(k, 0, 0, k, view.x * dpr, view.y * dpr);
    // Arrows under the frames.
    for (const id of board.items ?? []) {
      const it = board.itemMap[id];
      if (it?.type !== "arrow") continue;
      const a = center(it.from), b = center(it.to);
      if (!a || !b) continue;
      ctx.strokeStyle = it.color ?? "#7c87ff";
      ctx.fillStyle = it.color ?? "#7c87ff";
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
        ctx.fillStyle = "#101010"; ctx.fillRect(mx - w / 2 - 6, my + 18, w + 12, 30);
        ctx.fillStyle = "#a3a3a3"; ctx.fillText(it.label, mx - w / 2, my + 40);
      }
    }
    // The frames, in story order, with a number.
    board.frames.forEach((fid, i) => {
      const fr = board!.frameMap[fid];
      if (!fr) return;
      const r = frameRect(fr);
      const img = thumb(fr, r.w * k);
      ctx.drawImage(img, r.x, r.y, r.w, r.h);
      const frameNotes = notes.filter((n) => n.board_frame === fid && !n.parent_id);
      const open = frameNotes.filter((n) => n.status === "open" || n.status === "sent").length;
      ctx.lineWidth = (selected === fid ? 3 : 1) / view.k;
      ctx.strokeStyle = selected === fid ? "#7c87ff" : open ? "#f59e0b" : "#333";
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      for (const n of frameNotes) {
        if (n.status === "resolved" && selected !== fid) continue;
        drawShapes(ctx, n.shapes, r.w, r.h, r.x, r.y);
      }
      if (selected === fid) drawShapes(ctx, drawing ? [...draft, drawing] : draft, r.w, r.h, r.x, r.y);
      ctx.fillStyle = "#f5f5f5";
      ctx.font = "bold 24px 'DejaVu Sans Mono', monospace";
      ctx.fillText(`${fr.title ?? `${i + 1}. ${fid}`}`, r.x, r.y - 14);
      if (open) {
        ctx.fillStyle = "#f59e0b";
        ctx.font = "20px 'DejaVu Sans Mono', monospace";
        ctx.fillText(`✎ ${open}`, r.x + r.w - 60, r.y - 14);
      }
      ctx.fillStyle = "#a3a3a3";
      ctx.font = "18px 'DejaVu Sans', sans-serif";
      const lines = wrap([fr.description, fr.motion ? `Motion: ${fr.motion}` : "", fr.sound ? `Sound: ${fr.sound}` : "", fr.duration ? `${fr.duration} frames` : ""].filter(Boolean).join("\n"), r.w, ctx.font);
      lines.slice(0, 8).forEach((l, li) => ctx.fillText(l, r.x, r.y + r.h + 28 + li * 24));
    });
    // Sticky notes and text.
    for (const id of board.items ?? []) {
      const it = board.itemMap[id] as any;
      if (!it || it.type === "arrow") continue;
      if (it.type === "sticky") {
        const w = it.w ?? 300, hh = it.h ?? 160;
        ctx.fillStyle = it.color ?? "#f59e0b";
        ctx.globalAlpha = 0.9;
        ctx.fillRect(it.x, it.y, w, hh);
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#121212";
        ctx.font = "22px 'DejaVu Sans', sans-serif";
        wrap(it.text, w - 24, ctx.font).forEach((l, li) => ctx.fillText(l, it.x + 12, it.y + 34 + li * 28));
      } else {
        ctx.fillStyle = it.color ?? "#f5f5f5";
        ctx.font = `${it.size ?? 32}px 'DejaVu Sans', sans-serif`;
        wrap(it.text, it.w ?? 2000, ctx.font).forEach((l, li) => ctx.fillText(l, it.x, it.y + li * (it.size ?? 32) * 1.25));
      }
    }
  }

  let raf = 0;
  const loop = () => {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    if (dirty) { dirty = false; draw(); }
  };

  // ------------------------------------------------------------ input

  function hitFrame(p: [number, number]): string | null {
    if (!board) return null;
    for (const fid of [...board.frames].reverse()) {
      const fr = board.frameMap[fid];
      if (!fr) continue;
      const r = frameRect(fr);
      if (p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h) return fid;
    }
    return null;
  }

  function inFrame(p: [number, number]): [number, number] | null {
    const fr = selected ? board?.frameMap[selected] : null;
    if (!fr) return null;
    const r = frameRect(fr);
    return [(p[0] - r.x) / r.w, (p[1] - r.y) / r.h];
  }

  let pan: { x: number; y: number; vx: number; vy: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = toBoard(e);
    const hit = hitFrame(p);
    if (tool !== "none" && selected && hit === selected) {
      const q = inFrame(p)!;
      const w = 0.006;
      drawing = tool === "pen" ? { type: "pen", points: [q], color, width: w }
        : tool === "arrow" ? { type: "arrow", from: q, to: q, color, width: w }
        : { type: tool, x: q[0], y: q[1], w: 0, h: 0, color, width: w };
      dirty = true;
      return;
    }
    if (hit && hit !== selected) { selected = hit; draft = []; paintSide(); dirty = true; }
    pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (drawing) {
      const q = inFrame(toBoard(e))!;
      if (drawing.type === "pen") drawing.points.push(q);
      else if (drawing.type === "arrow") drawing.to = q;
      else if (drawing.type === "box" || drawing.type === "ellipse") { drawing.w = q[0] - drawing.x; drawing.h = q[1] - drawing.y; }
      dirty = true;
    } else if (pan) {
      view.x = pan.vx + (e.clientX - pan.x);
      view.y = pan.vy + (e.clientY - pan.y);
      dirty = true;
    }
  });
  canvas.addEventListener("pointerup", () => {
    if (drawing) {
      if ((drawing.type === "box" || drawing.type === "ellipse")) {
        if (drawing.w < 0) { drawing.x += drawing.w; drawing.w = -drawing.w; }
        if (drawing.h < 0) { drawing.y += drawing.h; drawing.h = -drawing.h; }
      }
      draft.push(drawing);
      drawing = null;
      paintSide();
      dirty = true;
    }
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
    dirty = true;
  }, { passive: false });

  function fit() {
    if (!board) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const fr of Object.values(board.frameMap)) {
      const r = frameRect(fr);
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y - 40); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h + 200);
    }
    for (const it of Object.values(board.itemMap) as any[]) {
      if (it.type === "arrow") continue;
      x0 = Math.min(x0, it.x); y0 = Math.min(y0, it.y); x1 = Math.max(x1, it.x + (it.w ?? 300)); y1 = Math.max(y1, it.y + (it.h ?? 60));
    }
    if (!Number.isFinite(x0)) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    view.k = Math.min(2, Math.min((W - 60) / (x1 - x0), (H - 60) / (y1 - y0)));
    view.x = 30 - x0 * view.k + (W - 60 - (x1 - x0) * view.k) / 2;
    view.y = 30 - y0 * view.k;
    dirty = true;
  }

  // ------------------------------------------------------------ panels

  function paintBar() {
    const t = thread();
    const ids = Object.keys(project?.boards ?? {});
    const sel = h("select.input", { onchange: (e: Event) => { state.boardId = (e.target as HTMLSelectElement).value; load().then(fit); } },
      ids.map((id) => h("option", { value: id, selected: id === state.boardId }, project!.boards[id].name ?? id)));
    const btn = (id: Tool, label: string) => h(`button.small${tool === id ? ".on" : ""}`, { onclick: () => { tool = tool === id ? "none" : id; paintBar(); } }, label);
    clear(bar,
      ids.length ? sel : h("span.dim", null, "no board"),
      h("span.dim", null, t ? ` source: thread "${t.title}"` : " source: main"),
      h("span.spacer"),
      board ? [h("span.dim", null, "draw on the selected frame "), btn("pen", "✎"), btn("arrow", "↗"), btn("box", "▭"), btn("ellipse", "◯"),
        h("span.swatches", null, COLORS.map((c) => h(`button.swatch${color === c ? ".on" : ""}`, { style: { background: c }, onclick: () => { color = c; paintBar(); } })))] : null,
      h("button.small", { onclick: fit }, "fit"),
      h("button.small", { onclick: () => load() }, "reload"));
  }

  function paintSide() {
    if (!board) { clear(side, h("div.dim", null, "Start a thread of kind \"board\" and ask for a board.")); return; }
    const t = thread();
    const fr = selected ? board.frameMap[selected] : null;
    const allOpen = notes.filter((n) => !n.parent_id && n.status === "open");
    const head = h("div.side-actions", null,
      h("button.ok.wide", { onclick: () => {
        if (!confirm(`Approve board "${board!.name ?? board!.id}"${t ? ` of the thread "${t.title}"` : " on main"}?${t ? " The branch goes into the merge queue." : ""}`)) return;
        act(() => post(`/api/projects/${state.projectId}/boards/${encodeURIComponent(board!.id)}/approve`, { thread: t?.id ?? null }), "the board is approved");
      } }, "✓ approve board"),
      t ? h("button.primary.wide", { disabled: allOpen.filter((n) => n.thread_id === t.id).length === 0, onclick: () => act(async () => {
        const r = await post(`/api/projects/${state.projectId}/boards/${encodeURIComponent(board!.id)}/send-notes`, { thread: t.id });
        toast(`sent ${r.sent} notes to the agent`); await loadNotes(); paintSide();
      }) }, `✎ send ${allOpen.filter((n) => n.thread_id === t.id).length} open notes to the agent`) : h("div.dim", null, "Open the board thread to send notes to its agent."),
      h("button.wide", { title: "one shot thread for each frame of the approved board", onclick: () => {
        if (!confirm("Start one shot thread for each frame of this approved board? Each agent starts at once.")) return;
        act(async () => {
          const r = await post(`/api/projects/${state.projectId}/boards/${encodeURIComponent(board!.id)}/shots`, { thread: t?.id ?? null });
          toast(`started ${r.threads.length} shot threads`);
          if (r.threads[0]) selectThread(r.threads[0].id);
        });
      } }, "▶ start shot threads from the frames"));
    if (!fr) { clear(side, head, h("div.dim", null, "Click a frame to see it, draw on it and write notes. Drag to pan; the wheel zooms.")); return; }
    const frameNotes = notes.filter((n) => n.board_frame === fr.id);
    const ta = h("textarea.input", { rows: 3, placeholder: `Note on ${fr.title ?? fr.id}${draft.length ? ` with ${draft.length} drawn shapes` : ""}` }) as HTMLTextAreaElement;
    const add = async () => {
      if (!ta.value.trim() && !draft.length) return;
      const n = await act(() => post(`/api/projects/${state.projectId}/notes`, { board: board!.id, boardFrame: fr.id, threadId: t?.id ?? null, text: ta.value.trim(), shapes: draft }));
      if (n) { draft = []; await loadNotes(); paintSide(); }
    };
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } });
    clear(side, head,
      h("h3", null, fr.title ?? fr.id),
      fr.description ? h("p", null, fr.description) : null,
      fr.motion ? h("p", null, h("b", null, "Motion: "), fr.motion) : null,
      fr.sound ? h("p", null, h("b", null, "Sound: "), fr.sound) : null,
      h("p.dim", null, `${fr.duration ?? "?"} frames${fr.shot ? ` · shot ${fr.shot}` : ""} · boards/${board.id}/frames/${fr.id}.json`),
      h("div.note-form", null, ta, h("div.btns", null, h("button.primary", { onclick: add }, "+ note"), draft.length ? h("button.small", { onclick: () => { draft = []; dirty = true; paintSide(); } }, "clear drawing") : null)),
      h("div.notes", null, frameNotes.filter((n) => !n.parent_id).map((n) => h(`div.note.${n.status}`, null,
        h("div.nh", null, h("span.nauthor", null, n.author), h(`span.nstatus.${n.status}`, null, n.status), n.shapes.length ? h("span.dim", null, ` ✎${n.shapes.length}`) : null),
        h("div.ntext", null, n.text),
        frameNotes.filter((r) => r.parent_id === n.id).map((r) => h("div.nreply", null, h("b", null, r.author), " ", r.text)),
        h("div.nbtns", null, n.status !== "resolved" ? h("button.small", { onclick: () => act(() => post(`/api/notes/${n.id}/status`, { status: "resolved" })).then(() => loadNotes().then(paintSide)) }, "resolve") : null)))));
  }

  const off = onEvent((e) => {
    if (e.projectId !== state.projectId) return;
    if (e.type === "note" || e.type === "board") loadNotes().then(paintSide);
    if (e.type === "change" || (e.type === "project")) load();
  });
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(stage);
  loop();
  load().then(fit).catch((e) => toast(String(e?.message ?? e), "error"));
  return () => { disposed = true; cancelAnimationFrame(raf); off(); ro.disconnect(); };
}
