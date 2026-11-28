/**
 * Checks of a project against the format rules. Each problem names the file
 * and says what is wrong, so an agent can fix it.
 */
import type { Project, Layer, Paint, Shot, SequenceFile, Board, VideoLayer } from "./types.js";
import { isKeyed, isColor, EASING_NAMES } from "./animate.js";
import { fileKind } from "./filekind.js";

export interface Problem {
  file: string;
  message: string;
  level: "error" | "warning";
}

const ID = /^[A-Za-z0-9_-]+$/;
const LAYER_TYPES = ["solid", "null", "rect", "ellipse", "polygon", "path", "text", "image", "video", "particles", "repeater"];

function isGradient(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const g = v as Record<string, unknown>;
  const pt = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number");
  return (g.type === "linear" || g.type === "radial") && pt(g.from) && pt(g.to)
    && Array.isArray(g.stops) && g.stops.length > 0 && g.stops.every((s: unknown) => Array.isArray(s) && typeof s[0] === "number" && isColor(s[1]));
}

function checkAnim(file: string, name: string, a: unknown, kind: "number" | "vec2" | "color" | "paint" | "points" | "any", out: Problem[]) {
  if (a === undefined || a === null) return;
  const one = (v: unknown, where: string) => {
    const bad = (what: string) => out.push({ file, level: "error", message: `${name}${where}: ${what}` });
    if (kind === "number" && typeof v !== "number") bad(`must be a number, not ${JSON.stringify(v)}`);
    if (kind === "vec2" && !(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number"))) bad(`must be [x, y], not ${JSON.stringify(v)}`);
    if (kind === "color" && !isColor(v)) bad(`must be a hex colour such as "#ff8800", not ${JSON.stringify(v)}`);
    if (kind === "paint" && !isColor(v) && !isGradient(v)) bad(`must be a hex colour or a gradient with "type", "from", "to" and at least one stop`);
    if (kind === "points" && !(Array.isArray(v) && v.length >= 2 && v.every((p) => Array.isArray(p) && (p.length === 2 || p.length === 6) && p.every((x) => typeof x === "number" && Number.isFinite(x))))) {
      bad(`must be a list of at least two points; a point is [x, y] or [c1x, c1y, c2x, c2y, x, y]`);
    }
  };
  if (isKeyed(a)) {
    const keys = a.keys;
    if (keys.length === 0) out.push({ file, level: "error", message: `${name}: "keys" is empty` });
    let last = -Infinity;
    keys.forEach((k, i) => {
      if (typeof k.t !== "number") out.push({ file, level: "error", message: `${name}.keys[${i}]: "t" must be a frame number` });
      else if (k.t <= last) out.push({ file, level: "error", message: `${name}.keys[${i}]: frames must go up (t=${k.t} after t=${last})` });
      else last = k.t;
      if (k.ease !== undefined && !(Array.isArray(k.ease) && k.ease.length === 4) && !EASING_NAMES.includes(k.ease as string)) {
        out.push({ file, level: "error", message: `${name}.keys[${i}]: unknown ease "${k.ease}". Use one of: ${EASING_NAMES.join(", ")}, or [x1, y1, x2, y2]` });
      }
      one(k.v, `.keys[${i}].v`);
    });
  } else one(a, "");
}

function checkLayer(file: string, l: Layer, ids: Set<string>, duration: number, out: Problem[]) {
  const err = (message: string) => out.push({ file, level: "error", message });
  if (!LAYER_TYPES.includes(l.type)) { err(`unknown layer type "${l.type}". Use one of: ${LAYER_TYPES.join(", ")}`); return; }
  if (l.in !== undefined && l.out !== undefined && l.out <= l.in) err(`"out" (${l.out}) must be after "in" (${l.in})`);
  if (l.in !== undefined && l.in >= duration) out.push({ file, level: "warning", message: `"in" (${l.in}) is after the end of the shot (${duration})` });
  if (l.parent && !ids.has(l.parent)) err(`parent "${l.parent}" is not a layer of this shot`);
  if (l.parent === l.id) err(`a layer cannot be its own parent`);
  if (l.matte && !ids.has(l.matte.layer)) err(`matte layer "${l.matte.layer}" is not a layer of this shot`);
  const t = l.transform ?? {};
  checkAnim(file, "transform.position", t.position, "vec2", out);
  checkAnim(file, "transform.anchor", t.anchor, "vec2", out);
  checkAnim(file, "transform.scale", t.scale, "vec2", out);
  checkAnim(file, "transform.rotation", t.rotation, "number", out);
  checkAnim(file, "transform.opacity", t.opacity, "number", out);
  // The props come from a file, so each one can have any type.
  const p = (l.props ?? {}) as Record<string, unknown>;
  if (l.type !== "null" && !l.props) { err(`a ${l.type} layer needs "props"`); return; }
  switch (l.type) {
    case "solid": checkAnim(file, "props.color", p.color, "paint", out); if (p.color === undefined) err(`props.color is missing`); break;
    case "rect": case "ellipse":
      checkAnim(file, "props.size", p.size, "vec2", out);
      if (p.size === undefined) err(`props.size is missing`);
      break;
    case "polygon":
      if (typeof p.sides !== "number" || p.sides < 3) err(`props.sides must be a number of 3 or more`);
      checkAnim(file, "props.radius", p.radius, "number", out);
      break;
    case "path":
      if (p.points === undefined) err(`props.points is missing`);
      else checkAnim(file, "props.points", p.points, "points", out);
      break;
    case "text":
      if (typeof p.text !== "string") err(`props.text must be a string`);
      checkAnim(file, "props.size", p.size, "number", out);
      checkAnim(file, "props.reveal", p.reveal, "number", out);
      break;
    case "image":
      if (typeof p.asset !== "string") err(`props.asset must be a path in assets.json`);
      break;
    case "video":
      if (typeof p.asset !== "string") err(`props.asset must be a path in assets.json`);
      else if (fileKind(p.asset) !== "video") err(`props.asset "${p.asset}" is not a video. Use a video file (.mp4, .mov, .webm, .mkv or .m4v), or an image layer for a picture`);
      if (p.offset !== undefined && !(Number.isInteger(p.offset) && (p.offset as number) >= 0)) err(`props.offset must be a whole number of frames, 0 or more`);
      if (p.speed !== undefined && !(typeof p.speed === "number" && p.speed > 0)) err(`props.speed must be a number more than 0`);
      checkAnim(file, "props.size", p.size, "vec2", out);
      break;
    case "particles":
      if (typeof p.rate !== "number" || typeof p.life !== "number") err(`props.rate and props.life must be numbers`);
      break;
    case "repeater":
      if (!(ids as Set<unknown>).has(p.source)) err(`props.source "${p.source}" is not a layer of this shot`);
      break;
  }
  if (["rect", "ellipse", "polygon", "path"].includes(l.type)) {
    checkAnim(file, "props.fill", p.fill, "paint", out);
    checkAnim(file, "props.stroke", p.stroke, "color", out);
    checkAnim(file, "props.strokeWidth", p.strokeWidth, "number", out);
    checkAnim(file, "props.trim", p.trim, "vec2", out);
  }
}

function checkPaint(file: string, name: string, p: Paint | undefined, out: Problem[]) {
  if (p === undefined) return;
  checkAnim(file, name, p, "paint", out);
}

function checkProjectFile(p: Project["project"], out: Problem[]) {
  const pf = "cograph.json";
  if (p.format !== 1) out.push({ file: pf, level: "error", message: `"format" must be 1` });
  if (!(p.width > 0 && p.height > 0)) out.push({ file: pf, level: "error", message: `"width" and "height" must be more than 0` });
  if (!(Array.isArray(p.rate) && p.rate[0] > 0 && p.rate[1] > 0)) out.push({ file: pf, level: "error", message: `"rate" must be [numerator, denominator], for example [30, 1]` });
  if (p.width % 2 || p.height % 2) out.push({ file: pf, level: "error", message: `"width" and "height" must be even numbers for video` });
}

/** What validation knows of the media files. A caller that cannot read the files gives nothing. */
export interface MediaInfo {
  /** The number of frames of a video asset at the frame rate of the project, or null when it is not known. */
  videoFrames?: (asset: string) => number | null;
}

/** A warning when a video layer that does not loop shows past the last frame of its video. */
function checkVideoLength(file: string, l: VideoLayer, duration: number, media: MediaInfo, out: Problem[]) {
  const frames = media.videoFrames?.(l.props.asset) ?? null;
  if (frames === null || l.props.loop) return;
  const len = (l.out ?? duration) - (l.in ?? 0);
  // The last frame that shows is offset + floor((len - 1) * speed), as in videoFrameAt.
  const end = (l.props.offset ?? 0) + Math.floor((len - 1) * (l.props.speed ?? 1) + 1e-6) + 1;
  if (end > frames) {
    out.push({ file, level: "warning", message: `the video has ${frames} frames, but "offset" and the length of the layer need ${end}. The last frame holds. Make the layer shorter, set "loop", or use a lower "offset"` });
  }
}

function checkShot(pr: Project, id: string, shot: Shot, media: MediaInfo, out: Problem[]) {
  const sf = `shots/${id}/shot.json`;
  if (!ID.test(id)) out.push({ file: sf, level: "error", message: `the shot ID "${id}" may use only letters, digits, "-" and "_"` });
  if (shot.id !== id) out.push({ file: sf, level: "error", message: `"id" is "${shot.id}" but the directory is "${id}"` });
  if (!(Number.isInteger(shot.duration) && shot.duration > 0)) out.push({ file: sf, level: "error", message: `"duration" must be a whole number of frames, more than 0` });
  checkPaint(sf, "background", shot.background, out);
  const ids = new Set(shot.layers);
  if (ids.size !== shot.layers.length) out.push({ file: sf, level: "error", message: `"layers" names a layer more than once` });
  for (const lid of shot.layers) {
    const layer = shot.layerMap[lid];
    const lf = `shots/${id}/layers/${lid}.json`;
    if (!layer) { out.push({ file: sf, level: "error", message: `"layers" names "${lid}", but ${lf} does not exist` }); continue; }
    if (layer.id !== lid) out.push({ file: lf, level: "error", message: `"id" is "${layer.id}" but the file is "${lid}.json"` });
    checkLayer(lf, layer, ids, shot.duration, out);
    if ((layer.type === "image" || layer.type === "video") && layer.props?.asset && !pr.assets.assets[layer.props.asset]) {
      out.push({ file: lf, level: "error", message: `asset "${layer.props.asset}" is not in assets.json. Bring the file in with "cograph import"` });
    }
    if (layer.type === "video") checkVideoLength(lf, layer, shot.duration, media, out);
  }
  for (const lid of Object.keys(shot.layerMap)) {
    if (!ids.has(lid)) out.push({ file: `shots/${id}/layers/${lid}.json`, level: "warning", message: `the layer is not in "layers" of shot.json, so it is not drawn` });
  }
  for (const a of shot.audio ?? []) if (!pr.sound[a.cue]) out.push({ file: sf, level: "error", message: `audio: no sound cue "${a.cue}" in sound/` });
  if (shot.board && !pr.boards[shot.board.board]) out.push({ file: sf, level: "warning", message: `board "${shot.board.board}" does not exist` });
}

function checkSequence(pr: Project, id: string, seq: SequenceFile, out: Problem[]) {
  const f = `sequences/${id}.json`;
  if (seq.id !== id) out.push({ file: f, level: "error", message: `"id" is "${seq.id}" but the file is "${id}.json"` });
  if (!Array.isArray(seq.clips) || seq.clips.length === 0) out.push({ file: f, level: "error", message: `"clips" must list at least one shot` });
  let prevLen = 0;
  (seq.clips ?? []).forEach((c, i) => {
    const shot = pr.shots[c.shot];
    if (!shot) { out.push({ file: f, level: "error", message: `clip: no shot "${c.shot}"` }); prevLen = 0; return; }
    if ((c.out ?? shot.duration) > shot.duration) out.push({ file: f, level: "error", message: `clip ${c.shot}: "out" is after the end of the shot` });
    const len = (c.out ?? shot.duration) - (c.in ?? 0);
    if (len <= 0) out.push({ file: f, level: "error", message: `clip ${c.shot}: "out" must be after "in"` });
    const d = c.transition?.type === "crossfade" ? c.transition.duration ?? 12 : 0;
    if (i > 0 && d > 0 && (d >= len || d >= prevLen)) out.push({ file: f, level: "error", message: `clip ${c.shot}: the crossfade (${d} frames) must be shorter than this clip (${len}) and the clip before it (${prevLen})` });
    prevLen = len;
  });
  for (const a of seq.audio ?? []) if (!pr.sound[a.cue]) out.push({ file: f, level: "error", message: `audio: no sound cue "${a.cue}"` });
}

function checkBoard(pr: Project, id: string, b: Board, out: Problem[]) {
  const f = `boards/${id}/board.json`;
  for (const fid of b.frames) if (!b.frameMap[fid]) out.push({ file: f, level: "error", message: `"frames" names "${fid}", but boards/${id}/frames/${fid}.json does not exist` });
  for (const iid of b.items ?? []) if (!b.itemMap[iid]) out.push({ file: f, level: "error", message: `"items" names "${iid}", but boards/${id}/items/${iid}.json does not exist` });
  for (const fr of Object.values(b.frameMap)) {
    const ff = `boards/${id}/frames/${fr.id}.json`;
    if (typeof fr.x !== "number" || typeof fr.y !== "number") out.push({ file: ff, level: "error", message: `"x" and "y" must be numbers` });
    const layers = fr.scene?.layers ?? [];
    const ids = new Set(layers.map((l) => l.id));
    for (const l of layers) checkLayer(ff, l, ids, 1e9, out);
    if (fr.image && !pr.assets.assets[fr.image]) out.push({ file: ff, level: "error", message: `image "${fr.image}" is not in assets.json` });
  }
}

/**
 * Check a whole project. `parseErrors` are problems that the loader found.
 * `media` tells the length of each video, for the warnings about it.
 */
export function validateProject(pr: Project, parseErrors: Problem[] = [], media: MediaInfo = {}): Problem[] {
  const out: Problem[] = [...parseErrors];
  checkProjectFile(pr.project, out);
  for (const [id, shot] of Object.entries(pr.shots)) checkShot(pr, id, shot, media, out);
  for (const [id, cue] of Object.entries(pr.sound)) {
    const f = `sound/${id}.json`;
    if (cue.id !== id) out.push({ file: f, level: "error", message: `"id" is "${cue.id}" but the file is "${id}.json"` });
    if (!["synth", "preset", "asset"].includes(cue.type)) out.push({ file: f, level: "error", message: `"type" must be "synth", "preset" or "asset"` });
    if (cue.type === "asset" && !pr.assets.assets[cue.asset]) out.push({ file: f, level: "error", message: `asset "${cue.asset}" is not in assets.json` });
  }
  for (const [id, seq] of Object.entries(pr.sequences)) checkSequence(pr, id, seq, out);
  if (pr.edit) for (const s of pr.edit.sequences ?? []) if (!pr.sequences[s]) out.push({ file: "edit.json", level: "error", message: `no sequence "${s}"` });
  for (const [id, b] of Object.entries(pr.boards)) checkBoard(pr, id, b, out);
  for (const [path, a] of Object.entries(pr.assets.assets)) {
    if (!/^sha256:[0-9a-f]{64}$/.test(a.hash)) out.push({ file: "assets.json", level: "error", message: `${path}: "hash" must be "sha256:" and 64 hex digits` });
    if (a.kind !== "working" && a.kind !== "reference") out.push({ file: "assets.json", level: "error", message: `${path}: "kind" must be "working" or "reference"` });
  }
  return out;
}
