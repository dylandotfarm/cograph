// Fail when a function in src/ is longer than the limit. The length of a
// function is its full span in lines, with the functions inside it, so a
// closure does not hide length from its parent.
//
// The functions in scripts/function-length-baseline.json were longer than
// the limit when this check started. Each one has a ceiling. A function in
// the baseline must not grow past its ceiling. When it gets shorter, lower
// the ceiling to its new length. When it is at the limit or less, remove it.
// Do not add a new function to the baseline: split the function.
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const baselineFile = "scripts/function-length-baseline.json";
const { limit, ceilings } = JSON.parse(readFileSync(baselineFile, "utf8"));

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

// The key of a function is its file and the names of the functions that
// contain it, for example "src/web/board.ts#mountBoard.draw".
function functionName(node, sf) {
  if (node.name) return node.name.getText(sf);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.name.getText(sf);
  return `<anonymous:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}>`;
}

function measure(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node, path) => {
    let inner = path;
    if (ts.isFunctionLike(node) && node.body) {
      inner = [...path, functionName(node, sf)];
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      const end = sf.getLineAndCharacterOfPosition(node.end).line;
      found.push({ key: `${file}#${inner.join(".")}`, line: start + 1, length: end - start + 1 });
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(sf, []);
  return found;
}

const errors = [];
const seen = new Set();
for (const fn of sourceFiles("src").sort().flatMap(measure)) {
  const ceiling = ceilings[fn.key];
  if (ceiling === undefined) {
    if (fn.length > limit) {
      errors.push(`${fn.key} (line ${fn.line}) has ${fn.length} lines. The limit is ${limit}. Split the function.`);
    }
    continue;
  }
  seen.add(fn.key);
  if (fn.length > ceiling) {
    errors.push(`${fn.key} (line ${fn.line}) has ${fn.length} lines. Its ceiling is ${ceiling}. Make it shorter, not longer.`);
  } else if (fn.length <= limit) {
    errors.push(`${fn.key} has ${fn.length} lines, which is in the limit. Remove it from ${baselineFile}.`);
  } else if (fn.length < ceiling) {
    errors.push(`${fn.key} has ${fn.length} lines. Lower its ceiling in ${baselineFile} from ${ceiling} to ${fn.length}.`);
  }
}
for (const key of Object.keys(ceilings)) {
  if (!seen.has(key)) errors.push(`${key} is not in the code. Remove it from ${baselineFile}.`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
