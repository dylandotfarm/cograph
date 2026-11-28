/** The paint of the frame, of the compare views, of the drawings, and of the timeline. */
import { drawShapes } from "../../format/annotate.js";
import type { Render } from "../../api/types.js";
import type { Frames } from "./frames.js";
import { fps, total, type ReviewView } from "./view.js";
import { tok } from "../theme.js";

/** The rectangle of the picture inside the canvas, for one or two pictures. */
export function rects(v: ReviewView): { a: DOMRect; b: DOMRect | null } {
  const W = v.canvas.width, H = v.canvas.height;
  const pw = v.render?.info?.proxyWidth ?? 16, ph = v.render?.info?.proxyHeight ?? 9;
  const fit = (x: number, y: number, w: number, hh: number) => {
    const k = Math.min(w / pw, hh / ph);
    return new DOMRect(x + (w - pw * k) / 2, y + (hh - ph * k) / 2, pw * k, ph * k);
  };
  if (v.compare === "side" && v.cmpFrames) return { a: fit(0, 0, W / 2 - 2, H), b: fit(W / 2 + 2, 0, W / 2 - 2, H) };
  return { a: fit(0, 0, W, H), b: null };
}

export function draw(v: ReviewView) {
  const { canvas, ctx, render } = v;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(v.stage.clientWidth * dpr), ch = Math.round(v.stage.clientHeight * dpr);
  if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
  ctx.fillStyle = tok("--stage");
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!render) return;
  if (render.status !== "done") {
    ctx.fillStyle = tok("--muted");
    ctx.font = `${14 * dpr}px "DejaVu Sans Mono", monospace`;
    ctx.textAlign = "center";
    ctx.fillText(render.status === "failed" ? `render failed: ${render.error ?? ""}` : `${render.status}… ${Math.round(render.progress * 100)}%`, canvas.width / 2, canvas.height / 2);
    ctx.textAlign = "left";
    return;
  }
  const { a, b } = rects(v);
  const frames = v.frames!;
  const img = frames.get(v.frame) ?? frames.nearest(v.frame);
  if (img) ctx.drawImage(img, a.x, a.y, a.width, a.height);
  if (v.cmpFrames && v.cmpRender) drawCompare(v, render, v.cmpRender, v.cmpFrames, a, b, dpr);
  drawNotes(v, a);
  if (!frames.get(v.frame)) label(v, "loading…", a.x + a.width - 100 * dpr, a.y + a.height - 28 * dpr);
}

/** The other render: beside the first, behind a wipe, or as a difference. */
function drawCompare(v: ReviewView, render: Render, cmp: Render, cmpFrames: Frames, a: DOMRect, b: DOMRect | null, dpr: number) {
  const ctx = v.ctx;
  const cf = Math.min(v.frame, (cmp.info?.frames ?? 1) - 1);
  const cimg = cmpFrames.get(cf) ?? cmpFrames.nearest(cf);
  if (v.compare === "side" && b) {
    if (cimg) ctx.drawImage(cimg, b.x, b.y, b.width, b.height);
    label(v, `v${render.version ?? "draft"}`, a.x + 8, a.y + 8);
    label(v, `v${cmp.version ?? "draft"}`, b.x + 8, b.y + 8);
  } else if (v.compare === "wipe" && cimg) {
    const x = a.x + a.width * v.wipe;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, a.y, a.x + a.width - x, a.height);
    ctx.clip();
    ctx.drawImage(cimg, a.x, a.y, a.width, a.height);
    ctx.restore();
    ctx.strokeStyle = tok("--text");
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.height); ctx.stroke();
    label(v, `◀ v${render.version ?? "draft"}`, a.x + 8, a.y + 8);
    label(v, `v${cmp.version ?? "draft"} ▶`, a.x + a.width - 90 * dpr, a.y + 8);
  } else if (v.compare === "diff" && cimg) {
    ctx.save();
    ctx.globalCompositeOperation = "difference";
    ctx.drawImage(cimg, a.x, a.y, a.width, a.height);
    ctx.restore();
    label(v, `difference v${render.version} − v${cmp.version}`, a.x + 8, a.y + 8);
  }
}

/** The drawings of the notes at this frame, then the drawing in progress. */
function drawNotes(v: ReviewView, a: DOMRect) {
  const { ctx, frame } = v;
  for (const n of v.notes) {
    if (n.parent_id || n.frame_in === null) continue;
    if (frame < n.frame_in || frame > (n.frame_out ?? n.frame_in)) continue;
    if (n.status === "resolved" && v.selectedNote !== n.id) continue;
    // Drawings that already went to the chat show faint, under the one in progress.
    ctx.globalAlpha = v.selectedNote === n.id ? 1 : 0.3;
    drawShapes(ctx, n.shapes, a.width, a.height, a.x, a.y);
    ctx.globalAlpha = 1;
  }
  drawShapes(ctx, v.ink.shapes(), a.width, a.height, a.x, a.y);
}

function label(v: ReviewView, text: string, x: number, y: number) {
  const ctx = v.ctx;
  const dpr = window.devicePixelRatio || 1;
  ctx.font = `${12 * dpr}px "DejaVu Sans Mono", monospace`;
  const w = ctx.measureText(text).width + 10 * dpr;
  ctx.fillStyle = "rgba(0,0,0,0.65)";
  ctx.fillRect(x, y, w, 20 * dpr);
  ctx.fillStyle = tok("--text");
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 5 * dpr, y + 10 * dpr);
}

export function drawTimeline(v: ReviewView) {
  const { timeline, tctx, render, peaks } = v;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(timeline.clientWidth * dpr), hh = Math.round(timeline.clientHeight * dpr);
  if (w > 0 && (timeline.width !== w || timeline.height !== hh)) { timeline.width = w; timeline.height = hh; }
  const W = timeline.width, H = timeline.height;
  tctx.fillStyle = tok("--sunken");
  tctx.fillRect(0, 0, W, H);
  const n = total(v);
  if (!n) return;
  const x = (f: number) => (f / n) * W;
  // The check ranges.
  for (const c of render?.checks?.checks ?? []) {
    if (!c.ranges?.length || c.status === "pass") continue;
    tctx.fillStyle = c.status === "fail" ? "rgba(241,80,96,0.35)" : c.id === "compare" ? "rgba(255,72,176,0.25)" : "rgba(255,232,0,0.3)";
    for (const [a, b] of c.ranges) tctx.fillRect(x(a), c.id === "compare" ? H - 6 * dpr : 0, Math.max(2, x(b + 1) - x(a)), c.id === "compare" ? 6 * dpr : H);
  }
  // The waveform.
  if (peaks.length) {
    const mid = H * 0.55, amp = H * 0.38;
    tctx.fillStyle = tok("--accent-dim");
    for (let f = 0; f < peaks.length; f++) {
      const [lo, hi] = peaks[f];
      tctx.fillRect(x(f), mid - hi * amp, Math.max(1, x(f + 1) - x(f) - 0.5), Math.max(1, (hi - lo) * amp));
    }
  }
  // Frame ticks each second.
  tctx.fillStyle = tok("--border");
  const step = Math.max(1, Math.round(fps(v)));
  for (let f = 0; f < n; f += step) tctx.fillRect(x(f), 0, 1, 5 * dpr);
  drawNoteMarks(v, x, dpr);
  drawWorkArea(v, x, dpr);
  // The playhead.
  tctx.fillStyle = tok("--text");
  tctx.fillRect(x(v.frame), 0, Math.max(2, x(v.frame + 1) - x(v.frame)), H);
}

/** The work area: the frames outside it are dark, and a handle stands at each end. */
function drawWorkArea(v: ReviewView, x: (f: number) => number, dpr: number) {
  const { tctx, timeline } = v;
  const W = timeline.width, H = timeline.height;
  const x0 = x(v.workIn), x1 = x(v.workOut + 1);
  tctx.fillStyle = "rgba(0,0,0,0.55)";
  tctx.fillRect(0, 0, x0, H);
  tctx.fillRect(x1, 0, W - x1, H);
  tctx.fillStyle = v.loop ? tok("--accent") : tok("--text");
  const bar = 3 * dpr, tab = 7 * dpr;
  // Each handle is a bar with a tab that points into the work area.
  tctx.fillRect(x0, 0, bar, H);
  tctx.fillRect(x0, H - tab, tab, tab);
  tctx.fillRect(x1 - bar, 0, bar, H);
  tctx.fillRect(x1 - tab, H - tab, tab, tab);
}

/** A mark on the timeline for each note, in the color of its status. */
function drawNoteMarks(v: ReviewView, x: (f: number) => number, dpr: number) {
  const tctx = v.tctx;
  for (const note of v.notes) {
    if (note.parent_id || note.frame_in === null) continue;
    const col = note.status === "open" ? tok("--warning") : note.status === "sent" ? tok("--info") : note.status === "addressed" ? tok("--success") : tok("--subtle");
    tctx.fillStyle = col;
    const x0 = x(note.frame_in), x1 = x((note.frame_out ?? note.frame_in) + 1);
    tctx.fillRect(x0, 0, Math.max(3 * dpr, x1 - x0), 4 * dpr);
    tctx.beginPath();
    tctx.moveTo(x0, 4 * dpr); tctx.lineTo(x0 + 5 * dpr, 11 * dpr); tctx.lineTo(x0 - 5 * dpr, 11 * dpr); tctx.closePath();
    tctx.fill();
  }
}
