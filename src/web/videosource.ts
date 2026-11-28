/**
 * A video layer in the browser: a <video> element that seeks to the frame
 * that the renderer asks for. A seek takes time, so the first ask draws
 * nothing, and the element calls `onReady` when the frame is there.
 */
import type { Rate } from "../format/types.js";
import type { VideoSource } from "../format/video.js";
import { fps } from "../format/animate.js";

/** A muted <video> element for the file at `url`. `onReady` runs each time it has a new frame to draw. */
export function videoElement(url: string, onReady: () => void): HTMLVideoElement {
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  el.preload = "auto";
  el.addEventListener("loadeddata", onReady);
  el.addEventListener("seeked", onReady);
  el.src = url;
  return el;
}

/** The element as a source for the renderer, with the frames counted at the frame rate of the project. */
export function videoSource(el: HTMLVideoElement, rate: Rate): VideoSource {
  const f = fps(rate);
  return {
    width: el.videoWidth,
    height: el.videoHeight,
    frames: Number.isFinite(el.duration) ? Math.max(1, Math.round(el.duration * f)) : 0,
    frame: (i) => {
      if (el.readyState < 2 || el.seeking) return null;
      // The middle of the frame, so a rounding error does not show the frame before.
      const t = (i + 0.5) / f;
      if (Math.abs(el.currentTime - t) > 0.5 / f) { el.currentTime = t; return null; }
      return el;
    },
  };
}
