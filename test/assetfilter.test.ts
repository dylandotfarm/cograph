import { test } from "node:test";
import assert from "node:assert/strict";
import { filterCounts, kindOf, matches, pickAssets, removable, size } from "../src/api/assetfilter.ts";

const used = [{ branch: "main", path: "assets/x" }];
const a = (hash: string, name: string, mime: string | null, branches = used) => ({ hash: `sha256:${hash}`, name, mime, branches });
const store = [
  a("aa11", "frame.png", "image/png"),
  a("bb22", "comp.psd", null, []),
  a("cc33", "take.mov", "video/quicktime", []),
  a("dd44", "font.otf", "font/otf"),
];

test("the kind of a file comes from its MIME type, then from its extension", () => {
  assert.equal(kindOf({ name: "x.bin", mime: "audio/wav" }), "audio");
  assert.equal(kindOf({ name: "data.json", mime: "application/json" }), "text");
  assert.equal(kindOf({ name: "comp.PSD", mime: null }), "image");
  assert.equal(kindOf({ name: "font.otf", mime: "font/otf" }), null);
});

test("a filter that shows no file gets no button", () => {
  assert.deepEqual(filterCounts(store), [{ filter: "image", count: 2 }, { filter: "video", count: 1 }, { filter: "unused", count: 2 }]);
  assert.equal(store.filter((x) => matches(x, null)).length, 4);
});

test("cleanup removes only the selected files that nothing uses", () => {
  assert.deepEqual(removable(store, new Set(["sha256:aa11", "sha256:bb22"])), ["sha256:bb22"]);
});

test("cograph assets picks by kind, extension, use and the start of a hash", () => {
  const names = (q: Parameters<typeof pickAssets>[1]) => pickAssets(store, q).map((x) => x.name);
  assert.deepEqual(names({ ext: ".psd" }), ["comp.psd"]);
  assert.deepEqual(names({ kind: "image", unused: true }), ["comp.psd"]);
  assert.deepEqual(names({ hashes: ["cc3", "sha256:aa"] }), ["frame.png", "take.mov"]);
  assert.equal(names({}).length, 4);
});

test("a size shows bytes, KB, MB and GB", () => {
  assert.deepEqual([300, 2048, 5 * 1024 * 1024, 3 * 1024 ** 3].map(size), ["300 B", "2.0 KB", "5.0 MB", "3.00 GB"]);
});
