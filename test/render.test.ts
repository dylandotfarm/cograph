import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { loadProject } from "../src/node/load.ts";
import { renderTimelineFrame, renderShotFrame, sceneShot } from "../src/format/render.ts";
import { buildTarget } from "../src/format/timeline.ts";
import { renderPackage, renderStill, probedRate } from "../src/node/renderer.ts";
import { blackFramesCheck, frozenFramesCheck, compareCheck, loudnessCheck, assetsCheck, overallStatus, videoChecks, ranges } from "../src/node/checks.ts";
import { drawShapes } from "../src/format/annotate.ts";
import { mixTimeline, encodeWav, noteFreq, peaksPerFrame } from "../src/format/audio.ts";
import type { Project } from "../src/format/types.ts";
import { RENDERS } from "./timeout.ts";

function frameHash(project: Project, frame: number): string {
  const { timeline } = buildTarget(project, { kind: "shot", id: "title" });
  const c = createCanvas(480, 270);
  renderTimelineFrame(c.getContext("2d"), project.project, timeline, frame, { createCanvas: (w, h) => createCanvas(w, h), image: () => null }, 0.25);
  return createHash("sha256").update(c.data()).digest("hex");
}

test("a frame renders the same pixels each time, and different frames differ", () => {
  const { project } = loadProject("templates/demo");
  assert.equal(frameHash(project, 30), frameHash(project, 30));
  assert.notEqual(frameHash(project, 30), frameHash(project, 31));
});

test("a render makes a review package that passes its checks", RENDERS, async () => {
  const { project } = loadProject("templates/demo");
  // A short shot keeps the test fast.
  project.shots.title.duration = 24;
  const out = mkdtempSync(join(tmpdir(), "cograph-pkg-"));
  const r = await renderPackage(project, { kind: "shot", id: "title" }, out, { scale: 0.25, resolveAsset: () => null });
  assert.equal(r.frames, 24);
  for (const f of ["video.mp4", "audio.wav", "peaks.json", "stats.json", "contact.png", "checks.json", "manifest.json"]) assert.ok(existsSync(join(out, f)), f);
  assert.equal(readdirSync(join(out, "frames")).length, 24);
  const checks = JSON.parse(readFileSync(join(out, "checks.json"), "utf8"));
  const byId = Object.fromEntries(checks.checks.map((c: any) => [c.id, c.status]));
  assert.equal(byId["frame-count"], "pass");
  assert.equal(byId["frame-rate"], "pass");
  assert.equal(JSON.parse(readFileSync(join(out, "peaks.json"), "utf8")).length, 24);
});

test("the black-frame and frozen-frame checks find a black hold", RENDERS, async () => {
  const { project } = loadProject("templates/demo");
  project.shots.title = { ...project.shots.title, duration: 40, background: "#000000", layers: [], layerMap: {}, audio: [] };
  const out = mkdtempSync(join(tmpdir(), "cograph-pkg-"));
  const r = await renderPackage(project, { kind: "shot", id: "title" }, out, { scale: 0.25, resolveAsset: () => null });
  const byId = Object.fromEntries(r.checks.checks.map((c) => [c.id, c]));
  assert.equal(byId["black-frames"].status, "fail");
  assert.equal(byId["frozen-frames"].status, "warn");
  assert.equal(byId.loudness.status, "info");
  assert.equal(r.checks.status, "fail");
});

test("the synthesizer mixes cues at their frames into a WAV", () => {
  assert.ok(Math.abs(noteFreq("A4") - 440) < 1e-9);
  assert.ok(Math.abs(noteFreq("C5") - 523.2511) < 1e-3);
  const cues = { p: { id: "p", type: "preset" as const, preset: "pop" as const } };
  const mix = mixTimeline([{ cue: "p", at: 15 }], cues, 30, [30, 1], () => undefined)!;
  assert.equal(mix.left.length, 48000);
  assert.equal(mix.left[1000], 0, "silent before the cue");
  assert.ok(mix.left.slice(24000, 26000).some((x) => Math.abs(x) > 0.05), "sound after the cue");
  const peaks = peaksPerFrame(mix, 30, [30, 1]);
  assert.equal(peaks[0][1], 0);
  assert.ok(peaks[15][1] > 0);
  const wav = encodeWav(mix);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
  assert.equal(wav.length, 44 + 48000 * 4);
});

test("a font that the renderer does not have is a warning, and a font file in the assets is used", RENDERS, async () => {
  const { project } = loadProject("templates/demo");
  project.shots.title.duration = 6;
  (project.shots.title.layerMap.title as any).props.font = "No Such Face";
  const out = mkdtempSync(join(tmpdir(), "cograph-pkg-"));
  let r = await renderPackage(project, { kind: "shot", id: "title" }, out, { scale: 0.25, resolveAsset: () => null });
  const fonts = r.checks.checks.find((c) => c.id === "fonts")!;
  assert.equal(fonts.status, "warn");
  assert.match(fonts.detail, /No Such Face/);
  // The same face as a file of the project: its family is the file name.
  const ttf = "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf";
  if (!existsSync(ttf)) return;
  (project.shots.title.layerMap.title as any).props.font = "ProjectFace";
  project.assets.assets["assets/fonts/ProjectFace.ttf"] = { hash: "sha256:" + "0".repeat(64), kind: "reference", size: 1 };
  r = await renderPackage(project, { kind: "shot", id: "title" }, mkdtempSync(join(tmpdir(), "cograph-pkg-")), { scale: 0.25, resolveAsset: (p) => (p.endsWith("ProjectFace.ttf") ? ttf : null) });
  assert.equal(r.checks.checks.find((c) => c.id === "fonts")!.status, "pass");
});

test("a still draws the text with a font file of the project, as a render does", RENDERS, async () => {
  const ttf = "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf";
  if (!existsSync(ttf)) return;
  const { project } = loadProject("templates/demo");
  const title = (project.shots.title.layerMap.title as any).props;
  title.weight = "normal";
  project.assets.assets["assets/fonts/StillFace.ttf"] = { hash: "sha256:" + "0".repeat(64), kind: "reference", size: 1 };
  const dir = mkdtempSync(join(tmpdir(), "cograph-still-"));
  const still = async (font: string) => {
    title.font = font;
    const file = join(dir, `${font}.png`);
    await renderStill(project, { kind: "shot", id: "title" }, 60, file, { scale: 0.25, resolveAsset: (p) => (p.endsWith("StillFace.ttf") ? ttf : null) });
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  };
  // StillFace is DejaVu Serif under the name of its file. Draw it first: a family
  // that skia once failed to find keeps its fallback face for the whole process.
  assert.equal(await still("StillFace"), await still("DejaVu Serif"), "the still did not draw with the font file of the project");
});

test("the checks of a package come from the numbers that the render measured", () => {
  assert.deepEqual(ranges([1, 2, 3, 7, 9, 10]), [[1, 3], [7, 7], [9, 10]]);
  const [count, rate] = videoChecks(24, [30000, 1001], { frames: 24, rate: "60000/2002" }, 23);
  assert.equal(count.status, "fail", "the proxy has one frame too few");
  assert.equal(rate.status, "pass", "the same rate in other terms");
  assert.equal(blackFramesCheck([0, 0, 50, 50]).status, "warn", "half of the frames is not more than half");
  assert.equal(blackFramesCheck([0, 0, 0, 50]).status, "fail");
  assert.deepEqual(blackFramesCheck([0, 0, 0, 50]).ranges, [[0, 2]]);
  // 30 equal frames at 30 fps is a hold of one second; 29 is not.
  const still = (n: number) => Array.from({ length: n }, () => [1, 2, 3]);
  assert.equal(frozenFramesCheck([...still(29), [9, 9, 9]], [30, 1]).status, "pass");
  const frozen = frozenFramesCheck([[0, 0, 0], ...still(30)], [30, 1]);
  assert.equal(frozen.status, "warn");
  assert.deepEqual(frozen.ranges, [[1, 30]]);
  // A cell must change by 2 or more; a frame that the approved render does not have changed.
  const cmp = compareCheck([[10, 10], [10, 10]], [[11, 10], [10, 12], [0, 0]]);
  assert.deepEqual(cmp.ranges, [[1, 2]]);
  assert.match(cmp.detail, /the length changed from 2 to 3 frames; 2 frames differ/);
  assert.equal(loudnessCheck({ integrated: -16, truePeak: -0.5 }, -16).status, "fail", "the peak is over -1 dBFS");
  assert.equal(loudnessCheck({ integrated: -20, truePeak: -3 }, -16).status, "warn", "4 LU from the target");
  assert.equal(loudnessCheck({ error: "no ffmpeg" }, -16).detail, "not measured: no ffmpeg");
  assert.equal(assetsCheck([], ["assets/x.png"], 1).status, "warn", "a missing file that no layer uses");
  assert.equal(assetsCheck(["assets/x.png"], ["assets/x.png"], 1).detail, "missing files: assets/x.png");
  assert.equal(overallStatus([{ id: "a", title: "", status: "info", detail: "" }]), "pass");
  assert.equal(overallStatus([count, rate, { id: "a", title: "", status: "warn", detail: "" }]), "fail");
});

test("the rate of a source video is in lowest terms, and an unknown rate is 30 fps", () => {
  assert.deepEqual(probedRate({ avg_frame_rate: "60/2", r_frame_rate: "25/1" }), [30, 1]);
  assert.deepEqual(probedRate({ avg_frame_rate: "0/0", r_frame_rate: "30000/1001" }), [30000, 1001]);
  assert.deepEqual(probedRate({ r_frame_rate: "0/1" }), [30, 1]);
  assert.deepEqual(probedRate(undefined), [30, 1]);
});

test("a null 2D context is an error with a message", () => {
  const { project } = loadProject("templates/demo");
  const fr = Object.values(project.boards.main.frameMap)[0];
  const env = { createCanvas: (w: number, h: number) => createCanvas(w, h), image: () => null };
  assert.throws(() => renderShotFrame(null, { project: project.project, shot: sceneShot(fr), frame: 0, env, scale: 1 }), /no 2D context/);
  assert.throws(() => drawShapes(null, [], 10, 10), /no 2D context/);
});
