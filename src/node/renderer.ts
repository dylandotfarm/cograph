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
import type { Project, RenderTarget, Rate, Layer } from "../format/types.js";
import { targetLabel } from "../format/types.js";
import { buildTarget, type Built } from "../format/timeline.js";
import { videoSounds } from "../format/video.js";
import { VideoFrames, defaultVideoCache } from "./videoframes.js";
import { renderTimelineFrame, type RenderEnv, type Timeline, type Ctx } from "../format/render.js";
import { mixTimeline, peaksPerFrame, encodeWav, type Stereo } from "../format/audio.js";
import { timecode } from "../format/animate.js";
import { systemFontDirs } from "./fonts.js";
import { FFMPEG, FFPROBE, decodeAudio, loudness, probe, run, parseProbe } from "./media.js";
import { errorMessage } from "./errors.js";
import {
  videoChecks, blackFramesCheck, frozenFramesCheck, loudnessCheck, fontsCheck, assetsCheck, compareCheck, overallStatus,
  type Check, type Checks, type FrameStats,
} from "./checks.js";

export type { Check, Checks, CheckStatus, FrameStats } from "./checks.js";

export const RENDERER_VERSION = "cograph-render 0.1.0";
const GRID_W = 16, GRID_H = 9;
const PROXY_MAX_W = 960;

let fontsReady = false;
function registerSystemFonts() {
  if (fontsReady) return;
  fontsReady = true;
  for (const dir of systemFontDirs()) GlobalFonts.loadFontsFromDir(dir);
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
  /** The directory of the decoded frames of videos. The default is defaultVideoCache(). */
  videoCache?: string;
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
      // The file name is one name of the font, and the family inside the file ("DejaVu Sans" in DejaVuSans.ttf) is another.
      if (!registeredFonts.has(key)) { GlobalFonts.registerFromPath(file, family); GlobalFonts.registerFromPath(file); registeredFonts.add(key); }
    }
  }
  return { images, missing };
}

/** The size of the video and of the proxy frames. Each one is even, for H.264. */
interface PackageSize { W: number; H: number; pw: number; ph: number }

function packageSize(pf: Project["project"], scale: number): PackageSize {
  const W = Math.round((pf.width * scale) / 2) * 2, H = Math.round((pf.height * scale) / 2) * 2;
  const pw = Math.min(PROXY_MAX_W, W), ph = Math.round((H * pw) / W / 2) * 2;
  return { W, H, pw, ph };
}

/**
 * Decode the sound files of the cues and mix the target, with the sound of
 * its videos. A missing sound file goes into `missing`.
 */
async function mixSound(project: Project, built: Built, videos: VideoFrames, resolveAsset: (p: string) => string | null, missing: string[]): Promise<Stereo | null> {
  const { audio, timeline } = built;
  const decoded = new Map<string, Stereo>();
  for (const p of audio) {
    const cue = project.sound[p.cue];
    if (cue?.type === "asset" && !decoded.has(cue.asset)) {
      const file = resolveAsset(cue.asset);
      if (file && existsSync(file)) decoded.set(cue.asset, await decodeAudio(file));
      else missing.push(cue.asset);
    }
  }
  const fromVideos = await videos.samples(videoSounds(timeline));
  return mixTimeline(audio, project.sound, timeline.duration, project.project.rate, (cue) => decoded.get(cue.asset), fromVideos);
}

/** The ffmpeg arguments: raw frames on stdin go to video.mp4 and to the proxy JPEGs. */
function encoderArgs(out: string, size: PackageSize, rate: Rate, draft: boolean, wav: string | null): string[] {
  return [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${size.W}x${size.H}`, "-r", `${rate[0]}/${rate[1]}`, "-i", "pipe:0",
    ...(wav ? ["-i", wav] : []),
    "-map", "0:v", ...(wav ? ["-map", "1:a"] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", draft ? "26" : "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    ...(wav ? ["-c:a", "aac", "-b:a", "192k"] : []),
    join(out, "video.mp4"),
    "-map", "0:v", "-vf", `scale=${size.pw}:${size.ph}`, "-q:v", "3", "-start_number", "0", join(out, "frames", "%05d.jpg"),
  ];
}

/**
 * Draw each frame, measure it, and give it to ffmpeg. The function returns
 * when ffmpeg has written all files, and throws when ffmpeg fails.
 */
async function encodeFrames(args: string[], size: PackageSize, total: number, draw: (ctx: Ctx, frame: number) => Promise<void>, opts: RenderOptions): Promise<{ stats: FrameStats; means: number[] }> {
  const ff = spawn(FFMPEG, args, { stdio: ["pipe", "ignore", "pipe"] });
  let ffErr = "";
  ff.stderr.on("data", (d) => { ffErr += d; });
  const done = new Promise<number>((resolve) => {
    ff.on("close", (c) => resolve(c ?? -1));
    ff.on("error", (e) => { ffErr += String(e.message); resolve(-1); });
  });
  ff.stdin.on("error", () => {});

  const canvas = createCanvas(size.W, size.H);
  const ctx = canvas.getContext("2d");
  const stats: FrameStats = { grid: [GRID_W, GRID_H], frames: [] };
  const means: number[] = [];
  try {
    for (let f = 0; f < total; f++) {
      if (opts.signal?.aborted) throw new Error("the render was cancelled");
      await draw(ctx, f);
      const data = canvas.data();
      const g = brightnessGrid(data, size.W, size.H);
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
  return { stats, means };
}

/** Put the state of a context back to the start, before a frame draws on it. */
function resetContext(ctx: Ctx) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
}

/** The render environment, with the images and the videos of the target. */
function renderEnv(images: Map<string, Image>, videos: VideoFrames): RenderEnv {
  return {
    createCanvas: (w, h) => createCanvas(w, h),
    image: (a) => images.get(a) ?? null,
    video: (a) => videos.source(a),
  };
}

/** The values that `pick` gives for the layers of all clips of a timeline. Null is no value. */
function usedByLayers(timeline: Timeline, pick: (l: Layer) => string | null): Set<string> {
  const used = new Set<string>();
  for (const c of timeline.clips) for (const l of Object.values(c.shot.layerMap)) { const v = pick(l); if (v !== null) used.add(v); }
  return used;
}

/** Render `target` of `project` into the directory `out`. */
export async function renderPackage(project: Project, target: RenderTarget, out: string, opts: RenderOptions): Promise<RenderResult> {
  registerSystemFonts();
  const t0 = Date.now();
  mkdirSync(join(out, "frames"), { recursive: true });
  const pf = project.project;
  const scale = opts.scale ?? 1;
  const size = packageSize(pf, scale);
  const { W, H, pw, ph } = size;
  const built = buildTarget(project, target);
  const { timeline } = built;
  const total = timeline.duration;

  const { images, missing } = await loadAssets(project, opts.resolveAsset);
  const usedImages = usedByLayers(timeline, (l) => (l.type === "image" ? l.props.asset : null));
  const usedVideos = usedByLayers(timeline, (l) => (l.type === "video" ? l.props.asset : null));
  const videos = await VideoFrames.open(project, usedVideos, opts.resolveAsset, opts.videoCache ?? defaultVideoCache(), pf.rate);
  const missingUsed = [...usedImages].filter((a) => !images.has(a)).concat([...usedVideos].filter((a) => !videos.source(a)));
  const env = renderEnv(images, videos);

  const mix = await mixSound(project, built, videos, opts.resolveAsset, missing);
  const wav = join(out, "audio.wav");
  if (mix) writeFileSync(wav, encodeWav(mix));
  writeFileSync(join(out, "peaks.json"), JSON.stringify(mix ? peaksPerFrame(mix, total, pf.rate) : []));

  const args = encoderArgs(out, size, pf.rate, scale < 1, mix ? wav : null);
  const log = [`${FFMPEG} ${args.join(" ")}`];
  const { stats, means } = await encodeFrames(args, size, total, (ctx, f) => videos.draw(() => { resetContext(ctx); renderTimelineFrame(ctx, pf, timeline, f, env, W / pf.width); }), opts);
  writeFileSync(join(out, "stats.json"), JSON.stringify(stats));

  // The contact sheet: twelve frames, four in each row, with the frame number.
  await contactSheet(out, total, pf.rate, pw, ph);

  const written = readdirSync(join(out, "frames")).filter((f) => f.endsWith(".jpg")).length;
  const checks: Check[] = [...videoChecks(total, pf.rate, await probe(join(out, "video.mp4")), written), blackFramesCheck(means), frozenFramesCheck(stats.frames, pf.rate)];
  if (mix) {
    const ld = await loudness(wav).catch((e: unknown) => ({ error: errorMessage(e) }));
    checks.push(loudnessCheck(ld, pf.loudness ?? -16));
  } else {
    checks.push({ id: "loudness", title: "Loudness", status: "info", detail: "the target has no sound" });
  }
  checks.push(fontsCheck(usedByLayers(timeline, (l) => (l.type === "text" ? l.props.font ?? "DejaVu Sans" : null)), (f) => GlobalFonts.has(f)));
  checks.push(assetsCheck(missingUsed, missing, Object.keys(project.assets.assets).length));
  if (opts.compareTo) checks.push(compareCheck(opts.compareTo.stats.frames, stats.frames));
  const result: Checks = { status: overallStatus(checks), checks };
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
export async function renderStill(project: Project, target: RenderTarget, frame: number, file: string, opts: { scale?: number; resolveAsset: (p: string) => string | null; videoCache?: string }) {
  registerSystemFonts();
  const pf = project.project;
  const scale = opts.scale ?? 0.5;
  const W = Math.round(pf.width * scale), H = Math.round(pf.height * scale);
  const { images } = await loadAssets(project, opts.resolveAsset);
  const { timeline } = buildTarget(project, target);
  const usedVideos = usedByLayers(timeline, (l) => (l.type === "video" ? l.props.asset : null));
  const videos = await VideoFrames.open(project, usedVideos, opts.resolveAsset, opts.videoCache ?? defaultVideoCache(), pf.rate);
  const c = createCanvas(W, H);
  const ctx = c.getContext("2d");
  const f = Math.max(0, Math.min(timeline.duration - 1, frame));
  await videos.draw(() => { resetContext(ctx); renderTimelineFrame(ctx, pf, timeline, f, renderEnv(images, videos), scale); });
  writeFileSync(file, c.toBuffer("image/png"));
}

/**
 * The frame rate of a video stream from ffprobe, in lowest terms. The average
 * rate comes first. A rate that ffprobe does not know is 30 fps.
 */
export function probedRate(v: { avg_frame_rate?: string; r_frame_rate?: string } | undefined): Rate {
  const rm = /^(\d+)\/(\d+)$/.exec(v?.avg_frame_rate && v.avg_frame_rate !== "0/0" ? v.avg_frame_rate : v?.r_frame_rate ?? "");
  if (!rm || !(Number(rm[2]) > 0 && Number(rm[1]) > 0)) return [30, 1];
  const g = gcd(Number(rm[1]), Number(rm[2]));
  return [Number(rm[1]) / g, Number(rm[2]) / g];
}

/** The proxies of a video: one JPEG for each frame, and an H.264 MP4. */
async function videoProxies(file: string, name: string, out: string, rate: Rate, pw: number, ph: number, onProgress?: (p: number) => void) {
  // One JPEG for each frame, at a constant rate, so frame N is always the same picture.
  const a = await run(FFMPEG, ["-v", "error", "-y", "-i", file, "-vf", `fps=${rate[0]}/${rate[1]},scale=${pw}:${ph}`, "-q:v", "3", "-start_number", "0", join(out, "frames", "%05d.jpg")]);
  if (a.code !== 0) throw new Error(`ffmpeg cannot read the frames of ${name}: ${a.stderr.trim().slice(-500)}`);
  onProgress?.(0.6);
  const b = await run(FFMPEG, ["-v", "error", "-y", "-i", file, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", join(out, "video.mp4")]);
  if (b.code !== 0) throw new Error(`ffmpeg cannot make an MP4 of ${name}: ${b.stderr.trim().slice(-500)}`);
}

const WAVE_W = PROXY_MAX_W, WAVE_H = 540;

/** For a sound file: a frame for each frame of time, with the waveform, so notes have frames too. */
function waveformFrames(name: string, out: string, frames: number, rate: Rate, peaks: [number, number][]) {
  const c = createCanvas(WAVE_W, WAVE_H);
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
  const j = parseProbe(r.stdout);
  const v = (j.streams ?? []).find((s) => s.codec_type === "video");
  const hasAudio = (j.streams ?? []).some((s) => s.codec_type === "audio");
  const duration = Number(j.format?.duration ?? 0);
  const rate = probedRate(v);
  let W = v?.width ?? 0, H = v?.height ?? 0;
  const pw = v ? Math.min(PROXY_MAX_W, W - (W % 2)) : 0, ph = v ? Math.round((H * pw) / W / 2) * 2 : 0;
  if (v) await videoProxies(file, name, out, rate, pw, ph, onProgress);
  const frames = v ? readdirSync(join(out, "frames")).filter((f) => f.endsWith(".jpg")).length : Math.max(1, Math.round((duration * rate[0]) / rate[1]));
  let peaks: [number, number][] = [];
  if (hasAudio) {
    const s = await decodeAudio(file);
    writeFileSync(join(out, "audio.wav"), encodeWav(s));
    peaks = peaksPerFrame(s, frames, rate);
  }
  writeFileSync(join(out, "peaks.json"), JSON.stringify(peaks));
  if (!v) {
    waveformFrames(name, out, frames, rate, peaks);
    W = WAVE_W; H = WAVE_H;
  }
  await contactSheet(out, frames, rate, pw || WAVE_W, ph || WAVE_H);
  const checks: Checks = { status: "info", checks: [{ id: "source", title: "Source", status: "info", detail: `${name}: ${v ? `${W}x${H}, ` : ""}${frames} frames at ${rate[0]}/${rate[1]}${hasAudio ? ", with sound" : ""}` }] };
  writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  const seconds = (Date.now() - t0) / 1000;
  const result = { frames, width: W, height: H, proxyWidth: pw || WAVE_W, proxyHeight: ph || WAVE_H, rate, hasAudio, checks, seconds };
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ tool: RENDERER_VERSION, source: name, ...result }, null, 2));
  return result;
}
