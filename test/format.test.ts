import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, canonicalNumber } from "../src/format/canonical.ts";
import { valueAt, easingFn, parseColor, formatColor, timecode, noise1 } from "../src/format/animate.ts";
import { validateProject } from "../src/format/validate.ts";
import { loadProject } from "../src/node/load.ts";
import { parseTarget } from "../src/format/types.ts";
import { buildTarget } from "../src/format/timeline.ts";
import { fontInfo } from "../src/format/fontname.ts";
import { fileKind, ASSET_FOLDERS } from "../src/format/filekind.ts";

test("canonical JSON has a fixed key order, short numbers, and one keyframe on each line", () => {
  const a = canonicalJson({ type: "rect", id: "a", transform: { opacity: { keys: [{ v: 0, t: 0, ease: "linear" }, { t: 10, v: 100.123456 }] } }, zeta: 1, alpha: -0 });
  const b = canonicalJson({ alpha: 0, zeta: 1, transform: { opacity: { keys: [{ t: 0, ease: "linear", v: 0 }, { v: 100.123456, t: 10 }] } }, id: "a", type: "rect" });
  assert.equal(a, b);
  assert.match(a, /^\{\n  "id": "a",\n  "type": "rect",/);
  assert.match(a, /\{ "t": 0, "v": 0, "ease": "linear" \},\n/);
  assert.match(a, /"v": 100.1235/);
  assert.ok(a.endsWith("}\n"));
  assert.equal(canonicalNumber(-0), "0");
  assert.equal(canonicalJson(JSON.parse(a)), a, "canonical form is stable");
});

test("keyframes interpolate with easing, hold and colours", () => {
  const k = { keys: [{ t: 0, v: 0, ease: "linear" as const }, { t: 10, v: 100, ease: "hold" as const }, { t: 20, v: 0 }] };
  assert.equal(valueAt(k, -5, 0), 0);
  assert.equal(valueAt(k, 5, 0), 50);
  assert.equal(valueAt(k, 15, 0), 100);
  assert.equal(valueAt(k, 25, 0), 0);
  assert.deepEqual(valueAt({ keys: [{ t: 0, v: [0, 0] }, { t: 10, v: [10, 20] }] }, 5, [0, 0]), [5, 10]);
  assert.equal(valueAt({ keys: [{ t: 0, v: "#000000", ease: "linear" }, { t: 10, v: "#ffffff" }] }, 5, ""), "#808080");
  assert.ok(Math.abs(easingFn([0.42, 0, 0.58, 1])(0.5) - 0.5) < 1e-3);
  assert.ok(easingFn("backOut")(0.6) > 1, "backOut overshoots");
  assert.deepEqual(parseColor("#f80"), [1, 136 / 255, 0, 1]);
  assert.equal(formatColor([1, 0, 0, 0.5]), "#ff000080");
  assert.equal(timecode(95, [30, 1]), "00:00:03:05");
  assert.equal(noise1(1.5, 3), noise1(1.5, 3), "noise is deterministic");
});

test("the demo template validates, and a broken project names each problem", () => {
  const { project, problems } = loadProject("templates/demo");
  const all = validateProject(project, problems);
  assert.deepEqual(all.filter((p) => p.level === "error"), []);
  const broken = structuredClone(project);
  broken.shots.title.layers.push("ghost");
  (broken.shots.title.layerMap.title as any).transform.position = { keys: [{ t: 10, v: [0, 0] }, { t: 5, v: [1, 1], ease: "wobble" }] };
  broken.shots.title.audio!.push({ cue: "nope", at: 0 });
  const errs = validateProject(broken).filter((p) => p.level === "error").map((p) => `${p.file}: ${p.message}`);
  assert.ok(errs.some((e) => e.includes("ghost") && e.includes("does not exist")), errs.join("\n"));
  assert.ok(errs.some((e) => e.includes("frames must go up")));
  assert.ok(errs.some((e) => e.includes('unknown ease "wobble"')));
  assert.ok(errs.some((e) => e.includes('no sound cue "nope"')));
});

test("targets parse, and a sequence crossfade overlaps its clips", () => {
  assert.deepEqual(parseTarget("shot:a"), { kind: "shot", id: "a" });
  assert.deepEqual(parseTarget("title"), { kind: "shot", id: "title" });
  assert.deepEqual(parseTarget("edit"), { kind: "edit" });
  assert.equal(parseTarget("shot:../x"), null);
  const { project } = loadProject("templates/demo");
  const b = buildTarget(project, { kind: "sequence", id: "main" });
  assert.equal(b.timeline.duration, 120 + 150 - 12);
  assert.equal(b.timeline.clips[1].start, 108);
  assert.ok(b.audio.some((a) => a.cue === "pop" && a.at === 108 + 8));
  assert.equal(buildTarget(project, { kind: "edit" }).timeline.duration, 258);
});

test("a crossfade keeps only the overlap that is real, and validation refuses a fade longer than a clip", () => {
  const { project } = loadProject("templates/demo");
  project.shots.title.duration = 5;
  project.sequences.main.clips[1].transition = { type: "crossfade", duration: 12 };
  const b = buildTarget(project, { kind: "sequence", id: "main" });
  assert.equal(b.timeline.clips[1].transition.duration, 4);
  assert.equal(b.timeline.clips[1].start, 1);
  assert.ok(validateProject(project).some((p) => p.level === "error" && /crossfade \(12 frames\) must be shorter/.test(p.message)));
});

test("validation refuses a path with bad points and a gradient with no stops", () => {
  const { project } = loadProject("templates/demo");
  (project.shots.title.layerMap.underline as any).props.points = 5;
  project.shots.title.background = { type: "linear", stops: [] } as any;
  const errs = validateProject(project).filter((p) => p.level === "error").map((p) => p.message);
  assert.ok(errs.some((m) => m.startsWith("props.points")), errs.join("\n"));
  assert.ok(errs.some((m) => m.startsWith("background")), errs.join("\n"));
});

/** A small TrueType file with only a `name` table and an `OS/2` table. */
function tinyFont(names: [number, number, string][], weight: number, italic: boolean): Buffer {
  const enc = names.map(([platform, id, text]) => [platform, id, platform === 1 ? Buffer.from(text, "latin1") : Buffer.from(text, "utf16le").swap16()] as const);
  const strings = Buffer.concat(enc.map((e) => e[2]));
  const name = Buffer.alloc(6 + enc.length * 12);
  name.writeUInt16BE(enc.length, 2);
  name.writeUInt16BE(name.length, 4);
  let off = 0;
  enc.forEach(([platform, id, bytes], i) => {
    const r = 6 + i * 12;
    name.writeUInt16BE(platform, r); name.writeUInt16BE(platform === 3 ? 1 : 0, r + 2); name.writeUInt16BE(platform === 3 ? 0x409 : 0, r + 4);
    name.writeUInt16BE(id, r + 6); name.writeUInt16BE(bytes.length, r + 8); name.writeUInt16BE(off, r + 10);
    off += bytes.length;
  });
  const nameTable = Buffer.concat([name, strings]);
  const os2 = Buffer.alloc(78);
  os2.writeUInt16BE(weight, 4);
  os2.writeUInt16BE(italic ? 1 : 0, 62);
  const head = Buffer.alloc(12 + 2 * 16);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(2, 4);
  head.write("name", 12, "latin1"); head.writeUInt32BE(head.length, 20); head.writeUInt32BE(nameTable.length, 24);
  head.write("OS/2", 28, "latin1"); head.writeUInt32BE(head.length + nameTable.length, 36); head.writeUInt32BE(os2.length, 40);
  return Buffer.concat([head, nameTable, os2]);
}

test("a font file names its family, its weight and its style; the file name may differ", () => {
  assert.deepEqual(fontInfo(tinyFont([[3, 1, "DejaVu Sans"]], 700, false)), { families: ["DejaVu Sans"], weight: 700, italic: false });
  // The typographic family comes first; a Mac name is read too.
  assert.deepEqual(fontInfo(tinyFont([[1, 1, "Inter Display"], [3, 16, "Inter"]], 400, true)), { families: ["Inter", "Inter Display"], weight: 400, italic: true });
  assert.deepEqual(fontInfo(Buffer.from("wOF2 not a ttf")).families, []);
});

test("the kind of a file picks its folder under assets/", () => {
  assert.equal(fileKind("someFont.TTF"), "font");
  assert.equal(ASSET_FOLDERS[fileKind("ref.psd")], "images");
  assert.equal(ASSET_FOLDERS[fileKind("vo.wav")], "sound");
  assert.equal(ASSET_FOLDERS[fileKind("collect.zip")], "files");
  assert.equal(fileKind("no-extension"), "file");
});
