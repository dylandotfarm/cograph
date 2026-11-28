/**
 * Canonical JSON for the project format.
 *
 * Two agents that write the same data must write the same bytes, so a diff
 * shows only real changes. The rules:
 *
 * - Known keys come first, in the order of KEY_ORDER. Other keys follow in
 *   alphabetical order.
 * - A number has at most four decimal places. -0 is written as 0.
 * - An array of numbers or short strings is written on one line.
 * - Each keyframe is written on one line.
 * - Two spaces of indent, and a newline at the end of the file.
 */

const KEY_ORDER = [
  "format", "id", "type", "name", "title", "width", "height", "rate", "loudness",
  "duration", "background", "in", "out", "parent", "hidden", "blend",
  "shot", "board", "frame", "x", "y", "w", "h",
  "transform", "position", "anchor", "scale", "rotation", "opacity", "wiggle",
  "props", "text", "asset", "offset", "speed", "font", "size", "weight", "italic", "radius", "innerRadius", "sides",
  "points", "closed", "color", "colors", "fill", "stroke", "strokeWidth", "trim",
  "align", "tracking", "lineHeight", "reveal", "revealStyle",
  "effects", "matte", "layers", "frames", "items", "clips", "sequences", "audio",
  "cue", "at", "gain", "keys", "t", "v", "d", "f", "ease",
  "description", "motion", "sound", "scene", "image",
  "assets", "hash", "kind",
];

const RANK = new Map(KEY_ORDER.map((k, i) => [k, i]));

function compareKeys(a: string, b: string): number {
  const ra = RANK.get(a), rb = RANK.get(b);
  if (ra !== undefined && rb !== undefined) return ra - rb;
  if (ra !== undefined) return -1;
  if (rb !== undefined) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalNumber(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`not a finite number: ${n}`);
  let r = Math.round(n * 10000) / 10000;
  if (Object.is(r, -0)) r = 0;
  return String(r);
}

function isScalar(v: unknown): boolean {
  return v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 24);
}

/** True for a value that goes on one line: a short array of scalars, or a keyframe. */
function isInline(v: unknown, key: string | null): boolean {
  if (Array.isArray(v)) return v.length <= 16 && v.every((x) => isScalar(x) || (Array.isArray(x) && x.length <= 6 && x.every(isScalar)));
  if (key === "keys") return false;
  return false;
}

function inline(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "number") return canonicalNumber(v);
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(inline).join(", ") + "]";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort(compareKeys);
    return "{ " + keys.map((k) => JSON.stringify(k) + ": " + inline(o[k])).join(", ") + " }";
  }
  throw new Error(`cannot write ${typeof v}`);
}

function write(v: unknown, indent: string, key: string | null): string {
  if (v === null || typeof v !== "object") return inline(v);
  const next = indent + "  ";
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    if (isInline(v, key)) return inline(v);
    // A keyframe list: each key on its own line.
    if (key === "keys") return "[\n" + v.map((k) => next + inline(k)).join(",\n") + "\n" + indent + "]";
    return "[\n" + v.map((x) => next + write(x, next, null)).join(",\n") + "\n" + indent + "]";
  }
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort(compareKeys);
  if (keys.length === 0) return "{}";
  return "{\n" + keys.map((k) => next + JSON.stringify(k) + ": " + write(o[k], next, k)).join(",\n") + "\n" + indent + "}";
}

/** Write a value as canonical JSON text, with a newline at the end. */
export function canonicalJson(v: unknown): string {
  return write(v, "", null) + "\n";
}
