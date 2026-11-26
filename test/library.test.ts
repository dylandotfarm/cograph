/**
 * The skills of library/: each folder is a correct skill. The tests of the
 * scripts of each skill run with `npm run test:library`
 * (scripts/test-library.mjs), each in a venv or with the packages of the skill.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog, skillFiles } from "../src/node/catalog.ts";

const LIBRARY = join(import.meta.dirname, "..", "library");

test("each folder of the library is a correct skill", () => {
  const c = buildCatalog(LIBRARY);
  assert.deepEqual(c.problems, []);
  for (const name of ["premiere-interchange", "avid-interchange", "fcpxml", "psd-build", "svg-vector", "usd-edit", "nuke-comp", "reaper-render", "rive-rml", "mogrt-params"]) {
    assert.ok(c.skills.some((s) => s.name === name), name);
  }
});

test("the files of a skill leave out the bytecode of Python", () => {
  const dir = mkdtempSync(join(tmpdir(), "cograph-skill-"));
  mkdirSync(join(dir, "scripts", "__pycache__"), { recursive: true });
  writeFileSync(join(dir, "scripts", "a.py"), "");
  writeFileSync(join(dir, "scripts", "__pycache__", "a.cpython-312.pyc"), "");
  assert.deepEqual(skillFiles(dir), ["scripts/a.py"]);
});
