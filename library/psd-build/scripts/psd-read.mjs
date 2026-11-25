#!/usr/bin/env node
// psd-read: print the layer tree of a PSD as JSON.
//
// Usage: node psd-read.mjs <file.psd> [--png-dir DIR]
//
// The tree lists layers from top to bottom, as the Layers panel shows
// them. It refuses a document or a layer larger than 30000 px on a side.
// The script does not decode pixels unless you give --png-dir. Then
// it writes one PNG for each pixel or text layer (8-bit documents only),
// and adds the file name to the layer as "png".
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readTree, layerPixels, encodePng } from "./psdlib.mjs";

const HELP = `Usage: node psd-read.mjs <file.psd> [--png-dir DIR]

Print the layer tree of a PSD as JSON (top layer first).

  --png-dir DIR   also write the pixels of each layer to DIR/<index>.png
  --help          show this text`;

function exportPngs(raw, depth, dir) {
  if (depth !== 8) {
    console.error(`psd-read: the document is ${depth}-bit; --png-dir writes only 8-bit documents`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  raw.forEach(({ node, layer }, i) => {
    const pixels = layerPixels(layer);
    if (!pixels) return;
    const file = `${String(i + 1).padStart(3, "0")}.png`;
    writeFileSync(join(dir, file), encodePng(pixels));
    node.png = file;
  });
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "png-dir": { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) { console.log(HELP); return 0; }
  if (positionals.length !== 1) { console.error(HELP); return 2; }
  const dir = values["png-dir"];
  try {
    const { tree, raw } = readTree(readFileSync(positionals[0]), { collect: Boolean(dir) });
    if (dir) exportPngs(raw, tree.depth, dir);
    console.log(JSON.stringify(tree, null, 2));
    return 0;
  } catch (err) {
    console.error(`psd-read: error: ${positionals[0]}: ${err.message}`);
    return 1;
  }
}

process.exitCode = main();
