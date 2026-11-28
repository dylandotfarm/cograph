import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { loadProject } from "../src/node/load.ts";
import { validateProject } from "../src/format/validate.ts";
import { videoFrameAt, videoSounds } from "../src/format/video.ts";
import { buildTarget } from "../src/format/timeline.ts";
import { exportEdl, exportLottie, exportOtio } from "../src/format/export.ts";
import { renderPackage, renderStill } from "../src/node/renderer.ts";
import type { Project, Shot, VideoLayer } from "../src/format/types.ts";

const dir = mkdtempSync(join(tmpdir(), "cograph-video-"));
const cache = join(dir, "cache");

/**
 * A test video: frame n of 30 is grey with the brightness 20 + n * 7, so a
 * pixel tells which frame shows. With `invert`, the brightness is 120 - n * 3.
 * It has a 440 Hz tone when `tone` is true.
 */
function makeVideo(name: string, opts: { invert?: boolean; tone?: boolean } = {}): string {
  const file = join(dir, name);
  const lum = opts.invert ? "120-N*3" : "20+N*7";
  const args = ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=64x36:r=30:d=1,format=gray,geq=lum='${lum}'`];
  if (opts.tone) args.push("-f", "lavfi", "-i", "sine=frequency=440:duration=1");
  args.push("-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv444p", ...(opts.tone ? ["-c:a", "aac", "-shortest"] : []), file);
  const r = spawnSync("ffmpeg", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return file;
}

const clipA = makeVideo("a.mp4", { tone: true });
const clipB = makeVideo("b.mp4", { invert: true, tone: true });

/** The brightness of each frame of a video at its own rate of 30 fps, from ffmpeg. */
function sourceLevels(file: string): number[] {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "gray", "-vf", "scale=1:1", "pipe:1"]);
  return [...r.stdout];
}

/** A project at 24 fps with a video asset at each of `files`, by its path in the manifest. */
function project(files: Record<string, string>): { project: Project; resolve: (p: string) => string | null } {
  const { project } = loadProject("templates/demo");
  project.project = { ...project.project, rate: [24, 1], width: 64, height: 36 };
  project.assets = { assets: {} };
  for (const [path, file] of Object.entries(files)) {
    const hash = `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
    project.assets.assets[path] = { hash, kind: "reference", size: statSync(file).size };
  }
  project.shots = {};
  project.sequences = {};
  project.edit = null;
  project.boards = {};
  return { project, resolve: (p) => files[p] ?? null };
}

function videoLayer(asset: string, props: Partial<VideoLayer["props"]> = {}, extra: Partial<VideoLayer> = {}): VideoLayer {
  return { id: "clip", type: "video", transform: { position: [32, 18] }, props: { asset, size: [64, 36], ...props }, ...extra };
}

function shot(id: string, layer: VideoLayer, duration = 24): Shot {
  return { id, duration, layers: [layer.id], layerMap: { [layer.id]: layer } };
}

/** The brightness of the middle pixel of a frame of a target. */
async function pixel(pr: Project, resolve: (p: string) => string | null, target: string, frame: number): Promise<number> {
  const out = join(dir, `still-${target.replace(":", "-")}-${frame}.png`);
  const [kind, id] = target.split(":") as ["shot" | "sequence", string];
  await renderStill(pr, { kind, id }, frame, out, { scale: 1, resolveAsset: resolve, videoCache: cache });
  const img = await loadImage(readFileSync(out));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  return x.getImageData(32, 18, 1, 1).data[0];
}

/** The index of the level nearest to `v`. */
function nearest(levels: number[], v: number): number {
  let best = 0;
  levels.forEach((l, i) => { if (Math.abs(l - v) < Math.abs(levels[best] - v)) best = i; });
  return best;
}

test("the frame of a video at a frame of the shot follows the offset, the speed and the loop", () => {
  const l = videoLayer("assets/video/a.mp4", { offset: 5, speed: 2 }, { in: 10 });
  assert.equal(videoFrameAt(l, 10, 100), 5);
  assert.equal(videoFrameAt(l, 13, 100), 11);
  assert.equal(videoFrameAt(l, 200, 100), 99, "the last frame holds");
  assert.equal(videoFrameAt(l, 0, 100), 0, "before the start, the first frame holds");
  const half = videoLayer("assets/video/a.mp4", { speed: 0.5 });
  assert.deepEqual([0, 1, 2, 3].map((f) => videoFrameAt(half, f, 100)), [0, 0, 1, 1]);
  const loop = videoLayer("assets/video/a.mp4", { loop: true });
  assert.equal(videoFrameAt(loop, 23, 10), 3);
});

test("validation finds a video layer with a missing asset, and with an asset that is not a video", () => {
  const { project: pr } = project({ "assets/video/a.mp4": clipA });
  pr.assets.assets["assets/images/logo.png"] = { ...pr.assets.assets["assets/video/a.mp4"] };
  pr.shots.missing = shot("missing", videoLayer("assets/video/none.mp4"));
  pr.shots.picture = shot("picture", videoLayer("assets/images/logo.png"));
  pr.shots.bad = shot("bad", videoLayer("assets/video/a.mp4", { offset: -1, speed: 0 }));
  const errs = validateProject(pr).filter((p) => p.level === "error").map((p) => `${p.file}: ${p.message}`);
  assert.ok(errs.some((e) => e.startsWith("shots/missing/") && e.includes(`"assets/video/none.mp4" is not in assets.json`)), errs.join("\n"));
  assert.ok(errs.some((e) => e.startsWith("shots/picture/") && e.includes("is not a video")), errs.join("\n"));
  assert.ok(errs.some((e) => e.startsWith("shots/bad/") && e.includes("props.offset")), errs.join("\n"));
  assert.ok(errs.some((e) => e.startsWith("shots/bad/") && e.includes("props.speed")), errs.join("\n"));
});

test("validation warns when the offset and the length of a layer go past the end of the video", () => {
  const { project: pr } = project({ "assets/video/a.mp4": clipA });
  pr.shots.long = shot("long", videoLayer("assets/video/a.mp4", { offset: 10 }), 24);
  const media = { videoFrames: () => 24 };
  const warn = validateProject(pr, [], media).filter((p) => p.level === "warning");
  assert.ok(warn.some((w) => w.file === "shots/long/layers/clip.json" && w.message.includes("has 24 frames")), JSON.stringify(warn));
  pr.shots.long.layerMap.clip = videoLayer("assets/video/a.mp4", { offset: 10, loop: true });
  assert.equal(validateProject(pr, [], media).filter((p) => p.level === "warning").length, 0, "a loop does not end");
  assert.equal(validateProject(pr).filter((p) => p.level === "warning").length, 0, "with no length, there is no warning");
  // 12 frames at speed 2 from offset 1 show frames 1 to 23 of a video of 24 frames: no warning.
  pr.shots.long.layerMap.clip = videoLayer("assets/video/a.mp4", { offset: 1, speed: 2 }, { out: 12 });
  assert.equal(validateProject(pr, [], media).filter((p) => p.level === "warning").length, 0, "the last frame is in the video");
  pr.shots.long.layerMap.clip = videoLayer("assets/video/a.mp4", { offset: 2, speed: 2 }, { out: 12 });
  assert.equal(validateProject(pr, [], media).filter((p) => p.level === "warning").length, 1, "one frame past the end");
});

test("a 30 fps video in a 24 fps shot shows the nearest frame of the video, and its sound is in the mix", async () => {
  const { project: pr, resolve } = project({ "assets/video/a.mp4": clipA });
  pr.shots.s = shot("s", videoLayer("assets/video/a.mp4"));
  const levels = sourceLevels(clipA);
  assert.equal(levels.length, 30);
  // Frame k of the shot is at k / 24 s. The nearest frame of the video is round(k * 30 / 24). Each k here is far from a tie.
  for (const k of [0, 1, 3, 4, 5, 8, 12, 20, 23]) {
    assert.equal(nearest(levels, await pixel(pr, resolve, "shot:s", k)), Math.round((k * 30) / 24), `frame ${k}`);
  }
  const out = mkdtempSync(join(dir, "pkg-"));
  const r = await renderPackage(pr, { kind: "shot", id: "s" }, out, { resolveAsset: resolve, videoCache: cache });
  assert.equal(r.frames, 24);
  assert.equal(r.hasAudio, true, "the sound of the video is in the render");
  const peaks = JSON.parse(readFileSync(join(out, "peaks.json"), "utf8")) as [number, number][];
  assert.ok(peaks.slice(2, 22).every((p) => p[1] > 0.05), "the tone plays through the shot");
  assert.notEqual(r.checks.checks.find((c) => c.id === "assets")?.status, "fail");
});

test("a video layer with no sound, or with \"audio\": false, adds nothing to the mix", async () => {
  const { project: pr, resolve } = project({ "assets/video/a.mp4": clipA });
  pr.shots.s = shot("s", videoLayer("assets/video/a.mp4", { audio: false }), 6);
  const r = await renderPackage(pr, { kind: "shot", id: "s" }, mkdtempSync(join(dir, "pkg-")), { resolveAsset: resolve, videoCache: cache });
  assert.equal(r.hasAudio, false);
});

test("a sequence of two shots with video layers crossfades the pictures and the sound", async () => {
  const { project: pr, resolve } = project({ "assets/video/a.mp4": clipA, "assets/video/b.mp4": clipB });
  pr.shots.a = shot("a", videoLayer("assets/video/a.mp4"));
  pr.shots.b = shot("b", videoLayer("assets/video/b.mp4"));
  pr.sequences.main = { id: "main", clips: [{ shot: "a" }, { shot: "b", transition: { type: "crossfade", duration: 6 } }] };
  assert.equal(validateProject(pr).filter((p) => p.level === "error").length, 0);
  const { timeline } = buildTarget(pr, { kind: "sequence", id: "main" });
  assert.equal(timeline.duration, 42);
  const sounds = videoSounds(timeline);
  assert.deepEqual(sounds.map((s) => [s.asset, s.at, s.frames, s.fadeIn, s.fadeOut]), [["assets/video/a.mp4", 0, 24, 0, 6], ["assets/video/b.mp4", 18, 24, 6, 0]]);

  const a = sourceLevels(clipA), b = sourceLevels(clipB);
  // Before the crossfade, clip a shows; after it, clip b shows from its frame 6.
  assert.equal(nearest(a, await pixel(pr, resolve, "sequence:main", 10)), Math.round((10 * 30) / 24));
  assert.equal(nearest(b, await pixel(pr, resolve, "sequence:main", 30)), Math.round((12 * 30) / 24));
  // In the middle of the crossfade, the pixel is between the two clips.
  const mid = await pixel(pr, resolve, "sequence:main", 19);
  const fromA = a[Math.round((19 * 30) / 24)], fromB = b[Math.round((1 * 30) / 24)];
  assert.ok(mid > Math.min(fromA, fromB) + 5 && mid < Math.max(fromA, fromB) - 5, `${mid} is between ${fromA} and ${fromB}`);

  const out = mkdtempSync(join(dir, "pkg-"));
  const r = await renderPackage(pr, { kind: "sequence", id: "main" }, out, { resolveAsset: resolve, videoCache: cache });
  assert.equal(r.frames, 42);
  assert.equal(r.hasAudio, true);
  const peaks = JSON.parse(readFileSync(join(out, "peaks.json"), "utf8")) as [number, number][];
  assert.ok([5, 20, 35].every((f) => peaks[f][1] > 0.05), "the sound plays before, in and after the crossfade");
});

test("the exporters make a video layer a clip of media in OTIO and EDL, and Lottie says that it cannot hold it", () => {
  const { project: pr } = project({ "assets/video/a.mp4": clipA });
  pr.shots.a = shot("a", videoLayer("assets/video/a.mp4", { offset: 3 }, { in: 4 }));
  pr.sequences.main = { id: "main", clips: [{ shot: "a" }] };
  const otio = exportOtio(pr, { kind: "sequence", id: "main" }).data;
  const media = otio.tracks.children.find((t) => t.name === "Media 1");
  assert.ok(media, "a media track");
  const clip = media.children.find((c) => c.OTIO_SCHEMA === "Clip.2");
  assert.ok(clip && clip.OTIO_SCHEMA === "Clip.2");
  assert.equal(clip.media_references.DEFAULT_MEDIA.target_url, "assets/video/a.mp4");
  assert.equal(clip.source_range.start_time.value, 3);
  assert.equal(clip.source_range.duration.value, 20);
  assert.equal(media.children[0].OTIO_SCHEMA, "Gap.1", "the clip starts at frame 4 of the sequence");
  const edl = exportEdl(pr, { kind: "sequence", id: "main" }).data;
  assert.match(edl, /\* SOURCE FILE: assets\/video\/a\.mp4 00:00:00:03 00:00:00:23 AT 00:00:00:04/);
  // At speed 2, the layer of 20 frames uses 40 frames of the video.
  pr.shots.a.layerMap.clip = videoLayer("assets/video/a.mp4", { offset: 3, speed: 2, loop: true }, { in: 4 });
  const fast = exportOtio(pr, { kind: "sequence", id: "main" });
  const fastClip = fast.data.tracks.children.find((t) => t.name === "Media 1")?.children.find((c) => c.OTIO_SCHEMA === "Clip.2");
  assert.ok(fastClip && fastClip.OTIO_SCHEMA === "Clip.2");
  assert.equal(fastClip.source_range.start_time.value, 3);
  assert.equal(fastClip.source_range.duration.value, 40);
  assert.deepEqual(fastClip.effects, [{ OTIO_SCHEMA: "LinearTimeWarp.1", name: "speed", time_scalar: 2 }]);
  assert.ok(fast.warnings.some((w) => w.includes("only the first pass")), "a loop is a warning");
  const fastEdl = exportEdl(pr, { kind: "sequence", id: "main" });
  assert.match(fastEdl.data, /\* SOURCE FILE: assets\/video\/a\.mp4 00:00:00:03 00:00:01:19 AT 00:00:00:04/);
  assert.ok(fastEdl.warnings.some((w) => w.includes("speed 2")));
  const lottie = exportLottie(pr, "a");
  assert.equal(lottie.data.layers.filter((l) => l.nm === "clip").length, 0);
  assert.ok(lottie.warnings.some((w) => w.includes("Lottie cannot hold a video")));
});
