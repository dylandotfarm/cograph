/** The input of the review screen: the pointer on the frame and on the timeline, and the keys. */
import type { Note } from "../../api/types.js";
import { stop, seek, toggle } from "./player.js";
import { paintTransport } from "./panels.js";
import { rects } from "./canvas.js";
import { total, type ReviewView } from "./view.js";

/** The point of the pointer, from 0 to 1 of the picture. */
function norm(v: ReviewView, e: PointerEvent): [number, number] {
  const r = v.canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const { a } = rects(v);
  return [((e.clientX - r.left) * dpr - a.x) / a.width, ((e.clientY - r.top) * dpr - a.y) / a.height];
}

/** On the frame, the pointer draws, moves the wipe, or plays and stops. */
export function bindCanvas(v: ReviewView) {
  const { canvas, ink } = v;
  canvas.addEventListener("pointerdown", (e) => {
    if (!v.render || v.render.status !== "done") return;
    const p = norm(v, e);
    canvas.setPointerCapture(e.pointerId);
    v.pressed = true;
    if (ink.active) { stop(v); ink.down(p); return; }
    if (v.compare === "wipe" && v.cmpFrames) { v.wiping = true; v.wipe = Math.max(0, Math.min(1, p[0])); v.dirty = true; }
    else toggle(v);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (v.wiping) { v.wipe = Math.max(0, Math.min(1, norm(v, e)[0])); v.dirty = true; return; }
    ink.move(norm(v, e), v.pressed);
  });
  canvas.addEventListener("pointerup", () => { v.wiping = false; v.pressed = false; ink.up(); });
}

/** On the timeline, the pointer scrubs. */
export function bindTimeline(v: ReviewView) {
  const timeline = v.timeline;
  const scrubTo = (e: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    seek(v, ((e.clientX - r.left) / r.width) * total(v));
  };
  timeline.addEventListener("pointerdown", (e) => { v.scrubbing = true; timeline.setPointerCapture(e.pointerId); if (v.playing) stop(v); scrubTo(e); });
  timeline.addEventListener("pointermove", (e) => { if (v.scrubbing) scrubTo(e); });
  timeline.addEventListener("pointerup", () => { v.scrubbing = false; });
}

export function onKey(v: ReviewView, e: KeyboardEvent) {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
  if (!v.render || v.render.status !== "done" || v.sheet) return;
  if (v.ink.key(e)) { e.preventDefault(); return; }
  const k = e.key;
  if (k === " ") { e.preventDefault(); toggle(v); }
  else if (k === "ArrowRight") { e.preventDefault(); seek(v, v.frame + (e.shiftKey ? 10 : 1)); }
  else if (k === "ArrowLeft") { e.preventDefault(); seek(v, v.frame - (e.shiftKey ? 10 : 1)); }
  else if (k === "Home") seek(v, v.loopIn ?? 0);
  else if (k === "End") seek(v, v.loopOut ?? total(v) - 1);
  else if (k === "i") setLoopIn(v);
  else if (k === "o") setLoopOut(v);
  else if (k === "x") clearLoop(v);
  else if (k === "]" || k === "[") nextNote(v, k === "]");
}

/** The key i sets the loop in, and removes an out point that is before it. */
function setLoopIn(v: ReviewView) {
  v.loopIn = v.frame;
  if (v.loopOut !== null && v.loopOut < v.loopIn) v.loopOut = null;
  v.dirty = true;
  paintTransport(v);
}

/** The key o sets the loop out, and removes an in point that is after it. */
function setLoopOut(v: ReviewView) {
  v.loopOut = v.frame;
  if (v.loopIn !== null && v.loopIn > v.loopOut) v.loopIn = null;
  v.dirty = true;
  paintTransport(v);
}

export function clearLoop(v: ReviewView) {
  v.loopIn = v.loopOut = null;
  v.dirty = true;
  paintTransport(v);
}

/** Go to the next note after the frame, or the last note before it. */
function nextNote(v: ReviewView, forward: boolean) {
  const list = v.notes.filter((n): n is Note & { frame_in: number } => !n.parent_id && n.frame_in !== null).sort((a, b) => a.frame_in - b.frame_in);
  const next = forward ? list.find((n) => n.frame_in > v.frame) : [...list].reverse().find((n) => n.frame_in < v.frame);
  if (next) { v.selectedNote = next.id; seek(v, next.frame_in); }
}
