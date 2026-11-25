import { test } from "node:test";
import assert from "node:assert/strict";
import { loadProject } from "../src/node/load.ts";
import { exportLottie, exportOtio, exportEdl, exportNotesOtio, prop, trimProp, lottiePath, cueFrames } from "../src/format/export.ts";

test("Lottie export keeps the layers, the keyframes and the timing of a shot", () => {
  const { project } = loadProject("templates/demo");
  const { data, warnings } = exportLottie(project, "title") as any;
  assert.equal(data.fr, 30);
  assert.equal(data.op, 120);
  assert.equal(data.w, 1920);
  const names = data.layers.map((l: any) => l.nm);
  assert.deepEqual(names.slice(0, 2), ["background", "tag"], "the front layer comes first, after the background");
  const ring = data.layers.find((l: any) => l.nm === "ring");
  assert.equal(ring.ip, 10);
  assert.equal(ring.ks.s.a, 1);
  assert.deepEqual(ring.ks.s.k[0].s, [10, 10, 100]);
  assert.ok(ring.shapes[0].it.some((x: any) => x.ty === "st"), "the stroke exports");
  assert.ok(warnings.some((w) => w.includes("particles")), "particles have no Lottie form");
});

test("OTIO export has the clips, the crossfade and the sound tracks of a sequence", () => {
  const { project } = loadProject("templates/demo");
  const { data } = exportOtio(project, { kind: "sequence", id: "main" }) as any;
  assert.equal(data.OTIO_SCHEMA, "Timeline.1");
  const [video, ...sound] = data.tracks.children;
  const clips = video.children.filter((c: any) => c.OTIO_SCHEMA === "Clip.2");
  const tr = video.children.find((c: any) => c.OTIO_SCHEMA === "Transition.1");
  assert.equal(clips.length, 2);
  assert.ok(tr);
  // The clips sit end to end; the sum of their durations is the length of the sequence.
  assert.equal(clips.reduce((n: number, c: any) => n + c.source_range.duration.value, 0), 258);
  assert.ok(sound.length >= 1);
  const edl = exportEdl(project, { kind: "sequence", id: "main" }).data as string;
  assert.match(edl, /^TITLE: Launch sting/);
  assert.match(edl, /002 {2}LOGO {5}V {5}D {4}012/);
  // An odd crossfade: the outgoing clip gives ceil(x/2) frames after the cut.
  project.sequences.main.clips[1].transition = { type: "crossfade", duration: 5 };
  const odd = (exportOtio(project, { kind: "sequence", id: "main" }).data as any).tracks.children[0].children;
  const t5 = odd.find((c: any) => c.OTIO_SCHEMA === "Transition.1");
  assert.equal(t5.in_offset.value, 2);
  assert.equal(t5.out_offset.value, 3);
  assert.equal(odd[0].source_range.duration.value, 120 - 3);
});

test("notes export as OTIO markers with the drawing", () => {
  const { data } = exportNotesOtio("x", 100, 30, "video.mp4", [
    { id: "n1", frame_in: 10, frame_out: 20, text: "bigger", author: "dylan", shapes: [{ type: "box", x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: "#f00", width: 0.004 }], status: "open", created: "" },
  ]) as any;
  const m = data.tracks.children[0].children[0].markers[0];
  assert.equal(m.marked_range.start_time.value, 10);
  assert.equal(m.marked_range.duration.value, 11);
  assert.equal(m.metadata.cograph.annotation.shapes[0].type, "box");
});

test("a Lottie property holds on a hold key and has bezier handles on other keys", () => {
  assert.deepEqual(prop(undefined, 5, (x) => [x]), { a: 0, k: [5] });
  assert.deepEqual(prop(7, 5, (x) => [x]), { a: 0, k: [7] });
  const p = prop({ keys: [{ t: 0, v: 1, ease: "hold" }, { t: 10, v: 2, ease: "linear" }, { t: 20, v: 3 }] }, 0, (x) => [x]);
  assert.deepEqual(p, {
    a: 1,
    k: [{ t: 0, s: [1], h: 1 }, { t: 10, s: [2], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } }, { t: 20, s: [3] }],
  }, "the last key has no handles");
});

test("a trim exports each end as its own property, and a hold key there eases", () => {
  assert.deepEqual(trimProp([10, 80], 0), { a: 0, k: 10 });
  assert.deepEqual(trimProp([10, 80], 1), { a: 0, k: 80 });
  const t = trimProp({ keys: [{ t: 0, v: [0, 0], ease: "hold" }, { t: 30, v: [0, 100] }] }, 1);
  assert.deepEqual(t, { a: 1, k: [{ t: 0, s: [0], o: { x: [0.42], y: [0] }, i: { x: [0.58], y: [1] } }, { t: 30, s: [100] }] });
});

test("a Lottie path has a tangent out of the point before each cubic curve, and a tangent into its end", () => {
  assert.deepEqual(lottiePath([[0, 0], [10, -20, 30, -20, 40, 0], [50, 50]]), {
    i: [[0, 0], [-10, -20], [0, 0]],
    o: [[10, -20], [0, 0], [0, 0]],
    v: [[0, 0], [40, 0], [50, 50]],
  });
});

test("the length of a sound cue in OTIO comes from its kind", () => {
  assert.equal(cueFrames({ id: "p", type: "preset", preset: "pop", duration: 1 }, 30), 45, "a preset is its duration and 0.5 s");
  assert.equal(cueFrames({ id: "p", type: "preset", preset: "pop" }, 30), 45, "the default duration of a preset is 1 s");
  assert.equal(cueFrames({ id: "s", type: "synth", voices: [{ wave: "sine", notes: [{ t: 0, d: 0.5 }, { t: 1, d: 0.3 }] }] }, 30), 45, "a synth cue ends 0.2 s after its last note");
  assert.equal(cueFrames({ id: "a", type: "asset", asset: "assets/vo.wav" }, 30), 60, "an asset is 2 s");
  assert.equal(cueFrames(undefined, 30), 60, "a missing cue is 2 s");
  assert.equal(cueFrames({ id: "s", type: "synth", voices: [] }, 30), 1, "a cue is at least one frame");
});
