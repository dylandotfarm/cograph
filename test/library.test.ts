/**
 * The skills of library/: each folder is a correct skill, and the tests of
 * each skill pass. The Python tests need python3, and the OTIO tests need
 * the packages in requirements.txt of the skill. Without them the test is
 * skipped, but not in CI: CI installs them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildCatalog, skillFiles } from "../src/node/catalog.ts";

const LIBRARY = join(import.meta.dirname, "..", "library");

test("each folder of the library is a correct skill", () => {
  const c = buildCatalog(LIBRARY);
  assert.deepEqual(c.problems, []);
  assert.ok(c.skills.some((s) => s.name === "premiere-interchange"));
});

test("the files of a skill leave out the bytecode of Python", () => {
  const dir = mkdtempSync(join(tmpdir(), "cograph-skill-"));
  mkdirSync(join(dir, "scripts", "__pycache__"), { recursive: true });
  writeFileSync(join(dir, "scripts", "a.py"), "");
  writeFileSync(join(dir, "scripts", "__pycache__", "a.cpython-312.pyc"), "");
  assert.deepEqual(skillFiles(dir), ["scripts/a.py"]);
});

const hasPython = spawnSync("python3", ["--version"]).status === 0;

for (const name of existsSync(LIBRARY) ? readdirSync(LIBRARY).sort() : []) {
  const tests = join(LIBRARY, name, "tests");
  if (!existsSync(tests) || !readdirSync(tests).some((f) => /^test_.*\.py$/.test(f))) continue;
  test(`the Python tests of ${name} pass`, (t) => {
    if (!hasPython && !process.env.CI) return t.skip("python3 is not installed");
    const r = spawnSync("python3", ["-m", "unittest", "discover", "-s", "tests"], {
      cwd: join(LIBRARY, name), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    const out = `${r.stderr}${r.stdout}`;
    if (r.status !== 0 && !process.env.CI && out.includes("ModuleNotFoundError")) {
      return t.skip(`a Python package is not installed: pip install -r library/${name}/requirements.txt`);
    }
    assert.equal(r.status, 0, out);
  });
}
