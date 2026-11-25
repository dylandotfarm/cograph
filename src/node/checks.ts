/**
 * The automated checks of a review package. Each function makes one check
 * from what the render measured, so a test can give it the numbers directly.
 */
import type { Rate } from "../format/types.js";
import { fps } from "../format/animate.js";

export interface FrameStats {
  grid: [number, number];
  /** For each frame, GRID_W * GRID_H brightness values from 0 to 255. */
  frames: number[][];
}

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  /** Frame ranges [first, last] that the check found, for markers on the timeline. */
  ranges?: [number, number][];
}

export interface Checks {
  status: CheckStatus;
  checks: Check[];
}

/** True when ffprobe's "n/d" is the same rational rate as [n, d]. */
export function sameRate(probed: string | null, rate: Rate): boolean {
  const m = /^(\d+)\/(\d+)$/.exec(probed ?? "");
  if (!m) return false;
  return Number(m[1]) * rate[1] === Number(m[2]) * rate[0];
}

/** Sorted frame numbers as runs [first, last]. */
export function ranges(frames: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && f === last[1] + 1) last[1] = f;
    else out.push([f, f]);
  }
  return out;
}

export function fmtRanges(r: [number, number][], max = 6): string {
  const s = r.slice(0, max).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
  return r.length > max ? `${s} and ${r.length - max} more` : s;
}

/** The largest change of one grid cell between two frames. */
function maxDiff(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < b.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
}

/** The frame count and the frame rate of the video and the proxy frames. */
export function videoChecks(total: number, rate: Rate, video: { frames: number | null; rate: string | null }, proxyFrames: number): Check[] {
  return [{
    id: "frame-count", title: "Frame count",
    status: proxyFrames === total && video.frames === total ? "pass" : "fail",
    detail: `expected ${total}, the video has ${video.frames ?? "?"}, the proxy has ${proxyFrames}`,
  }, {
    id: "frame-rate", title: "Frame rate",
    status: sameRate(video.rate, rate) ? "pass" : "fail",
    detail: `expected ${rate[0]}/${rate[1]} (${fps(rate).toFixed(3)} fps), the video has ${video.rate}`,
  }];
}

/** A frame is black when its mean brightness is less than 3. More than half black is a failure. */
export function blackFramesCheck(means: number[]): Check {
  const black = means.map((m, i) => (m < 3 ? i : -1)).filter((i) => i >= 0);
  const r = ranges(black);
  return {
    id: "black-frames", title: "Black frames",
    status: black.length === 0 ? "pass" : black.length > means.length / 2 ? "fail" : "warn",
    detail: black.length === 0 ? "no black frames" : `${black.length} black frames: ${fmtRanges(r)}`,
    ranges: r,
  };
}

/** A hold of one second or more of equal frames is a warning. */
export function frozenFramesCheck(frames: number[][], rate: Rate): Check {
  const frozen: number[] = [];
  for (let f = 1; f < frames.length; f++) if (maxDiff(frames[f - 1], frames[f]) === 0) frozen.push(f);
  const holdLimit = Math.round(fps(rate));
  // A run of k equal pairs is k + 1 equal frames.
  const longHolds = ranges(frozen).filter(([a, b]) => b - a + 2 >= holdLimit).map(([a, b]) => [a - 1, b] as [number, number]);
  return {
    id: "frozen-frames", title: "Frozen frames",
    status: longHolds.length === 0 ? "pass" : "warn",
    detail: longHolds.length === 0 ? `no hold of ${holdLimit} frames or more` : `the picture holds still at frames ${fmtRanges(longHolds)}`,
    ranges: longHolds,
  };
}

/** The loudness of the mix against the target of the project, or an error when ffmpeg did not measure it. */
export function loudnessCheck(ld: { integrated: number | null; truePeak: number | null } | { error: string }, targetLufs: number): Check {
  if ("error" in ld) return { id: "loudness", title: "Loudness", status: "warn", detail: `not measured: ${ld.error}` };
  const peakBad = ld.truePeak !== null && ld.truePeak > -1;
  const lufsOff = ld.integrated !== null && Math.abs(ld.integrated - targetLufs) > 3;
  return {
    id: "loudness", title: "Loudness",
    status: peakBad ? "fail" : lufsOff ? "warn" : "pass",
    detail: `integrated ${ld.integrated ?? "-inf"} LUFS (target ${targetLufs}), peak ${ld.truePeak ?? "-inf"} dBFS (limit -1)`,
  };
}

/** A text layer that names a font the renderer does not have draws with a fallback face. */
export function fontsCheck(used: Set<string>, have: (family: string) => boolean): Check {
  const noFont = [...used].filter((f) => !have(f));
  return noFont.length
    ? { id: "fonts", title: "Fonts", status: "warn", detail: `no font ${noFont.map((f) => `"${f}"`).join(", ")}: the text draws with a fallback face. Bring the font file in with cograph import (its family is the file name without the extension)` }
    : { id: "fonts", title: "Fonts", status: "pass", detail: `${used.size} font${used.size === 1 ? "" : "s"}: ${[...used].join(", ")}` };
}

/** A missing file that a layer uses is a failure. Another missing file is a warning. */
export function assetsCheck(missingUsed: string[], missing: string[], count: number): Check {
  if (missing.length || missingUsed.length) {
    return { id: "assets", title: "Assets", status: missingUsed.length ? "fail" : "warn", detail: `missing files: ${[...new Set([...missingUsed, ...missing])].join(", ")}` };
  }
  return { id: "assets", title: "Assets", status: "pass", detail: `${count} assets in the manifest, none missing` };
}

/** The frames that changed since the approved render. */
export function compareCheck(prev: number[][], frames: number[][]): Check {
  const total = frames.length;
  const changed: number[] = [];
  for (let f = 0; f < total; f++) {
    const a = prev[f];
    if (!a) { changed.push(f); continue; }
    // A frame changed when one cell of the grid changed its mean brightness by 2 or more.
    if (maxDiff(a, frames[f]) >= 2) changed.push(f);
  }
  const cr = ranges(changed);
  return {
    id: "compare", title: "Compare with the approved render",
    status: "info",
    detail: prev.length !== total
      ? `the length changed from ${prev.length} to ${total} frames; ${changed.length} frames differ`
      : changed.length === 0 ? "no visible change" : `${changed.length} of ${total} frames changed: ${fmtRanges(cr)}`,
    ranges: cr,
  };
}

/** The worst status of the checks. An "info" check does not count. */
export function overallStatus(checks: Check[]): CheckStatus {
  const order: CheckStatus[] = ["fail", "warn", "pass", "info"];
  return order.find((s) => s !== "info" && checks.some((c) => c.status === s)) ?? "pass";
}
