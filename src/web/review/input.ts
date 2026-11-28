/** The input of the review screen: the pointer on the frame and on the timeline, and the keys. */
import type { Note } from "../../api/types.js";
import { stop, seek, toggle } from "./player.js";
import { paintTransport } from "./panels.js";
import { rects } from "./canvas.js";
import { handleAt } from "./handles.js";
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

/** The frame under the pointer on the timeline. */
function frameAt(v: ReviewView, e: PointerEvent): number {
  const r = v.timeline.getBoundingClientRect();
  return Math.max(0, Math.min(total(v) - 1, Math.floor(((e.clientX - r.left) / r.width) * total(v))));
}

/** Move one handle of the work area to frame f. A handle does not go past the other one. */
export function moveHandle(v: ReviewView, which: "in" | "out", f: number) {
  if (which === "in") v.workIn = Math.max(0, Math.min(f, v.workOut));
  else v.workOut = Math.min(total(v) - 1, Math.max(f, v.workIn));
  v.dirty = true;
  paintTransport(v);
}

/** On the timeline, the pointer moves a handle of the work area, or it scrubs. */
export function bindTimeline(v: ReviewView) {
  const timeline = v.timeline;
  const near = (e: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    return handleAt(e.clientX - r.left, r.width, total(v), v.workIn, v.workOut);
  };
  const scrubTo = (e: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    seek(v, ((e.clientX - r.left) / r.width) * total(v));
  };
  timeline.addEventListener("pointerdown", (e) => {
    timeline.setPointerCapture(e.pointerId);
    v.dragging = near(e);
    if (v.dragging) return;
    v.scrubbing = true;
    if (v.playing) stop(v);
    scrubTo(e);
  });
  timeline.addEventListener("pointermove", (e) => {
    if (v.dragging) moveHandle(v, v.dragging, frameAt(v, e));
    else if (v.scrubbing) scrubTo(e);
    else timeline.style.cursor = near(e) ? "col-resize" : "";
  });
  timeline.addEventListener("pointerup", () => { v.scrubbing = false; v.dragging = null; });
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
  else if (k === "Home") seek(v, v.workIn);
  else if (k === "End") seek(v, v.workOut);
  else if (k === "i") setWorkIn(v);
  else if (k === "o") setWorkOut(v);
  else if (k === "x") resetWork(v);
  else if (k === "l") toggleLoop(v);
  else if (k === "]" || k === "[") nextNote(v, k === "]");
}

/** The key i puts the in handle at the playhead. The out handle moves too when it is before the playhead. */
function setWorkIn(v: ReviewView) {
  v.workIn = v.frame;
  if (v.workOut < v.workIn) v.workOut = total(v) - 1;
  v.dirty = true;
  paintTransport(v);
}

/** The key o puts the out handle at the playhead. The in handle moves too when it is after the playhead. */
function setWorkOut(v: ReviewView) {
  v.workOut = v.frame;
  if (v.workIn > v.workOut) v.workIn = 0;
  v.dirty = true;
  paintTransport(v);
}

/** Make the work area all the frames of the render again. */
export function resetWork(v: ReviewView) {
  v.workIn = 0;
  v.workOut = Math.max(0, total(v) - 1);
  v.dirty = true;
  paintTransport(v);
}

/** Turn the loop on or off. The choice stays for the next render. */
export function toggleLoop(v: ReviewView) {
  v.loop = !v.loop;
  localStorage.setItem("cograph-review-loop", v.loop ? "1" : "0");
  paintTransport(v);
}

/** Go to the next note after the frame, or the last note before it. */
function nextNote(v: ReviewView, forward: boolean) {
  const list = v.notes.filter((n): n is Note & { frame_in: number } => !n.parent_id && n.frame_in !== null).sort((a, b) => a.frame_in - b.frame_in);
  const next = forward ? list.find((n) => n.frame_in > v.frame) : [...list].reverse().find((n) => n.frame_in < v.frame);
  if (next) { v.selectedNote = next.id; seek(v, next.frame_in); }
}
