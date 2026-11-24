/**
 * Render a target of a project into a review package.
 *
 * A review package is a directory:
 *
 *   video.mp4       H.264 with AAC sound, at the full size of the project
 *   frames/NNNNN.jpg one JPEG for each frame, at proxy size, for review with frame accuracy
 *   audio.wav       the sound mix, if the target has sound
 *   peaks.json      the waveform: [min, max] for each frame
 *   stats.json      a small grid of brightness for each frame, for checks and compare
 *   contact.png     a contact sheet of twelve frames
 *   checks.json     the result of the automated checks
 *   manifest.json   the tool, the version, the command, the frames and the log
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { createCanvas, GlobalFonts, loadImage, type Image } from "@napi-rs/canvas";
import type { Project, RenderTarget, Rate } from "../format/types.js";
import { targetLabel } from "../format/types.js";
import { buildTarget } from "../format/timeline.js";
import { renderTimelineFrame, type RenderEnv } from "../format/render.js";
import { mixTimeline, peaksPerFrame, encodeWav, type Stereo } from "../format/audio.js";
import { timecode, fps } from "../format/animate.js";
import { FFMPEG, FFPROBE, decodeAudio, loudness, probe, run } from "./media.js";

export const RENDERER_VERSION = "cograph-render 0.1.0";
const GRID_W = 16, GRID_H = 9;
const PROXY_MAX_W = 960;

let fontsReady = false;
function registerSystemFonts() {
  if (fontsReady) return;
  fontsReady = true;
  const home = process.env.HOME ?? "";
  // The font folders of Linux, macOS and Windows.
  for (const dir of ["/usr/share/fonts", "/usr/local/share/fonts", join(home, ".fonts"), join(home, ".local/share/fonts"),
    "/System/Library/Fonts", "/Library/Fonts", join(home, "Library/Fonts"), "C:\\Windows\\Fonts"]) {
    if (existsSync(dir)) GlobalFonts.loadFontsFromDir(dir);
  }
}

export interface RenderOptions {
  /** Output pixels for each project pixel. A draft uses 0.5. */
  scale?: number;
  /** The absolute path of the file for an asset path in the manifest, or null. */
  resolveAsset: (path: string) => string | null;
  /** stats.json of the last approved render of the same target, for compare. */
  compareTo?: { renderId: string; stats: FrameStats } | null;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** Information to write into the manifest. */
  info?: Record<string, unknown>;
}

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

export interface RenderResult {
  frames: number;
  width: number;
  height: number;
  proxyWidth: number;
  proxyHeight: number;
  rate: Rate;
  hasAudio: boolean;
  checks: Checks;
  seconds: number;
}

function brightnessGrid(rgba: Uint8Array | Buffer, w: number, h: number): { grid: number[]; mean: number } {
  const grid: number[] = new Array(GRID_W * GRID_H).fill(0);
  const counts: number[] = new Array(GRID_W * GRID_H).fill(0);
  const step = Math.max(1, Math.floor(Math.min(w, h) / 270));
  let sum = 0, n = 0;
  for (let y = 0; y < h; y += step) {
    const gy = Math.min(GRID_H - 1, Math.floor((y / h) * GRID_H));
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
      const g = gy * GRID_W + Math.min(GRID_W - 1, Math.floor((x / w) * GRID_W));
      grid[g] += l;
      counts[g]++;
      sum += l;
      n++;
    }
  }
  return { grid: grid.map((v, i) => Math.round(v / Math.max(1, counts[i]))), mean: sum / Math.max(1, n) };
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/** True when ffprobe's "n/d" is the same rational rate as [n, d]. */
function sameRate(probed: string | null, rate: Rate): boolean {
  const m = /^(\d+)\/(\d+)$/.exec(probed ?? "");
  if (!m) return false;
  return Number(m[1]) * rate[1] === Number(m[2]) * rate[0];
}

function ranges(frames: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && f === last[1] + 1) last[1] = f;
    else out.push([f, f]);
  }
  return out;
}

function fmtRanges(r: [number, number][], max = 6): string {
  const s = r.slice(0, max).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
  return r.length > max ? `${s} and ${r.length - max} more` : s;
}

/** Write a frame to ffmpeg. If ffmpeg stops, the wait ends with an error, not never. */
async function writeFrame(stdin: NodeJS.WritableStream, buf: Buffer, exited: Promise<number>): Promise<void> {
  if (stdin.write(buf)) return;
  let onDrain: () => void = () => {};
  const drained = new Promise<void>((r) => { onDrain = r; stdin.once("drain", onDrain); });
  const code = await Promise.race([drained.then(() => null), exited]);
  stdin.removeListener("drain", onDrain);
  if (code !== null) throw new Error(`ffmpeg stopped (exit ${code}) before it read all frames`);
}

// The fonts that this process registered, by content hash and family. A server
// renders for a long time, so it registers each face once, not on each render.
const registeredFonts = new Set<string>();

/**
 * Load the images that the assets of a project hold, and register its fonts.
 * A font is available by its file name without the extension. A render and a
 * still both use this, so a still draws the same faces as a render.
 */
async function loadAssets(project: Project, resolveAsset: (p: string) => string | null): Promise<{ images: Map<string, Image>; missing: string[] }> {
  const images = new Map<string, Image>();
  const missing: string[] = [];
  for (const [path, entry] of Object.entries(project.assets.assets)) {
    const file = resolveAsset(path);
    const ext = extname(path).toLowerCase();
    if (!file || !existsSync(file)) { missing.push(path); continue; }
    if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)) images.set(path, await loadImage(readFileSync(file)));
    if ([".ttf", ".otf", ".woff2"].includes(ext)) {
      const family = basename(path, ext);
      const key = `${entry.hash} ${family}`;
      if (!registeredFonts.has(key)) { GlobalFonts.registerFromPath(file, family); registeredFonts.add(key); }
    }
  }
  return { images, missing };
}

/** Render `target` of `project` into the directory `out`. */
export async function renderPackage(project: Project, target: RenderTarget, out: string, opts: RenderOptions): Promise<RenderResult> {
  registerSystemFonts();
  const t0 = Date.now();
  mkdirSync(join(out, "frames"), { recursive: true });
  const log: string[] = [];
  const pf = project.project;
  const scale = opts.scale ?? 1;
  const W = Math.round((pf.width * scale) / 2) * 2, H = Math.round((pf.height * scale) / 2) * 2;
  const pw = Math.min(PROXY_MAX_W, W), ph = Math.round((H * pw) / W / 2) * 2;
  const { timeline, audio } = buildTarget(project, target);
  const total = timeline.duration;

  const { images, missing } = await loadAssets(project, opts.resolveAsset);
  const usedImages = new Set<string>();
  for (const c of timeline.clips) for (const l of Object.values(c.shot.layerMap)) if (l.type === "image") usedImages.add(l.props.asset);
  const missingUsed = [...usedImages].filter((a) => !images.has(a));

  const env: RenderEnv = {
    createCanvas: (w, h) => createCanvas(w, h) as any,
    image: (a) => images.get(a) ?? null,
  };

  // Mix the sound.
  let mix: Stereo | null = null;
  const decoded = new Map<string, Stereo>();
  for (const p of audio) {
    const cue = project.sound[p.cue];
    if (cue?.type === "asset" && !decoded.has(cue.asset)) {
      const file = opts.resolveAsset(cue.asset);
      if (file && existsSync(file)) decoded.set(cue.asset, await decodeAudio(file));
      else missing.push(cue.asset);
    }
  }
  mix = mixTimeline(audio, project.sound, total, pf.rate, (cue) => decoded.get(cue.asset));
  const wav = join(out, "audio.wav");
  if (mix) writeFileSync(wav, encodeWav(mix));
  writeFileSync(join(out, "peaks.json"), JSON.stringify(mix ? peaksPerFrame(mix, total, pf.rate) : []));

  const rate = `${pf.rate[0]}/${pf.rate[1]}`;
  const args = [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", rate, "-i", "pipe:0",
    ...(mix ? ["-i", wav] : []),
    "-map", "0:v", ...(mix ? ["-map", "1:a"] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", scale < 1 ? "26" : "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    ...(mix ? ["-c:a", "aac", "-b:a", "192k"] : []),
    join(out, "video.mp4"),
    "-map", "0:v", "-vf", `scale=${pw}:${ph}`, "-q:v", "3", "-start_number", "0", join(out, "frames", "%05d.jpg"),
  ];
  log.push(`${FFMPEG} ${args.join(" ")}`);
  const ff = spawn(FFMPEG, args, { stdio: ["pipe", "ignore", "pipe"] });
  let ffErr = "";
  ff.stderr.on("data", (d) => { ffErr += d; });
  const done = new Promise<number>((resolve) => {
    ff.on("close", (c) => resolve(c ?? -1));
    ff.on("error", (e) => { ffErr += String(e.message); resolve(-1); });
  });
  ff.stdin.on("error", () => {});

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const stats: FrameStats = { grid: [GRID_W, GRID_H], frames: [] };
  const means: number[] = [];
  try {
    for (let f = 0; f < total; f++) {
      if (opts.signal?.aborted) throw new Error("the render was cancelled");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.filter = "none";
      renderTimelineFrame(ctx, pf, timeline, f, env, W / pf.width);
      const data = canvas.data();
      const g = brightnessGrid(data, W, H);
      stats.frames.push(g.grid);
      means.push(g.mean);
      await writeFrame(ff.stdin, data, done);
      if (opts.onProgress && (f % 5 === 0 || f === total - 1)) opts.onProgress(f + 1, total);
    }
  } catch (e) {
    ff.kill("SIGKILL");
    throw e;
  } finally {
    ff.stdin.end();
  }
  const code = await done;
  if (code !== 0) throw new Error(`ffmpeg failed (exit ${code}): ${ffErr.trim().slice(-2000)}`);
  writeFileSync(join(out, "stats.json"), JSON.stringify(stats));

  // The contact sheet: twelve frames, four in each row, with the frame number.
  await contactSheet(out, total, pf.rate, pw, ph);

  // The checks.
  const checks: Check[] = [];
  const written = readdirSync(join(out, "frames")).filter((f) => f.endsWith(".jpg")).length;
  const pr = await probe(join(out, "video.mp4"));
  checks.push({
    id: "frame-count", title: "Frame count",
    status: written === total && pr.frames === total ? "pass" : "fail",
    detail: `expected ${total}, the video has ${pr.frames ?? "?"}, the proxy has ${written}`,
  });
  checks.push({
    id: "frame-rate", title: "Frame rate",
    status: sameRate(pr.rate, pf.rate) ? "pass" : "fail",
    detail: `expected ${rate} (${fps(pf.rate).toFixed(3)} fps), the video has ${pr.rate}`,
  });
  const black = means.map((m, i) => (m < 3 ? i : -1)).filter((i) => i >= 0);
  const blackR = ranges(black);
  checks.push({
    id: "black-frames", title: "Black frames",
    status: black.length === 0 ? "pass" : black.length > total / 2 ? "fail" : "warn",
    detail: black.length === 0 ? "no black frames" : `${black.length} black frames: ${fmtRanges(blackR)}`,
    ranges: blackR,
  });
  const frozen: number[] = [];
  for (let f = 1; f < total; f++) {
    const a = stats.frames[f - 1], b = stats.frames[f];
    let d = 0;
    for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
    if (d === 0) frozen.push(f);
  }
  const holdLimit = Math.round(fps(pf.rate));
  // A run of k equal pairs is k + 1 equal frames.
  const longHolds = ranges(frozen).filter(([a, b]) => b - a + 2 >= holdLimit).map(([a, b]) => [a - 1, b] as [number, number]);
  checks.push({
    id: "frozen-frames", title: "Frozen frames",
    status: longHolds.length === 0 ? "pass" : "warn",
    detail: longHolds.length === 0 ? `no hold of ${holdLimit} frames or more` : `the picture holds still at frames ${fmtRanges(longHolds)}`,
    ranges: longHolds,
  });
  if (mix) {
    const ld = await loudness(wav).catch((e) => ({ integrated: null, truePeak: null, error: String(e.message) }));
    const targetLufs = pf.loudness ?? -16;
    const peakBad = ld.truePeak !== null && ld.truePeak > -1;
    const lufsOff = ld.integrated !== null && Math.abs(ld.integrated - targetLufs) > 3;
    checks.push("error" in ld ? { id: "loudness", title: "Loudness", status: "warn", detail: `not measured: ${ld.error}` } : {
      id: "loudness", title: "Loudness",
      status: peakBad ? "fail" : lufsOff ? "warn" : "pass",
      detail: `integrated ${ld.integrated ?? "-inf"} LUFS (target ${targetLufs}), peak ${ld.truePeak ?? "-inf"} dBFS (limit -1)`,
    });
  } else {
    checks.push({ id: "loudness", title: "Loudness", status: "info", detail: "the target has no sound" });
  }
  // A text layer that names a font the renderer does not have draws with a fallback face.
  const usedFonts = new Set<string>();
  for (const c of timeline.clips) for (const l of Object.values(c.shot.layerMap)) if (l.type === "text") usedFonts.add(l.props.font ?? "DejaVu Sans");
  const noFont = [...usedFonts].filter((f) => !GlobalFonts.has(f));
  checks.push(noFont.length
    ? { id: "fonts", title: "Fonts", status: "warn", detail: `no font ${noFont.map((f) => `"${f}"`).join(", ")}: the text draws with a fallback face. Bring the font file in with cograph import (its family is the file name without the extension)` }
    : { id: "fonts", title: "Fonts", status: "pass", detail: `${usedFonts.size} font${usedFonts.size === 1 ? "" : "s"}: ${[...usedFonts].join(", ")}` });
  if (missing.length || missingUsed.length) {
    checks.push({ id: "assets", title: "Assets", status: missingUsed.length ? "fail" : "warn", detail: `missing files: ${[...new Set([...missingUsed, ...missing])].join(", ")}` });
  } else {
    checks.push({ id: "assets", title: "Assets", status: "pass", detail: `${Object.keys(project.assets.assets).length} assets in the manifest, none missing` });
  }
  if (opts.compareTo) {
    const prev = opts.compareTo.stats.frames;
    const changed: number[] = [];
    for (let f = 0; f < total; f++) {
      const a = prev[f], b = stats.frames[f];
      if (!a) { changed.push(f); continue; }
      // A frame changed when one cell of the grid changed its mean brightness by 2 or more.
      let d = 0;
      for (let i = 0; i < b.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
      if (d >= 2) changed.push(f);
    }
    const cr = ranges(changed);
    checks.push({
      id: "compare", title: "Compare with the approved render",
      status: "info",
      detail: prev.length !== total
        ? `the length changed from ${prev.length} to ${total} frames; ${changed.length} frames differ`
        : changed.length === 0 ? "no visible change" : `${changed.length} of ${total} frames changed: ${fmtRanges(cr)}`,
      ranges: cr,
    });
  }
  const order: CheckStatus[] = ["fail", "warn", "pass", "info"];
  const status = order.find((s) => s !== "info" && checks.some((c) => c.status === s)) ?? "pass";
  const result: Checks = { status, checks };
  writeFileSync(join(out, "checks.json"), JSON.stringify(result, null, 2));
  const seconds = (Date.now() - t0) / 1000;
  writeFileSync(join(out, "manifest.json"), JSON.stringify({
    tool: RENDERER_VERSION,
    target: targetLabel(target),
    frames: total,
    rate: pf.rate,
    width: W, height: H, proxyWidth: pw, proxyHeight: ph,
    hasAudio: !!mix,
    command: log,
    seconds,
    ...opts.info,
  }, null, 2));
  return { frames: total, width: W, height: H, proxyWidth: pw, proxyHeight: ph, rate: pf.rate, hasAudio: !!mix, checks: result, seconds };
}

async function contactSheet(out: string, total: number, rate: Rate, pw: number, ph: number) {
  const n = Math.min(12, total);
  const cols = 4, rows = Math.ceil(n / cols);
  const tw = 480, th = Math.round((ph * tw) / pw), bar = 28;
  const c = createCanvas(cols * tw + (cols + 1) * 8, rows * (th + bar) + (rows + 1) * 8);
  const x = c.getContext("2d");
  x.fillStyle = "#121212";
  x.fillRect(0, 0, c.width, c.height);
  x.font = '16px "DejaVu Sans Mono"';
  x.textBaseline = "middle";
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0 : Math.round((i * (total - 1)) / (n - 1));
    const img = await loadImage(readFileSync(join(out, "frames", `${String(f).padStart(5, "0")}.jpg`)));
    const cx = 8 + (i % cols) * (tw + 8), cy = 8 + Math.floor(i / cols) * (th + bar + 8);
    x.drawImage(img, cx, cy, tw, th);
    x.fillStyle = "#1b1b1b";
    x.fillRect(cx, cy + th, tw, bar);
    x.fillStyle = "#f5f5f5";
    x.fillText(`frame ${f}`, cx + 8, cy + th + bar / 2);
    x.fillStyle = "#a3a3a3";
    x.textAlign = "right";
    x.fillText(timecode(f, rate), cx + tw - 8, cy + th + bar / 2);
    x.textAlign = "left";
  }
  writeFileSync(join(out, "contact.png"), c.toBuffer("image/png"));
}

/** Render one frame of a target to a PNG, for a still or a board frame. */
export async function renderStill(project: Project, target: RenderTarget, frame: number, file: string, opts: { scale?: number; resolveAsset: (p: string) => string | null }) {
  registerSystemFonts();
  const pf = project.project;
  const scale = opts.scale ?? 0.5;
  const W = Math.round(pf.width * scale), H = Math.round(pf.height * scale);
  const { images } = await loadAssets(project, opts.resolveAsset);
  const { timeline } = buildTarget(project, target);
  const c = createCanvas(W, H);
  renderTimelineFrame(c.getContext("2d"), pf, timeline, Math.max(0, Math.min(timeline.duration - 1, frame)), {
    createCanvas: (w, h) => createCanvas(w, h) as any,
    image: (a) => images.get(a) ?? null,
  }, scale);
  writeFileSync(file, c.toBuffer("image/png"));
}

/**
 * Make a review package from a video or a sound file that a person or an
 * agent placed in a thread space, so the same player plays it frame by frame.
 * The original file stays as it is; the package holds proxies of it.
 */
export async function ingestPackage(file: string, name: string, out: string, onProgress?: (p: number) => void): Promise<RenderResult> {
  registerSystemFonts();
  const t0 = Date.now();
  mkdirSync(join(out, "frames"), { recursive: true });
  const r = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,r_frame_rate,avg_frame_rate,width,height,nb_frames:format=duration", "-of", "json", file]);
  if (r.code !== 0) throw new Error(`ffprobe cannot read ${name}: ${r.stderr.trim()}`);
  const j = JSON.parse(r.stdout.toString());
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video");
  const hasAudio = (j.streams ?? []).some((s: any) => s.codec_type === "audio");
  const duration = Number(j.format?.duration ?? 0);
  let rate: Rate = [30, 1];
  const rm = /^(\d+)\/(\d+)$/.exec(v?.avg_frame_rate && v.avg_frame_rate !== "0/0" ? v.avg_frame_rate : v?.r_frame_rate ?? "");
  if (rm && Number(rm[2]) > 0 && Number(rm[1]) > 0) {
    const g = gcd(Number(rm[1]), Number(rm[2]));
    rate = [Number(rm[1]) / g, Number(rm[2]) / g];
  }
  let W = v?.width ?? 0, H = v?.height ?? 0;
  const pw = v ? Math.min(PROXY_MAX_W, W - (W % 2)) : 0, ph = v ? Math.round((H * pw) / W / 2) * 2 : 0;
  if (v) {
    // One JPEG for each frame, at a constant rate, so frame N is always the same picture.
    const a = await run(FFMPEG, ["-v", "error", "-y", "-i", file, "-vf", `fps=${rate[0]}/${rate[1]},scale=${pw}:${ph}`, "-q:v", "3", "-start_number", "0", join(out, "frames", "%05d.jpg")]);
    if (a.code !== 0) throw new Error(`ffmpeg cannot read the frames of ${name}: ${a.stderr.trim().slice(-500)}`);
    onProgress?.(0.6);
    const b = await run(FFMPEG, ["-v", "error", "-y", "-i", file, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", join(out, "video.mp4")]);
    if (b.code !== 0) throw new Error(`ffmpeg cannot make an MP4 of ${name}: ${b.stderr.trim().slice(-500)}`);
  }
  const frames = v ? readdirSync(join(out, "frames")).filter((f) => f.endsWith(".jpg")).length : Math.max(1, Math.round((duration * rate[0]) / rate[1]));
  let peaks: [number, number][] = [];
  if (hasAudio) {
    const s = await decodeAudio(file);
    writeFileSync(join(out, "audio.wav"), encodeWav(s));
    peaks = peaksPerFrame(s, frames, rate);
  }
  writeFileSync(join(out, "peaks.json"), JSON.stringify(peaks));
  if (!v) {
    // A sound file: a frame for each frame of time, with the waveform, so notes have frames too.
    const c = createCanvas(PROXY_MAX_W, 540);
    const x = c.getContext("2d");
    for (let f = 0; f < frames; f++) {
      x.fillStyle = "#121212"; x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = "#4a5a8a";
      for (let i = 0; i < c.width; i++) {
        const pk = peaks[Math.floor((i / c.width) * frames)] ?? [0, 0];
        x.fillRect(i, 270 - pk[1] * 240, 1, Math.max(1, (pk[1] - pk[0]) * 240));
      }
      x.fillStyle = "#f5f5f5"; x.fillRect(Math.round((f / frames) * c.width), 0, 2, 540);
      x.font = '20px "DejaVu Sans Mono"'; x.fillText(`${name}  ${timecode(f, rate)}`, 16, 30);
      writeFileSync(join(out, "frames", `${String(f).padStart(5, "0")}.jpg`), c.toBuffer("image/jpeg", 80));
    }
    W = PROXY_MAX_W; H = 540;
  }
  await contactSheet(out, frames, rate, pw || PROXY_MAX_W, ph || 540);
  const checks: Checks = { status: "info", checks: [{ id: "source", title: "Source", status: "info", detail: `${name}: ${v ? `${W}x${H}, ` : ""}${frames} frames at ${rate[0]}/${rate[1]}${hasAudio ? ", with sound" : ""}` }] };
  writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  const seconds = (Date.now() - t0) / 1000;
  const result = { frames, width: W, height: H, proxyWidth: pw || PROXY_MAX_W, proxyHeight: ph || 540, rate, hasAudio, checks, seconds };
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ tool: RENDERER_VERSION, source: name, ...result }, null, 2));
  return result;
}
