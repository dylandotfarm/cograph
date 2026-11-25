/**
 * Read a project directory into memory, and write files in canonical form.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type {
  Project, Shot, ShotFile, Board, BoardFile, BoardFrame, BoardItem, Layer, ProjectFile, SoundCue, SequenceFile, EditFile, AssetManifest,
} from "../format/types.js";
import { canonicalJson } from "../format/canonical.js";
import type { Problem } from "../format/validate.js";
import { errorMessage } from "./errors.js";

/**
 * Read a JSON file as a T. The loader does not check the shape of the data:
 * validateProject does that after the load.
 */
function readJson<T>(root: string, rel: string, problems: Problem[]): T | undefined {
  const p = join(root, rel);
  try {
    return JSON.parse(readFileSync(p, "utf8")) as T;
  } catch (e) {
    problems.push({ file: rel, level: "error", message: e instanceof SyntaxError ? `not valid JSON: ${e.message}` : errorMessage(e) });
    return undefined;
  }
}

function jsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
}

function subdirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory()).sort();
}

function readText(p: string): string | null {
  return existsSync(p) ? readFileSync(p, "utf8") : null;
}

export function isProjectDir(root: string): boolean {
  return existsSync(join(root, "cograph.json"));
}

/** Read a project. The loader never throws for a bad file: it reports a problem. */
export function loadProject(root: string): { project: Project; problems: Problem[] } {
  const problems: Problem[] = [];
  const pf: ProjectFile = readJson<ProjectFile>(root, "cograph.json", problems) ?? { format: 1, name: "untitled", width: 1920, height: 1080, rate: [30, 1] };
  const project: Project = {
    project: pf, shots: {}, sound: {}, sequences: {}, edit: null, boards: {}, assets: { assets: {} },
    brief: readText(join(root, "brief.md")), script: readText(join(root, "script.md")),
  };
  for (const id of subdirs(join(root, "shots"))) {
    const rel = `shots/${id}/shot.json`;
    if (!existsSync(join(root, rel))) { problems.push({ file: `shots/${id}`, level: "error", message: `the directory has no shot.json` }); continue; }
    const s = readJson<ShotFile>(root, rel, problems);
    if (!s) continue;
    const layerMap: Record<string, Layer> = {};
    for (const f of jsonFiles(join(root, "shots", id, "layers"))) {
      const l = readJson<Layer>(root, `shots/${id}/layers/${f}`, problems);
      if (l) layerMap[f.slice(0, -5)] = l;
    }
    const shot: Shot = { ...s, layers: Array.isArray(s.layers) ? s.layers : [], layerMap };
    project.shots[id] = shot;
  }
  for (const f of jsonFiles(join(root, "sound"))) {
    const c = readJson<SoundCue>(root, `sound/${f}`, problems);
    if (c) project.sound[f.slice(0, -5)] = c;
  }
  for (const f of jsonFiles(join(root, "sequences"))) {
    const c = readJson<SequenceFile>(root, `sequences/${f}`, problems);
    if (c) project.sequences[f.slice(0, -5)] = c;
  }
  if (existsSync(join(root, "edit.json"))) project.edit = readJson<EditFile>(root, "edit.json", problems) ?? null;
  for (const id of subdirs(join(root, "boards"))) {
    const b = readJson<BoardFile>(root, `boards/${id}/board.json`, problems);
    if (!b) continue;
    const board: Board = { ...b, frames: b.frames ?? [], items: b.items ?? [], frameMap: {}, itemMap: {} };
    for (const f of jsonFiles(join(root, "boards", id, "frames"))) {
      const fr = readJson<BoardFrame>(root, `boards/${id}/frames/${f}`, problems);
      if (fr) board.frameMap[f.slice(0, -5)] = fr;
    }
    for (const f of jsonFiles(join(root, "boards", id, "items"))) {
      const it = readJson<BoardItem>(root, `boards/${id}/items/${f}`, problems);
      if (it) board.itemMap[f.slice(0, -5)] = it;
    }
    project.boards[id] = board;
  }
  if (existsSync(join(root, "assets.json"))) project.assets = readJson<AssetManifest>(root, "assets.json", problems) ?? { assets: {} };
  if (!project.assets.assets) project.assets = { assets: {} };
  return { project, problems };
}

/** All JSON files of the project format under root, relative to root. */
export function formatFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      if (f === "node_modules" || f.startsWith(".")) continue;
      const p = join(dir, f);
      if (statSync(p).isDirectory()) {
        if (f === "assets" || f === "renders") continue;
        walk(p);
      } else if (f.endsWith(".json")) out.push(relative(root, p));
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

/** Write each JSON file in canonical form. Returns the files that changed. */
export function formatProject(root: string, check = false): { changed: string[]; errors: Problem[] } {
  const changed: string[] = [];
  const errors: Problem[] = [];
  for (const rel of formatFiles(root)) {
    const p = join(root, rel);
    const text = readFileSync(p, "utf8");
    let v: unknown;
    try { v = JSON.parse(text); } catch (e) { errors.push({ file: rel, level: "error", message: `not valid JSON: ${errorMessage(e)}` }); continue; }
    const out = canonicalJson(v);
    if (out !== text) {
      changed.push(rel);
      if (!check) writeFileSync(p, out);
    }
  }
  return { changed, errors };
}
