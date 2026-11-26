// Run the tests of each skill of the library.
//
// A skill with requirements.txt is Python: the runner makes a venv in
// library/<skill>/.venv (with uv when the machine has it), installs the requirements, and runs
// `python -m unittest discover -s tests`. A skill with package.json is Node:
// the runner runs `npm install` and `node --test "tests/**/*.test.mjs"`. A skill can have
// both. A test that needs an app that the machine does not have (Nuke,
// REAPER, the Rive CLI) skips itself and says why.
//
// Usage: node scripts/test-library.mjs [skill ...]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const LIBRARY = "library";

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (r.error) throw r.error;
  return r.status === 0;
}

function has(cmd) {
  return spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
}

// Use uv when the machine has it: it is fast, and it does not need the
// python3-venv package of Debian and Ubuntu.
function python(dir) {
  const venv = join(dir, ".venv");
  const py = join(venv, "bin", "python");
  const req = join(dir, "requirements.txt");
  if (has("uv")) {
    if (!existsSync(py) && !run("uv", ["venv", "--quiet", venv], ".")) return false;
    if (!run("uv", ["pip", "install", "--quiet", "--python", py, "-r", req], ".")) return false;
  } else {
    if (!existsSync(py) && !run("python3", ["-m", "venv", venv], ".")) return false;
    if (!run(py, ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-r", req], ".")) return false;
  }
  // A tests/ folder with __init__.py is a package, and its tests import it from the skill folder.
  const top = existsSync(join(dir, "tests", "__init__.py")) ? ["-t", "."] : [];
  return run(join(".venv", "bin", "python"), ["-m", "unittest", "discover", "-s", "tests", ...top], dir);
}

function node(dir) {
  if (!run("npm", ["install", "--silent", "--no-audit", "--no-fund"], dir)) return false;
  return run(process.execPath, ["--test", "tests/**/*.test.mjs"], dir);
}

function skills(names) {
  if (names.length) return names;
  return readdirSync(LIBRARY).filter((n) => !n.startsWith(".") && statSync(join(LIBRARY, n)).isDirectory()).sort();
}

const failed = [];
for (const name of skills(process.argv.slice(2))) {
  const dir = join(LIBRARY, name);
  if (!existsSync(join(dir, "tests"))) { failed.push(`${name}: the skill has no tests/ folder`); continue; }
  const isPy = existsSync(join(dir, "requirements.txt")), isNode = existsSync(join(dir, "package.json"));
  if (!isPy && !isNode) { failed.push(`${name}: the skill has no requirements.txt and no package.json`); continue; }
  console.log(`\n== ${name}`);
  if (isPy && !python(dir)) failed.push(`${name}: the Python tests failed`);
  if (isNode && !node(dir)) failed.push(`${name}: the Node tests failed`);
}
if (failed.length) {
  console.error(`\n${failed.join("\n")}`);
  process.exit(1);
}
