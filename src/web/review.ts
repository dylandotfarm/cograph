/**
 * The review tab: a player with frame accuracy, A/B compare, drawing on
 * frames, notes, the checks, the changes since the last approved version, and
 * approval.
 *
 * The player shows the JPEG proxy frames of a render package, so frame N is
 * always frame N. When the render has sound, the sound clock drives the
 * picture.
 *
 * The modules in review/ hold the parts of the screen. Each function there
 * takes the ReviewView, the state of one screen.
 */
import { toast } from "./dom.js";
import { onEvent } from "./state.js";
import { errorMessage } from "../node/errors.js";
import { setPlayerSource } from "./playerstate.js";
import { createView, isDone, total, type ReviewOptions, type ReviewView } from "./review/view.js";
import { loadList, onReviewEvent } from "./review/data.js";
import { loop, stop } from "./review/player.js";
import { bindCanvas, bindTimeline, onKey } from "./review/input.js";

export type { ReviewOptions } from "./review/view.js";

export function mountReview(el: HTMLElement, opts: ReviewOptions = {}): () => void {
  const v = createView(el, opts);
  bindCanvas(v);
  bindTimeline(v);
  const keys = (e: KeyboardEvent) => onKey(v, e);
  document.addEventListener("keydown", keys);
  const off = onEvent((e) => onReviewEvent(v, e));
  const ro = new ResizeObserver(() => { v.dirty = true; });
  ro.observe(v.stage);
  ro.observe(v.timeline);
  const unsource = setPlayerSource(() => playerOf(v));
  loop(v);
  loadList(v).catch((e: unknown) => toast(errorMessage(e), "error"));

  return () => {
    v.disposed = true;
    stop(v);
    cancelAnimationFrame(v.raf);
    off();
    unsource();
    ro.disconnect();
    document.removeEventListener("keydown", keys);
    v.sheet?.unmount();
    v.audio?.ctx.close();
  };
}

/** What the @ references of the composer read: the render, the playhead, the work area and the loop. */
function playerOf(v: ReviewView) {
  if (!isDone(v)) return null;
  return { renderId: v.render.id, frame: v.frame, workIn: v.workIn, workOut: v.workOut, frames: total(v), loop: v.loop };
}
