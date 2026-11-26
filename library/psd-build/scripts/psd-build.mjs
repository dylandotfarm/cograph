#!/usr/bin/env node
// psd-build: write a layered PSD from a JSON spec.
//
// Usage: node psd-build.mjs <spec.json> <out.psd> [--force]
//
// The spec lists layers from top to bottom. A PNG path in the spec is
// relative to the folder of the spec. The script prints one warning line
// for each part that Photoshop must draw again (text) or that the flat
// composite draws only as "normal". It does not overwrite a file without
// --force.
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { buildFromSpecFile, SpecError } from "./psdlib.mjs";

const HELP = `Usage: node psd-build.mjs <spec.json> <out.psd> [--force]

Write a layered PSD from a JSON spec. See SKILL.md for the spec format.

  --force   overwrite <out.psd> when it exists
  --help    show this text`;

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { force: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) { console.log(HELP); return 0; }
  if (positionals.length !== 2) { console.error(HELP); return 2; }
  const [specPath, outPath] = positionals;
  if (existsSync(outPath) && !values.force) {
    console.error(`psd-build: ${outPath} exists. Add --force to overwrite it.`);
    return 1;
  }
  try {
    const { buffer, warnings } = buildFromSpecFile(specPath);
    for (const w of warnings) console.error(`warning: ${w}`);
    writeFileSync(outPath, buffer);
    console.log(`psd-build: wrote ${outPath} (${buffer.length} bytes)`);
    return 0;
  } catch (err) {
    if (err instanceof SpecError) { console.error(`psd-build: ${err.message}`); return 1; }
    throw err;
  }
}

process.exitCode = main();
