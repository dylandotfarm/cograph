import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { loadProject } from "../src/node/load.ts";
import { renderTimelineFrame } from "../src/format/render.ts";
import { buildTarget } from "../src/format/timeline.ts";
import { renderPackage, renderStill } from "../src/node/renderer.ts";
import { mixTimeline, encodeWav, noteFreq, peaksPerFrame } from "../src/format/audio.ts";
import type { Project } from "../src/format/types.ts";

function frameHash(project: Project, frame: number): string {
  const { timeline } = buildTarget(project, { kind: "shot", id: "title" });
  const c = createCanvas(480, 270);
  renderTimelineFrame(c.getContext("2d"), project.project, timeline, frame, { createCanvas: (w, h) => createCanvas(w, h) as any, image: () => null }, 0.25);
  return createHash("sha256").update(c.data()).digest("hex");
}

test("a frame renders the same pixels each time, and different frames differ", () => {
  const { project } = loadProject("templates/demo");
  assert.equal(frameHash(project, 30), frameHash(project, 30));
  assert.notEqual(frameHash(project, 30), frameHash(project, 31));
});

test("a render makes a review package that passes its checks", async () => {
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

test("the black-frame and frozen-frame checks find a black hold", async () => {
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

test("a font that the renderer does not have is a warning, and a font file in the assets is used", async () => {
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

test("a still draws the text with a font file of the project, as a render does", async () => {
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
