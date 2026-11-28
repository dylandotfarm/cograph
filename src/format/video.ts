/**
 * The time of a video layer: which frame of the video shows at a frame of
 * the shot, and which part of the sound of the video plays in a timeline.
 *
 * The frames of a video are counted at the frame rate of the project. The
 * server decodes each video at that rate, so frame N of the video is the
 * picture at N frames of the project after the start of the video.
 */
import type { VideoLayer } from "./types.js";
import type { ImageLike } from "./canvas.js";
import type { VideoSound } from "./audio.js";
import type { Timeline } from "./render.js";

/** A video that the caller can draw. */
export interface VideoSource {
  width: number;
  height: number;
  /** The number of frames, at the frame rate of the project. */
  frames: number;
  /** The picture of frame `i`, or null when it is not ready. */
  frame(i: number): ImageLike | null;
}

/**
 * The frame of the video at frame `frame` of the shot. With `loop`, the video
 * starts again after its last frame. Without it, the first and the last
 * frames hold.
 */
export function videoFrameAt(layer: VideoLayer, frame: number, frames: number): number {
  const p = layer.props;
  const i = (p.offset ?? 0) + Math.floor((frame - (layer.in ?? 0)) * (p.speed ?? 1) + 1e-6);
  if (frames <= 0) return 0;
  if (p.loop) return ((i % frames) + frames) % frames;
  return Math.max(0, Math.min(frames - 1, i));
}

/**
 * The parts of the sound of the videos that play in a timeline. A hidden
 * layer, and a layer with `"audio": false`, make no sound. At a crossfade,
 * the sound of the clip before fades out while the sound of the next clip
 * fades in.
 */
export function videoSounds(tl: Timeline): VideoSound[] {
  const out: VideoSound[] = [];
  tl.clips.forEach((c, ci) => {
    const next = tl.clips[ci + 1];
    const fadeIn = c.transition.type === "crossfade" ? c.transition.duration : 0;
    const fadeOut = next?.transition.type === "crossfade" ? next.transition.duration : 0;
    const end = c.srcIn + c.length;
    for (const id of c.shot.layers) {
      const l = c.shot.layerMap[id];
      if (l?.type !== "video" || l.hidden || l.props.audio === false) continue;
      const a = Math.max(l.in ?? 0, c.srcIn), b = Math.min(l.out ?? c.shot.duration, end);
      if (b <= a) continue;
      const speed = l.props.speed ?? 1;
      out.push({
        asset: l.props.asset,
        at: c.start + a - c.srcIn,
        frames: b - a,
        from: (l.props.offset ?? 0) + (a - (l.in ?? 0)) * speed,
        speed,
        loop: !!l.props.loop,
        fadeIn: a === c.srcIn ? fadeIn : 0,
        fadeOut: b === end ? fadeOut : 0,
      });
    }
  });
  return out;
}
