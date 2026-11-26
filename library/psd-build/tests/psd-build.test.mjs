// Tests for psd-build: build a PSD from the fixture spec, read it back,
// and check the layers, the order, the groups, the sizes and the pixels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readPsd, writePsdBuffer } from "ag-psd";
import {
  buildFromSpecFile, specToPsd, readTree, layerPixels, readPng, SpecError,
} from "../scripts/psdlib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const SPEC = join(FIX, "poster.json");
const SCRIPTS = join(HERE, "..", "scripts");

function build() {
  return buildFromSpecFile(SPEC);
}

function byPath(layers, out = new Map()) {
  for (const l of layers) {
    out.set(l.path, l);
    if (l.layers) byPath(l.layers, out);
  }
  return out;
}

function cli(script, args) {
  return spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: "utf8" });
}

test("the tree keeps the order of the spec, top layer first", () => {
  const { tree } = readTree(build().buffer);
  assert.equal(tree.width, 32);
  assert.equal(tree.height, 24);
  assert.equal(tree.depth, 8);
  assert.deepEqual(tree.layers.map((l) => l.name), ["Title", "Credit", "Art", "Background"]);
  const art = tree.layers[2];
  assert.equal(art.kind, "group");
  assert.deepEqual(art.layers.map((l) => l.name), ["Logo", "Glow", "Hidden ideas"]);
  assert.deepEqual(art.layers[2].layers.map((l) => l.path), ["Art/Hidden ideas/Red box"]);
});

test("the layers keep position, size, opacity, blend and visibility", () => {
  const layers = byPath(readTree(build().buffer).tree.layers);
  assert.deepEqual(
    (({ left, top, width, height }) => ({ left, top, width, height }))(layers.get("Art/Logo")),
    { left: 12, top: 10, width: 8, height: 6 },
  );
  const glow = layers.get("Art/Glow");
  assert.equal(glow.blend, "screen");
  assert.ok(Math.abs(glow.opacity - 0.5) < 0.01);
  assert.equal(layers.get("Background").width, 32);
  assert.equal(layers.get("Background").height, 24);
  assert.equal(layers.get("Art").blend, "pass through");
  assert.ok(Math.abs(layers.get("Art").opacity - 0.9) < 0.01);
  const hidden = layers.get("Art/Hidden ideas");
  assert.equal(hidden.visible, false);
  assert.equal(hidden.opened, false);
  assert.equal(layers.get("Art/Hidden ideas/Red box").width, 4);
});

test("text layers keep the text and the font, and only given pixels", () => {
  const { buffer, warnings } = build();
  const layers = byPath(readTree(buffer).tree.layers);
  const title = layers.get("Title");
  assert.equal(title.kind, "text");
  assert.equal(title.text, "LAUNCH");
  assert.equal(title.font, "ArialMT");
  assert.equal(title.size, 6);
  assert.equal(title.width, 20);
  const credit = layers.get("Credit");
  assert.equal(credit.kind, "text");
  assert.equal(credit.width, 0);
  assert.ok(warnings.some((w) => w.includes('"Credit" has no pixels')));
  assert.ok(warnings.some((w) => w.includes('"Glow" uses "screen"')));
});

test("the pixels of a PNG layer come back the same", () => {
  const { tree, raw } = readTree(build().buffer, { collect: true });
  assert.ok(tree);
  const logo = raw.find((r) => r.node.path === "Art/Logo");
  const back = layerPixels(logo.layer);
  const src = readPng(join(FIX, "logo.png"));
  assert.equal(back.width, src.width);
  assert.equal(back.height, src.height);
  assert.deepEqual(Array.from(back.data), Array.from(src.data));
});

test("the composite shows the visible layers", () => {
  const psd = readPsd(build().buffer, { useImageData: true });
  const px = (x, y) => Array.from(psd.imageData.data.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
  assert.deepEqual(px(0, 0), [0x10, 0x20, 0x30, 255], "the hidden red box is not in the composite");
  const [r, g, b] = px(15, 12);
  assert.ok(r > 150 && g < 120 && b < 120, `the logo is red in the composite, got ${[r, g, b]}`);
});

test("a bad spec gives a clear error", () => {
  const base = { width: 4, height: 4 };
  const cases = [
    [{ ...base, layers: [{ type: "fill", name: "a", color: "#fff", blend: "glow" }] }, /blend mode "glow"/],
    [{ ...base, layers: [{ type: "fill", name: "a", color: "#fff", blend: "pass through" }] }, /only a group/],
    [{ ...base, layers: [{ type: "fill", color: "#fff" }] }, /no "name"/],
    [{ ...base, layers: [{ type: "png", name: "a", png: "missing.png" }] }, /cannot read the PNG/],
    [{ ...base, layers: [{ type: "fill", name: "a", color: "red" }] }, /not #rgb/],
    [{ ...base, layers: [{ type: "shape", name: "a" }] }, /"type" must be one of/],
    [{ ...base, layers: [{ type: "text", name: "a" }] }, /needs "text"/],
    [{ ...base, layers: [{ type: "fill", name: "a", color: "#fff", opacity: 2 }] }, /"opacity"/],
    [{ width: 4, layers: [] }, /"width" and "height"/],
  ];
  for (const [spec, re] of cases) {
    assert.throws(() => specToPsd(spec, FIX), (err) => err instanceof SpecError && re.test(err.message));
  }
});

test("the CLIs build, refuse to overwrite, and export PNGs", () => {
  const dir = mkdtempSync(join(tmpdir(), "psd-build-"));
  const out = join(dir, "poster.psd");
  let r = cli("psd-build.mjs", [SPEC, out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /warning: .*Credit/);
  r = cli("psd-build.mjs", [SPEC, out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--force/);
  assert.equal(cli("psd-build.mjs", [SPEC, out, "--force"]).status, 0);
  const pngs = join(dir, "png");
  r = cli("psd-read.mjs", [out, "--png-dir", pngs]);
  assert.equal(r.status, 0, r.stderr);
  const logo = byPath(JSON.parse(r.stdout).layers).get("Art/Logo");
  assert.ok(logo.png && existsSync(join(pngs, logo.png)));
  assert.deepEqual(Array.from(readPng(join(pngs, logo.png)).data), Array.from(readPng(join(FIX, "logo.png")).data));
  assert.equal(cli("psd-read.mjs", ["--help"]).status, 0);
  assert.equal(cli("psd-build.mjs", ["--help"]).status, 0);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{");
  r = cli("psd-build.mjs", [bad, join(dir, "bad.psd")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read the spec/);
});

test("psd-read refuses a layer larger than 30000 px, also without --png-dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "psd-build-"));
  const file = join(dir, "huge.psb");
  const w = 30001;
  const imageData = { width: w, height: 1, data: new Uint8ClampedArray(w * 4) };
  const psd = { width: 100, height: 100, children: [{ name: "Huge", left: -15000, top: 0, imageData }] };
  writeFileSync(file, writePsdBuffer(psd, { noBackground: true, psb: true }));
  assert.throws(() => readTree(readFileSync(file)), /the layer "Huge" is larger than 30000 px/);
  const r = cli("psd-read.mjs", [file]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^psd-read: error: .*larger than 30000 px/);
  const missing = cli("psd-read.mjs", [join(dir, "none.psd")]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^psd-read: error: /);
});

const HAS_PSD_TOOLS = spawnSync("python3", ["-c", "import psd_tools"]).status === 0;

test("psd-tools reads the same tree", { skip: HAS_PSD_TOOLS ? false : "python3 has no psd_tools module" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "psd-build-"));
  const out = join(dir, "poster.psd");
  writeFileSync(out, build().buffer);
  const code = [
    "import sys, json",
    "from psd_tools import PSDImage",
    "p = PSDImage.open(sys.argv[1])",
    "print(json.dumps([[l.name, l.kind] for l in reversed(list(p))]))",
  ].join("\n");
  const r = spawnSync("python3", ["-c", code, out], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [["Title", "type"], ["Credit", "type"], ["Art", "group"], ["Background", "pixel"]]);
  assert.ok(readFileSync(out).length > 0);
});
