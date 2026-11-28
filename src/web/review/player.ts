/** The playback of the review screen: the clock, play, stop, seek, and the loop of animation frames. */
import { paintTransport, paintNotes, paintFrameLabel } from "./panels.js";
import { draw, drawTimeline } from "./canvas.js";
import { fps, total, type ReviewView } from "./view.js";

function now(v: ReviewView): number {
  const { clock, audio } = v;
  if (clock.audio && audio) return clock.f0 + (audio.ctx.currentTime - clock.t0) * fps(v);
  return clock.f0 + ((performance.now() - clock.t0) / 1000) * fps(v);
}

export function play(v: ReviewView) {
  if (!v.render || v.render.status !== "done") return;
  if (v.playing) return;
  if (v.frame >= v.workOut || v.frame < v.workIn) v.frame = v.workIn;
  v.playing = true;
  const audio = v.audio;
  if (audio?.buf) {
    audio.ctx.resume();
    const src = audio.ctx.createBufferSource();
    src.buffer = audio.buf;
    src.connect(audio.gain);
    src.start(0, v.frame / fps(v));
    audio.src = src;
    v.clock = { t0: audio.ctx.currentTime, f0: v.frame, audio: true };
  } else v.clock = { t0: performance.now(), f0: v.frame, audio: false };
  v.frames?.prefetch(v.frame, 90);
  paintTransport(v);
}

export function stop(v: ReviewView) {
  v.playing = false;
  try { v.audio?.src?.stop(); } catch { /* not started */ }
  if (v.audio) v.audio.src = null;
  paintTransport(v);
}

export function toggle(v: ReviewView) {
  if (v.playing) stop(v);
  else play(v);
}

export function seek(v: ReviewView, f: number) {
  const was = v.playing;
  if (was) stop(v);
  v.frame = Math.max(0, Math.min(total(v) - 1, Math.round(f)));
  v.dirty = true;
  paintTransport(v);
  paintNotes(v);
  if (was) play(v);
}

/** One animation frame: move the playhead, and paint what changed. */
export function loop(v: ReviewView) {
  if (v.disposed) return;
  v.raf = requestAnimationFrame(() => loop(v));
  if (v.playing) {
    let f = Math.floor(now(v));
    if (f > v.workOut) {
      // At the out handle, the loop starts the work area again. With no loop, play stops there.
      stop(v);
      if (v.loop) { v.frame = v.workIn; play(v); f = v.frame; }
      else f = v.workOut;
    }
    if (f !== v.frame) { v.frame = f; v.dirty = true; }
  }
  if (v.frame !== v.lastFrame) {
    v.lastFrame = v.frame;
    paintFrameLabel(v);
    if (!v.playing) paintNotes(v);
  }
  if (v.dirty) {
    v.dirty = false;
    draw(v);
    drawTimeline(v);
  }
}
