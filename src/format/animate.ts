/**
 * Values over time: keyframes, easing, colours and wiggle.
 */
import type { Animatable, Easing, Keyframe, Paint, Gradient, Rate } from "./types.js";

export function seconds(frame: number, rate: Rate): number {
  return (frame * rate[1]) / rate[0];
}

export function fps(rate: Rate): number {
  return rate[0] / rate[1];
}

/** Timecode HH:MM:SS:FF for a frame. */
export function timecode(frame: number, rate: Rate): string {
  const f = Math.round(fps(rate));
  const ff = frame % f;
  const total = Math.floor(frame / f);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(total / 3600))}:${p(Math.floor(total / 60) % 60)}:${p(total % 60)}:${p(ff)}`;
}

function bezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = sx(t) - x;
      if (Math.abs(e) < 1e-6) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    t = Math.min(1, Math.max(0, t));
    return sy(t);
  };
}

const c1 = 1.70158, c2 = c1 * 1.525, c3 = c1 + 1;

function bounceOut(x: number): number {
  const n1 = 7.5625, d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) return n1 * (x -= 1.5 / d1) * x + 0.75;
  if (x < 2.5 / d1) return n1 * (x -= 2.25 / d1) * x + 0.9375;
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
}

const EASINGS: Record<string, (x: number) => number> = {
  linear: (x) => x,
  hold: () => 0,
  easeIn: bezier(0.42, 0, 1, 1),
  easeOut: bezier(0, 0, 0.58, 1),
  easeInOut: bezier(0.42, 0, 0.58, 1),
  easeInCubic: (x) => x * x * x,
  easeOutCubic: (x) => 1 - Math.pow(1 - x, 3),
  easeInOutCubic: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
  easeInExpo: (x) => (x === 0 ? 0 : Math.pow(2, 10 * x - 10)),
  easeOutExpo: (x) => (x === 1 ? 1 : 1 - Math.pow(2, -10 * x)),
  easeInOutExpo: (x) => (x === 0 ? 0 : x === 1 ? 1 : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2),
  backIn: (x) => c3 * x * x * x - c1 * x * x,
  backOut: (x) => 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2),
  backInOut: (x) => (x < 0.5 ? (Math.pow(2 * x, 2) * ((c2 + 1) * 2 * x - c2)) / 2 : (Math.pow(2 * x - 2, 2) * ((c2 + 1) * (x * 2 - 2) + c2) + 2) / 2),
  elasticOut: (x) => (x === 0 ? 0 : x === 1 ? 1 : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
  bounceOut,
};

export const EASING_NAMES = Object.keys(EASINGS);

const bezierCache = new Map<string, (x: number) => number>();

export function easingFn(e: Easing | undefined): (x: number) => number {
  if (e === undefined) return EASINGS.easeInOut;
  if (Array.isArray(e)) {
    const k = e.join(",");
    let f = bezierCache.get(k);
    if (!f) { f = bezier(e[0], e[1], e[2], e[3]); bezierCache.set(k, f); }
    return f;
  }
  return EASINGS[e] ?? EASINGS.easeInOut;
}

export function isKeyed<T>(a: Animatable<T> | undefined): a is { keys: Keyframe<T>[] } {
  return !!a && typeof a === "object" && !Array.isArray(a) && Array.isArray((a as { keys?: unknown }).keys);
}

/** A colour as [r, g, b, a], each from 0 to 1. */
export type RGBA = [number, number, number, number];

export function parseColor(s: string): RGBA {
  let h = s.trim();
  if (h.startsWith("#")) h = h.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return [1, 0, 1, 1];
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1];
}

export function formatColor(c: RGBA): string {
  const b = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0");
  return "#" + b(c[0]) + b(c[1]) + b(c[2]) + (c[3] < 1 ? b(c[3]) : "");
}

export function isColor(s: unknown): s is string {
  return typeof s === "string" && /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mix(a: unknown, b: unknown, t: number): unknown {
  if (typeof a === "number" && typeof b === "number") return lerp(a, b, t);
  if (typeof a === "string" && typeof b === "string" && isColor(a) && isColor(b)) {
    const ca = parseColor(a), cb = parseColor(b);
    return formatColor([lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t), lerp(ca[2], cb[2], t), lerp(ca[3], cb[3], t)]);
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((x, i) => mix(x, b[i], t));
  if (a && b && typeof a === "object" && typeof b === "object" && (a as Gradient).stops && (b as Gradient).stops) {
    const ga = a as Gradient, gb = b as Gradient;
    if (ga.stops.length === gb.stops.length) {
      return {
        type: ga.type,
        from: mix(ga.from, gb.from, t),
        to: mix(ga.to, gb.to, t),
        stops: ga.stops.map((s, i) => [lerp(s[0], gb.stops[i][0], t), mix(s[1], gb.stops[i][1], t)]),
      };
    }
  }
  return t < 1 ? a : b;
}

/** The value of an animatable property at a frame. Frames between keys interpolate. */
export function valueAt<T>(a: Animatable<T> | undefined, frame: number, fallback: T): T {
  if (a === undefined || a === null) return fallback;
  if (!isKeyed(a)) return a as T;
  const keys = a.keys;
  if (keys.length === 0) return fallback;
  if (frame <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (frame >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const k0 = keys[i], k1 = keys[i + 1];
    if (frame >= k0.t && frame < k1.t) {
      if (k0.ease === "hold") return k0.v;
      const x = (frame - k0.t) / (k1.t - k0.t);
      return mix(k0.v, k1.v, easingFn(k0.ease)(x)) as T;
    }
  }
  return last.v;
}

export function paintAt(a: Animatable<Paint> | undefined | null, frame: number): Paint | null {
  if (a === undefined || a === null) return null;
  return valueAt<Paint>(a, frame, "#000000");
}

// Smooth noise for wiggle. A seeded hash gives a value for each integer step,
// and a cosine curve joins the steps, so the result is the same on each machine.
function hash(n: number): number {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967295;
}

export function noise1(t: number, seed: number): number {
  const i = Math.floor(t), f = t - i;
  const a = hash(i * 7919 + seed * 104729) * 2 - 1;
  const b = hash((i + 1) * 7919 + seed * 104729) * 2 - 1;
  const s = (1 - Math.cos(f * Math.PI)) / 2;
  return lerp(a, b, s);
}

/** A seeded random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashUnit(n: number): number {
  return hash(n);
}
