// Check two rules of structure in src/:
//
// - A function has 80 lines or less. The length of a function is its full
//   span in lines, with the functions inside it, so a closure does not hide
//   length from its parent.
// - The code does not use the type any. Use a real type, or unknown and a
//   narrow.
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const LIMIT = 80;

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

function functionName(node, sf) {
  if (node.name) return node.name.getText(sf);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.name.getText(sf);
  return "<anonymous>";
}

function check(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const errors = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      errors.push(`${file}:${lineOf(node.getStart(sf))} uses the type any. Use a real type, or unknown and a narrow.`);
    }
    if (ts.isFunctionLike(node) && node.body) {
      const start = lineOf(node.getStart(sf));
      const length = lineOf(node.end) - start + 1;
      if (length > LIMIT) {
        errors.push(`${file}:${start} ${functionName(node, sf)} has ${length} lines. The limit is ${LIMIT}. Split the function.`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return errors;
}

const errors = sourceFiles("src").sort().flatMap(check);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
