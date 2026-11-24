/**
 * The review tab: a player with frame accuracy, A/B compare, drawing on
 * frames, notes, the checks, the changes since the last approved version, and
 * approval.
 *
 * The player shows the JPEG proxy frames of a render package, so frame N is
 * always frame N. When the render has sound, the sound clock drives the
 * picture.
 */
import { h, clear, act, toast, box, md } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { drawShapes, type Shape } from "../format/annotate.js";
import { timecode } from "../format/animate.js";

type Tool = "none" | "pen" | "arrow" | "box" | "ellipse" | "text";
type Compare = "off" | "side" | "wipe" | "diff";

const COLORS = ["#ef4444", "#f59e0b", "#10b981", "#7c87ff", "#f5f5f5"];

class Frames {
  private imgs: (HTMLImageElement | undefined)[] = [];
  private queue: number[] = [];
  private inflight = 0;
  constructor(readonly render: any, readonly count: number, private onLoad: () => void) {}

  url(f: number) {
    return mediaUrl(`/api/renders/${this.render.id}/file/frames/${String(f).padStart(5, "0")}.jpg`);
  }

  get(f: number): HTMLImageElement | null {
    f = Math.max(0, Math.min(this.count - 1, f));
    let img = this.imgs[f];
    if (!img) {
      img = new Image();
      img.decoding = "async";
      this.imgs[f] = img;
      this.inflight++;
      img.onload = img.onerror = () => { this.inflight--; this.onLoad(); this.pump(); };
      img.src = this.url(f);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** The nearest loaded frame at or before f, while f loads. */
  nearest(f: number): HTMLImageElement | null {
    for (let i = f; i >= 0 && i > f - 30; i--) {
      const img = this.imgs[i];
      if (img?.complete && img.naturalWidth > 0) return img;
    }
    return null;
  }

  prefetch(from: number, n: number) {
    this.queue = [];
    for (let i = 0; i < n; i++) this.queue.push((from + i) % this.count);
    for (let i = 0; i < this.count; i += 1) this.queue.push(i);
    this.pump();
  }

  private pump() {
    while (this.inflight < 6 && this.queue.length) {
      const f = this.queue.shift()!;
      if (!this.imgs[f]) this.get(f);
    }
  }
}

export interface ReviewOptions {
  /** The render to open. */
  renderId?: string;
  /** The space item that holds it; notes go on the item. */
  itemId?: string;
  /** A video or sound file that a person or an agent put in the space, not a render. */
  fileItem?: boolean;
}

export function mountReview(el: HTMLElement, opts: ReviewOptions = {}): () => void {
  let disposed = false;
  let renders: any[] = [];
  let render: any = null;
  let frames: Frames | null = null;
  let cmpRender: any = null;
  let cmpFrames: Frames | null = null;
  let compare: Compare = "off";
  let wipe = 0.5;
  let notes: any[] = [];
  let peaks: [number, number][] = [];
  let frame = 0;
  let playing = false;
  let loopIn: number | null = null, loopOut: number | null = null;
  let tool: Tool = "none";
  let color = COLORS[0];
  let draft: Shape[] = [];
  let drawing: Shape | null = null;
  let selectedNote: string | null = null;
  let dirty = true;
  let audio: { ctx: AudioContext; buf: AudioBuffer | null; src: AudioBufferSourceNode | null; gain: GainNode } | null = null;
  let muted = false;
  let clock = { t0: 0, f0: 0, audio: false };
  let bottomTab: "checks" | "changes" | "history" = "checks";
  let changesData: any = null;

  const canvas = h("canvas.player") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const timeline = h("canvas.timeline") as HTMLCanvasElement;
  const tctx = timeline.getContext("2d")!;
  const head = h("div.review-head");
  const transport = h("div.transport");
  const tools = h("div.tools");
  const noteForm = h("div.note-form");
  const notesEl = h("div.notes");
  const bottom = h("div.review-bottom");
  const actions = h("div.review-actions");
  const stage = h("div.stage", null, canvas);

  clear(el, h("div.review", null,
    head,
    h("div.review-main", null,
      h("div.review-left", null, stage, transport, timeline, tools, noteForm),
      h("div.review-right", null, box("notes", notesEl, "notes-box"), actions)),
    bottom));

  // ------------------------------------------------------------ data

  const fps = () => (render?.info?.rate ? render.info.rate[0] / render.info.rate[1] : 30);
  const total = () => render?.info?.frames ?? 0;

  async function loadList() {
    const t = currentThread();
    const q = t ? `?thread=${t.id}&drafts=1` : "?drafts=1";
    renders = await get(`/api/projects/${state.projectId}/renders${q}`);
    if (disposed) return;
    let id = opts.renderId ?? state.renderId;
    if (!id || !renders.some((r) => r.id === id)) {
      if (id) {
        const r = await get(`/api/renders/${id}`).catch(() => null);
        if (r) renders.unshift(r);
        else id = null;
      }
      if (!id) id = (renders.find((r) => r.status === "done" && !r.draft) ?? renders.find((r) => r.status === "done") ?? renders[0])?.id ?? null;
    }
    if (id) await open(id);
    else showEmpty();
  }

  function showEmpty() {
    clear(head, h("div.dim", null, currentThread() ? "This thread has no renders yet. The agent renders with `cograph render`." : "No renders in this project yet."));
    clear(transport); clear(tools); clear(noteForm); clear(notesEl); clear(actions); clear(bottom);
    dirty = true;
  }

  async function open(id: string) {
    stop();
    render = renders.find((r) => r.id === id) ?? (await get(`/api/renders/${id}`));
    state.renderId = id;
    frame = 0;
    loopIn = loopOut = null;
    draft = [];
    changesData = null;
    if (render.status === "done") {
      frames = new Frames(render, total(), () => { dirty = true; });
      frames.prefetch(0, 60);
      peaks = await get(`/api/renders/${id}/file/peaks.json`).catch(() => []);
      loadAudio();
    } else {
      frames = null;
      peaks = [];
    }
    await loadNotes();
    if (!cmpRender || cmpRender.target !== render.target) setCompare(null);
    paintAll();
  }

  async function loadNotes() {
    if (!render) return;
    notes = await get(`/api/projects/${state.projectId}/notes?render=${render.id}`);
    paintNotes();
    paintActions();
    dirty = true;
  }

  function loadAudio() {
    audio?.ctx.close();
    audio = null;
    if (!render?.info?.hasAudio) return;
    const ac = new AudioContext();
    const gain = ac.createGain();
    gain.connect(ac.destination);
    gain.gain.value = muted ? 0 : 1;
    audio = { ctx: ac, buf: null, src: null, gain };
    fetch(mediaUrl(`/api/renders/${render.id}/file/audio.wav`)).then((r) => r.arrayBuffer()).then((b) => ac.decodeAudioData(b)).then((buf) => {
      if (audio?.ctx === ac) audio.buf = buf;
    }).catch(() => {});
  }

  async function setCompare(id: string | null) {
    if (!id) { cmpRender = null; cmpFrames = null; compare = "off"; dirty = true; return; }
    cmpRender = await get(`/api/renders/${id}`);
    cmpFrames = new Frames(cmpRender, cmpRender.info?.frames ?? 0, () => { dirty = true; });
    cmpFrames.prefetch(frame, 60);
    if (compare === "off") compare = "wipe";
    dirty = true;
    paintHead();
  }

  // ------------------------------------------------------------ playback

  function now(): number {
    if (clock.audio && audio) return clock.f0 + (audio.ctx.currentTime - clock.t0) * fps();
    return clock.f0 + ((performance.now() - clock.t0) / 1000) * fps();
  }

  function play() {
    if (!render || render.status !== "done") return;
    if (playing) return;
    const end = loopOut ?? total() - 1;
    if (frame >= end) frame = loopIn ?? 0;
    playing = true;
    tool = tool === "none" ? tool : tool;
    if (audio?.buf) {
      audio.ctx.resume();
      const src = audio.ctx.createBufferSource();
      src.buffer = audio.buf;
      src.connect(audio.gain);
      src.start(0, frame / fps());
      audio.src = src;
      clock = { t0: audio.ctx.currentTime, f0: frame, audio: true };
    } else clock = { t0: performance.now(), f0: frame, audio: false };
    frames?.prefetch(frame, 90);
    paintTransport();
  }

  function stop() {
    playing = false;
    try { audio?.src?.stop(); } catch { /* not started */ }
    if (audio) audio.src = null;
    paintTransport();
  }

  function seek(f: number) {
    const was = playing;
    if (was) stop();
    frame = Math.max(0, Math.min(total() - 1, Math.round(f)));
    dirty = true;
    paintTransport();
    paintNotes();
    if (was) play();
  }

  // ------------------------------------------------------------ drawing the frame

  /** The rectangle of the picture inside the canvas, for one or two pictures. */
  function rects(): { a: DOMRect; b: DOMRect | null } {
    const W = canvas.width, H = canvas.height;
    const pw = render?.info?.proxyWidth ?? 16, ph = render?.info?.proxyHeight ?? 9;
    const fit = (x: number, y: number, w: number, hh: number) => {
      const k = Math.min(w / pw, hh / ph);
      return new DOMRect(x + (w - pw * k) / 2, y + (hh - ph * k) / 2, pw * k, ph * k);
    };
    if (compare === "side" && cmpFrames) return { a: fit(0, 0, W / 2 - 2, H), b: fit(W / 2 + 2, 0, W / 2 - 2, H) };
    return { a: fit(0, 0, W, H), b: null };
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
    if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!render) return;
    if (render.status !== "done") {
      ctx.fillStyle = "#a3a3a3";
      ctx.font = `${14 * dpr}px "DejaVu Sans Mono", monospace`;
      ctx.textAlign = "center";
      ctx.fillText(render.status === "failed" ? `render failed: ${render.error ?? ""}` : `${render.status}… ${Math.round(render.progress * 100)}%`, canvas.width / 2, canvas.height / 2);
      ctx.textAlign = "left";
      return;
    }
    const { a, b } = rects();
    const img = frames!.get(frame) ?? frames!.nearest(frame);
    const cf = cmpRender ? Math.min(frame, (cmpRender.info?.frames ?? 1) - 1) : 0;
    const cimg = cmpFrames ? cmpFrames.get(cf) ?? cmpFrames.nearest(cf) : null;
    if (img) ctx.drawImage(img, a.x, a.y, a.width, a.height);
    if (cmpFrames && compare === "side" && b) {
      if (cimg) ctx.drawImage(cimg, b.x, b.y, b.width, b.height);
      label(`v${render.version ?? "draft"}`, a.x + 8, a.y + 8);
      label(`v${cmpRender.version ?? "draft"}`, b.x + 8, b.y + 8);
    } else if (cmpFrames && compare === "wipe" && cimg) {
      const x = a.x + a.width * wipe;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, a.y, a.x + a.width - x, a.height);
      ctx.clip();
      ctx.drawImage(cimg, a.x, a.y, a.width, a.height);
      ctx.restore();
      ctx.strokeStyle = "#f5f5f5";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.height); ctx.stroke();
      label(`◀ v${render.version ?? "draft"}`, a.x + 8, a.y + 8);
      label(`v${cmpRender.version ?? "draft"} ▶`, a.x + a.width - 90 * dpr, a.y + 8);
    } else if (cmpFrames && compare === "diff" && cimg) {
      ctx.save();
      ctx.globalCompositeOperation = "difference";
      ctx.drawImage(cimg, a.x, a.y, a.width, a.height);
      ctx.restore();
      label(`difference v${render.version} − v${cmpRender.version}`, a.x + 8, a.y + 8);
    }
    // The drawings of the notes at this frame, then the drawing in progress.
    for (const n of notes) {
      if (n.parent_id || n.frame_in === null) continue;
      if (frame < n.frame_in || frame > (n.frame_out ?? n.frame_in)) continue;
      if (n.status === "resolved" && selectedNote !== n.id) continue;
      ctx.globalAlpha = selectedNote && selectedNote !== n.id ? 0.35 : 1;
      drawShapes(ctx, n.shapes, a.width, a.height, a.x, a.y);
      ctx.globalAlpha = 1;
    }
    drawShapes(ctx, drawing ? [...draft, drawing] : draft, a.width, a.height, a.x, a.y);
    if (!frames!.get(frame)) label("loading…", a.x + a.width - 100 * dpr, a.y + a.height - 28 * dpr);
  }

  function label(text: string, x: number, y: number) {
    const dpr = window.devicePixelRatio || 1;
    ctx.font = `${12 * dpr}px "DejaVu Sans Mono", monospace`;
    const w = ctx.measureText(text).width + 10 * dpr;
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(x, y, w, 20 * dpr);
    ctx.fillStyle = "#f5f5f5";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 5 * dpr, y + 10 * dpr);
  }

  function drawTimeline() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(timeline.clientWidth * dpr), hh = Math.round(timeline.clientHeight * dpr);
    if (w > 0 && (timeline.width !== w || timeline.height !== hh)) { timeline.width = w; timeline.height = hh; }
    const W = timeline.width, H = timeline.height;
    tctx.fillStyle = "#151515";
    tctx.fillRect(0, 0, W, H);
    const n = total();
    if (!n) return;
    const x = (f: number) => (f / n) * W;
    // The check ranges.
    for (const c of render?.checks?.checks ?? []) {
      if (!c.ranges?.length || c.status === "pass") continue;
      tctx.fillStyle = c.status === "fail" ? "rgba(239,68,68,0.35)" : c.id === "compare" ? "rgba(124,135,255,0.25)" : "rgba(245,158,11,0.3)";
      for (const [a, b] of c.ranges) tctx.fillRect(x(a), c.id === "compare" ? H - 6 * dpr : 0, Math.max(2, x(b + 1) - x(a)), c.id === "compare" ? 6 * dpr : H);
    }
    if (loopIn !== null || loopOut !== null) {
      tctx.fillStyle = "rgba(124,135,255,0.18)";
      tctx.fillRect(x(loopIn ?? 0), 0, x((loopOut ?? n - 1) + 1) - x(loopIn ?? 0), H);
    }
    // The waveform.
    if (peaks.length) {
      const mid = H * 0.55, amp = H * 0.38;
      tctx.fillStyle = "#4a5a8a";
      for (let f = 0; f < peaks.length; f++) {
        const [lo, hi] = peaks[f];
        tctx.fillRect(x(f), mid - hi * amp, Math.max(1, x(f + 1) - x(f) - 0.5), Math.max(1, (hi - lo) * amp));
      }
    }
    // Frame ticks each second.
    tctx.fillStyle = "#333";
    const step = Math.max(1, Math.round(fps()));
    for (let f = 0; f < n; f += step) tctx.fillRect(x(f), 0, 1, 5 * dpr);
    // The notes.
    for (const note of notes) {
      if (note.parent_id || note.frame_in === null) continue;
      const col = note.status === "open" ? "#f59e0b" : note.status === "sent" ? "#3b82f6" : note.status === "addressed" ? "#10b981" : "#737373";
      tctx.fillStyle = col;
      const x0 = x(note.frame_in), x1 = x((note.frame_out ?? note.frame_in) + 1);
      tctx.fillRect(x0, 0, Math.max(3 * dpr, x1 - x0), 4 * dpr);
      tctx.beginPath();
      tctx.moveTo(x0, 4 * dpr); tctx.lineTo(x0 + 5 * dpr, 11 * dpr); tctx.lineTo(x0 - 5 * dpr, 11 * dpr); tctx.closePath();
      tctx.fill();
    }
    // The playhead.
    tctx.fillStyle = "#f5f5f5";
    tctx.fillRect(x(frame), 0, Math.max(2, x(frame + 1) - x(frame)), H);
  }

  let raf = 0;
  let lastFrame = -1;
  function loop() {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    if (playing) {
      let f = Math.floor(now());
      const end = loopOut ?? total() - 1;
      if (f > end) {
        if (loopIn !== null || loopOut !== null) { stop(); frame = loopIn ?? 0; play(); f = frame; }
        else { stop(); f = end; }
      }
      if (f !== frame) { frame = f; dirty = true; }
    }
    if (frame !== lastFrame) {
      lastFrame = frame;
      paintFrameLabel();
      notePlaceholder();
      if (!playing) paintNotes();
    }
    if (dirty) {
      dirty = false;
      draw();
      drawTimeline();
    }
  }

  // ------------------------------------------------------------ input

  function norm(e: PointerEvent): [number, number] {
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const { a } = rects();
    return [((e.clientX - r.left) * dpr - a.x) / a.width, ((e.clientY - r.top) * dpr - a.y) / a.height];
  }

  let wiping = false;
  canvas.addEventListener("pointerdown", (e) => {
    if (!render || render.status !== "done") return;
    const p = norm(e);
    if (tool === "none") {
      if (compare === "wipe" && cmpFrames) { wiping = true; wipe = Math.max(0, Math.min(1, p[0])); dirty = true; canvas.setPointerCapture(e.pointerId); }
      else playing ? stop() : play();
      return;
    }
    stop();
    canvas.setPointerCapture(e.pointerId);
    const w = 0.004;
    if (tool === "pen") drawing = { type: "pen", points: [p], color, width: w };
    else if (tool === "arrow") drawing = { type: "arrow", from: p, to: p, color, width: w };
    else if (tool === "box" || tool === "ellipse") drawing = { type: tool, x: p[0], y: p[1], w: 0, h: 0, color, width: w };
    else if (tool === "text") {
      const text = prompt("Text on the frame:");
      if (text) draft.push({ type: "text", x: p[0], y: p[1], text, color, size: 0.04 });
      notePlaceholder();
    }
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
    notePlaceholder();
  });

  let scrubbing = false;
  const scrubTo = (e: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * total());
  };
  timeline.addEventListener("pointerdown", (e) => { scrubbing = true; timeline.setPointerCapture(e.pointerId); if (playing) stop(); scrubTo(e); });
  timeline.addEventListener("pointermove", (e) => { if (scrubbing) scrubTo(e); });
  timeline.addEventListener("pointerup", () => { scrubbing = false; });

  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!render || render.status !== "done") return;
    const k = e.key;
    if (k === " ") { e.preventDefault(); playing ? stop() : play(); }
    else if (k === "ArrowRight") { e.preventDefault(); seek(frame + (e.shiftKey ? 10 : 1)); }
    else if (k === "ArrowLeft") { e.preventDefault(); seek(frame - (e.shiftKey ? 10 : 1)); }
    else if (k === "Home") seek(loopIn ?? 0);
    else if (k === "End") seek(loopOut ?? total() - 1);
    else if (k === "i") { loopIn = frame; if (loopOut !== null && loopOut < loopIn) loopOut = null; dirty = true; paintTransport(); notePlaceholder(); }
    else if (k === "o") { loopOut = frame; if (loopIn !== null && loopIn > loopOut) loopIn = null; dirty = true; paintTransport(); notePlaceholder(); }
    else if (k === "x") { loopIn = loopOut = null; dirty = true; paintTransport(); notePlaceholder(); }
    else if (k === "]" || k === "[") {
      const list = notes.filter((n) => !n.parent_id && n.frame_in !== null).sort((a, b) => a.frame_in - b.frame_in);
      const next = k === "]" ? list.find((n) => n.frame_in > frame) : [...list].reverse().find((n) => n.frame_in < frame);
      if (next) { selectedNote = next.id; seek(next.frame_in); }
    } else if (k === "p") setTool("pen");
    else if (k === "a") setTool("arrow");
    else if (k === "b") setTool("box");
    else if (k === "e") setTool("ellipse");
    else if (k === "t") setTool("text");
    else if (k === "Escape") { setTool("none"); selectedNote = null; dirty = true; paintNotes(); }
    else if (k === "z" && draft.length) { draft.pop(); dirty = true; notePlaceholder(); }
  };
  document.addEventListener("keydown", onKey);

  function setTool(t: Tool) {
    tool = tool === t ? "none" : t;
    canvas.style.cursor = tool === "none" ? "default" : "crosshair";
    paintTools();
  }

  // ------------------------------------------------------------ the panels

  function paintAll() {
    paintHead(); paintTransport(); paintTools(); paintNoteForm(); paintNotes(); paintActions(); paintBottom();
    dirty = true;
  }

  function paintHead() {
    if (!render) return;
    const sel = h("select.input", { onchange: (e: Event) => { state.renderId = (e.target as HTMLSelectElement).value; open(state.renderId!); } },
      renders.map((r) => h("option", { value: r.id, selected: r.id === render.id }, `${r.draft ? "draft" : `v${r.version}`} ${r.target} · ${r.status}${r.review !== "none" ? ` · ${r.review}` : ""} · ${new Date(r.created).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`)));
    // Any other render or file of the thread can be the other side: an earlier version, or a reference video.
    const others = renders.filter((r) => r.id !== render.id && r.status === "done").sort((a, b) => (a.target === render.target ? -1 : 0) - (b.target === render.target ? -1 : 0));
    const cmpSel = h("select.input", { onchange: (e: Event) => setCompare((e.target as HTMLSelectElement).value || null).then(paintHead) },
      h("option", { value: "" }, "compare with…"),
      others.map((r) => h("option", { value: r.id, selected: cmpRender?.id === r.id }, String(r.target).startsWith("file:") ? `file ${r.target.slice(5)}` : `${r.draft ? "draft" : `v${r.version}`} ${r.target}${r.review === "approved" ? " ✓ approved" : ""}`)));
    const modes = cmpRender ? (["side", "wipe", "diff"] as Compare[]).map((m) => h(`button.small${compare === m ? ".on" : ""}`, { onclick: () => { compare = m; dirty = true; paintHead(); } }, m)) : null;
    if (opts.fileItem) {
      clear(head, h("span.rtitle", null, h("b", null, render.target.slice(5))), h("span.dim", null, ` ${render.info?.width ?? ""}×${render.info?.height ?? ""} · ${render.info?.frames ?? "?"} frames`), h("span.spacer"), h("span", null, cmpSel), modes);
      return;
    }
    clear(head,
      h("span.rtitle", null, render.draft ? "draft" : `v${render.version}`, " ", h("b", null, render.target)),
      h("span", null, sel),
      render.commit_sha ? h("span.dim", null, ` ${render.commit_sha.slice(0, 8)}`) : null,
      h(`span.review-state.${render.review}`, null, render.review === "none" ? "" : render.review),
      h("span.spacer"),
      h("span", null, cmpSel), modes);
  }

  let frameLabel: HTMLElement | null = null;
  function paintFrameLabel() {
    if (frameLabel && render?.info) frameLabel.textContent = `${String(frame).padStart(4, " ")} / ${total() - 1}  ${timecode(frame, render.info.rate)}`;
  }

  function paintTransport() {
    if (!render || render.status !== "done") { clear(transport); return; }
    frameLabel = h("span.frame-label");
    clear(transport,
      h("button.small", { onclick: () => seek(loopIn ?? 0), title: "start (home)" }, "|◀"),
      h("button.small", { onclick: () => seek(frame - 1), title: "back one frame (←)" }, "◀"),
      h("button.small.play", { onclick: () => (playing ? stop() : play()), title: "play (space)" }, playing ? "❚❚" : "▶"),
      h("button.small", { onclick: () => seek(frame + 1), title: "next frame (→)" }, "▶"),
      h("button.small", { onclick: () => seek(loopOut ?? total() - 1), title: "end (end)" }, "▶|"),
      frameLabel,
      h("span.loop", null, "loop ",
        h("button.small", { onclick: () => { loopIn = frame; dirty = true; paintTransport(); notePlaceholder(); }, title: "loop in (i)" }, `in ${loopIn ?? "–"}`),
        h("button.small", { onclick: () => { loopOut = frame; dirty = true; paintTransport(); notePlaceholder(); }, title: "loop out (o)" }, `out ${loopOut ?? "–"}`),
        loopIn !== null || loopOut !== null ? h("button.small", { onclick: () => { loopIn = loopOut = null; dirty = true; paintTransport(); notePlaceholder(); }, title: "clear (x)" }, "×") : null),
      render.info?.hasAudio ? h("button.small", { onclick: () => { muted = !muted; if (audio) audio.gain.gain.value = muted ? 0 : 1; paintTransport(); } }, muted ? "♪ muted" : "♪ sound") : h("span.dim", null, "no sound"),
      h("span.spacer"),
      h("a.small", { href: mediaUrl(`/api/renders/${render.id}/file/video.mp4?download=1`) }, "⇩ mp4"),
      h("a.small", { href: mediaUrl(`/api/renders/${render.id}/file/contact.png`), target: "_blank" }, "contact sheet"),
      currentThread() ? h("button.small", { title: "put this frame, with the drawing in progress, in the space as an image", onclick: frameToSpace }, "⧉ frame to space") : null);
    paintFrameLabel();
  }

  /** Put the frame on screen, with the drawing in progress, in the space as an image: a drawover. */
  async function frameToSpace() {
    const t = currentThread();
    const img = frames?.get(frame);
    if (!t || !img) { toast("the frame is still loading", "error"); return; }
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext("2d")!;
    x.drawImage(img, 0, 0);
    drawShapes(x, draft, c.width, c.height);
    const blob: Blob | null = await new Promise((r) => c.toBlob(r, "image/png"));
    if (!blob) return;
    const label = String(render.target).startsWith("file:") ? render.target.slice(5).replace(/\.[^.]+$/, "") : `${render.draft ? "draft" : `v${render.version}`}-${render.target.replace(":", "-")}`;
    const q = new URLSearchParams({ name: `${label}-frame-${frame}.png`, note: draft.length ? `drawover on frame ${frame}` : `frame ${frame}` });
    const ok = await act(async () => {
      const res = await fetch(`/api/threads/${t.id}/space/file?${q}`, { method: "POST", body: blob, headers: { "content-type": "application/octet-stream" } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      return j;
    });
    if (ok) { toast(`frame ${frame} is in the space`); draft = []; dirty = true; notePlaceholder(); }
  }

  function paintTools() {
    if (!render || render.status !== "done") { clear(tools); return; }
    const t = (id: Tool, label: string, key: string) => h(`button.small${tool === id ? ".on" : ""}`, { onclick: () => setTool(id), title: `${id} (${key})` }, label);
    clear(tools,
      h("span.dim", null, "draw "), t("pen", "✎ pen", "p"), t("arrow", "↗ arrow", "a"), t("box", "▭ box", "b"), t("ellipse", "◯ ellipse", "e"), t("text", "T text", "t"),
      h("span.swatches", null, COLORS.map((c) => h(`button.swatch${color === c ? ".on" : ""}`, { style: { background: c }, onclick: () => { color = c; paintTools(); } }))),
      h("button.small", { onclick: () => { draft.pop(); dirty = true; notePlaceholder(); }, title: "undo (z)" }, "undo"),
      h("button.small", { onclick: () => { draft = []; dirty = true; notePlaceholder(); } }, "clear"));
  }

  function paintNoteForm() {
    if (!render || render.status !== "done") { clear(noteForm); return; }
    const ta = h("textarea.input", { rows: 2 }) as HTMLTextAreaElement;
    noteText = ta;
    notePlaceholder();
    const add = async () => {
      const [fin, fout] = noteRange();
      if (!ta.value.trim() && draft.length === 0) return;
      const n = await act(() => post(`/api/projects/${state.projectId}/notes`, { ...(opts.itemId && render.id === opts.renderId ? { itemId: opts.itemId } : { renderId: render.id }), frameIn: fin, frameOut: fout, text: ta.value.trim(), shapes: draft }));
      if (n) { draft = []; ta.value = ""; selectedNote = n.id; await loadNotes(); dirty = true; notePlaceholder(); }
    };
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } });
    clear(noteForm, ta, h("button.primary", { onclick: add }, "+ note"));
  }

  let noteText: HTMLTextAreaElement | null = null;
  /** The frames of a new note: the loop range if one is set, or the frame on screen. */
  function noteRange(): [number, number] {
    const fin = loopIn ?? frame;
    return [fin, loopIn !== null || loopOut !== null ? (loopOut ?? total() - 1) : frame];
  }
  function notePlaceholder() {
    if (!noteText) return;
    const [fin, fout] = noteRange();
    noteText.placeholder = `Note on frame ${fin}${fout !== fin ? `-${fout}` : ""}${draft.length ? ` with ${draft.length} drawn shape${draft.length > 1 ? "s" : ""}` : ""}. Enter adds it.`;
  }

  function paintNotes() {
    if (!render) { clear(notesEl); return; }
    const top = notes.filter((n) => !n.parent_id).sort((a, b) => (a.frame_in ?? -1) - (b.frame_in ?? -1));
    if (top.length === 0) { clear(notesEl, h("div.dim", null, "No notes. Draw on the frame and write a note below the player. Send them with \"send feedback\" at the top.")); return; }
    clear(notesEl, top.map((n) => {
      const replies = notes.filter((r) => r.parent_id === n.id);
      const here = n.frame_in !== null && frame >= n.frame_in && frame <= (n.frame_out ?? n.frame_in);
      const replyBox = h("input.input.reply", { placeholder: "reply…" }) as HTMLInputElement;
      replyBox.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && replyBox.value.trim()) act(() => post(`/api/projects/${state.projectId}/notes`, { parentId: n.id, text: replyBox.value.trim() })).then(loadNotes);
      });
      return h(`div.note.${n.status}${here ? ".here" : ""}${selectedNote === n.id ? ".sel" : ""}`, { onclick: (e: Event) => { if ((e.target as HTMLElement).tagName === "INPUT" || (e.target as HTMLElement).tagName === "BUTTON") return; selectedNote = n.id; if (n.frame_in !== null) seek(n.frame_in); paintNotes(); } },
        h("div.nh", null,
          h("span.nframe", null, n.frame_in !== null ? `${n.frame_in}${n.frame_out !== n.frame_in ? `–${n.frame_out}` : ""}` : "all"),
          h("span.nauthor", null, n.author, n.author_kind === "agent" ? " ◇" : ""),
          h(`span.nstatus.${n.status}`, null, n.status),
          n.shapes.length ? h("span.dim", null, ` ✎${n.shapes.length}`) : null),
        h("div.ntext", null, n.text),
        replies.map((r) => h("div.nreply", null, h("b", null, r.author), " ", r.text)),
        selectedNote === n.id ? h("div.nbtns", null, replyBox,
          n.status !== "resolved" ? h("button.small", { onclick: () => act(() => post(`/api/notes/${n.id}/status`, { status: "resolved" })).then(loadNotes) }, "resolve") : h("button.small", { onclick: () => act(() => post(`/api/notes/${n.id}/status`, { status: "open" })).then(loadNotes) }, "reopen")) : null);
    }));
  }

  function paintActions() {
    if (!render || render.status !== "done") { clear(actions); return; }
    if (render.draft) { clear(actions, h("a.small", { href: mediaUrl(`/api/projects/${state.projectId}/export?kind=notes&render=${render.id}`) }, "⇩ notes as OTIO")); return; }
    const approved = render.review === "approved";
    clear(actions,
      approved ? h("div.approved", null, "✓ approved") : h("button.ok.wide", { onclick: () => {
        const body = prompt(`Approve v${render.version} of ${render.target}? The branch goes into the merge queue.\nA comment (optional):`, "");
        if (body !== null) act(async () => { await post(`/api/renders/${render.id}/approve`, { body: body || undefined }); toast("approved: the branch is in the merge queue"); render.review = "approved"; paintHead(); paintActions(); });
      } }, "✓ approve this version"),
      h("a.small", { href: mediaUrl(`/api/projects/${state.projectId}/export?kind=notes&render=${render.id}`) }, "⇩ notes as OTIO"));
  }

  async function paintBottom() {
    if (!render) { clear(bottom); return; }
    if (opts.fileItem) bottomTab = "checks";
    const tabs = h("div.subtabs", null, (opts.fileItem ? (["checks"] as const) : (["checks", "changes", "history"] as const)).map((t) => h(`button.tab${bottomTab === t ? ".on" : ""}`, { onclick: () => { bottomTab = t; paintBottom(); } }, t)));
    let body: HTMLElement;
    if (bottomTab === "checks") {
      const c = render.checks;
      body = c ? h("table.checks", null, c.checks.map((x: any) => h("tr", null, h(`td.st.${x.status}`, null, x.status), h("td", null, x.title), h("td.dim", null, x.detail))))
        : h("div.dim", null, render.status === "done" ? "no checks" : `the render is ${render.status}`);
    } else {
      if (!changesData && !render.draft) changesData = await get(`/api/renders/${render.id}/changes`).catch(() => null);
      const d = changesData;
      if (render.draft) body = h("div.dim", null, "A draft renders the worktree as it is; it has no commit.");
      else if (!d) body = h("div.dim", null, "loading…");
      else if (bottomTab === "changes") {
        const patch = h("pre.diff", { hidden: true }, colorDiff(d.patch));
        body = h("div", null,
          h("div.dim", null, d.since.renderId ? `since the approved v${d.since.version} (${String(d.since.commit).slice(0, 8)})` : `since the thread started (${String(d.since.commit ?? "").slice(0, 8)})`),
          d.changes.length ? h("ul.changes", null, d.changes.map((c: any) => h("li", null, h("b", null, c.author), ` ${c.reason}`, c.note_id ? h("span.dim", null, ` · answers ${c.note_id.split(",").length} note(s)`) : null, c.script ? h("div.dim", null, `script: ${c.script}`) : null, h("div.dim", null, c.files.map((f: any) => f.path).join(", "))))) : h("div.dim", null, "no change records"),
          d.assets.length ? h("div", null, h("b", null, "assets: "), d.assets.map((a: any) => `${a.path} ${a.before ? a.before.slice(7, 15) : "new"} → ${a.after ? a.after.slice(7, 15) : "removed"}`).join(" · ")) : null,
          h("pre.stat", null, d.stat || "no diff"),
          d.patch ? h("button.small", { onclick: () => { patch.hidden = !patch.hidden; } }, "show the diff") : null, patch);
      } else {
        body = h("div", null,
          h("b", null, "approvals and verdicts"),
          d.approvals.length ? h("ul", null, d.approvals.map((a: any) => h("li", null, h("b", null, a.author), a.author_kind === "agent" ? " ◇" : "", ` ${a.decision}`, a.body ? [": ", md(a.body)] : null))) : h("div.dim", null, "none yet"),
          h("b", null, "versions of this target"),
          h("ul", null, d.versions.map((v: any) => h("li", null, h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); open(v.id); } }, `v${v.version}`), ` ${v.status} · ${v.review}`))));
      }
    }
    clear(bottom, tabs, h("div.subbody", null, body));
  }

  // ------------------------------------------------------------ events

  const off = onEvent(async (e) => {
    if (e.type === "render" && e.projectId === state.projectId) {
      const r = e.render;
      const i = renders.findIndex((x) => x.id === r.id);
      if (i >= 0) renders[i] = r;
      else if (!state.threadId || r.thread_id === state.threadId) renders.unshift(r);
      if (render && r.id === render.id) {
        const wasDone = render.status === "done";
        render = r;
        if (!wasDone && r.status === "done") await open(r.id);
        else { paintHead(); paintActions(); paintBottom(); dirty = true; }
      } else if (!render) await open(r.id);
      else paintHead();
    }
    if (e.type === "note" && render && (e.note?.render_id === render.id || !e.note)) loadNotes();
  });

  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(stage);
  ro.observe(timeline);
  loop();
  loadList().catch((e) => toast(String(e?.message ?? e), "error"));

  return () => {
    disposed = true;
    stop();
    cancelAnimationFrame(raf);
    off();
    ro.disconnect();
    document.removeEventListener("keydown", onKey);
    audio?.ctx.close();
  };
}

export function colorDiff(patch: string): HTMLElement[] {
  return patch.split("\n").map((l) => h(`span.dl${l.startsWith("+") && !l.startsWith("+++") ? ".add" : l.startsWith("-") && !l.startsWith("---") ? ".del" : l.startsWith("@@") ? ".hunk" : l.startsWith("diff ") ? ".file" : ""}`, null, l + "\n"));
}
