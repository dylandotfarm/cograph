/**
 * Exporters from the cograph format to open formats:
 *
 * - Lottie (bodymovin JSON) for a shot. Particles, repeaters and videos have
 *   no Lottie form here; the exporter leaves them out and says so.
 * - OpenTimelineIO (OTIO) JSON for a sequence or the edit, with a video track
 *   and sound tracks. The OTIO adapters convert it to FCPXML, AAF or EDL.
 *   The media of each video layer is on a video track under the renders.
 * - CMX 3600 EDL for a sequence or the edit, for an editor that reads only EDL.
 *   The media of each video layer is a "SOURCE FILE" comment of its event.
 * - Review notes as OTIO markers, with the drawing in the marker metadata.
 */
import type { Project, Layer, Animatable, Easing, Paint, Vec2, RenderTarget, AudioPlacement, SoundCue } from "./types.js";
import { isKeyed, parseColor, fps, timecode } from "./animate.js";
import { buildTarget } from "./timeline.js";
import type { Shape } from "./annotate.js";
import type { Timeline } from "./render.js";

export interface ExportResult<T = unknown> {
  data: T;
  warnings: string[];
}

// ---------------------------------------------------------------- Lottie

/** One keyframe of a Lottie property. */
export interface LottieKey {
  t: number;
  s: number[];
  /** 1 holds the value until the next key. */
  h?: 1;
  o?: { x: number[]; y: number[] };
  i?: { x: number[]; y: number[] };
}

/** A Lottie property: a constant (a: 0), or keyframes (a: 1). */
export type LottieProp = { a: 0; k: number | number[] } | { a: 1; k: LottieKey[] };

export type LottieShape =
  | { ty: "rc"; nm: string; p: LottieProp; s: LottieProp; r: LottieProp }
  | { ty: "el"; nm: string; p: LottieProp; s: LottieProp }
  | { ty: "sr"; nm: string; sy: 1 | 2; pt: LottieProp; p: LottieProp; r: LottieProp; or: LottieProp; os: LottieProp; ir?: LottieProp; is?: LottieProp }
  | { ty: "sh"; nm: string; ks: { a: 0; k: LottiePath & { c: boolean } } }
  | { ty: "fl"; nm: string; c: LottieProp; o: LottieProp }
  | { ty: "st"; nm: string; c: LottieProp; o: LottieProp; w: LottieProp; lc: 1 | 2 | 3; lj: 1 | 2 | 3 }
  | { ty: "tm"; nm: string; s: LottieProp; e: LottieProp; o: LottieProp; m: 1 }
  | { ty: "tr"; p: LottieProp; a: LottieProp; s: LottieProp; r: LottieProp; o: LottieProp }
  | { ty: "gr"; nm: string; it: LottieShape[] };

/** The vertices of a path, and the tangents into (i) and out of (o) each vertex. */
export interface LottiePath { i: number[][]; o: number[][]; v: number[][] }

export interface LottieTransform { o: LottieProp; r: LottieProp; p: LottieProp; a: LottieProp; s: LottieProp }

interface LottieLayerBase {
  ddd: 0;
  ind?: number;
  nm: string;
  ip: number;
  op: number;
  st: 0;
  sr: 1;
  bm: 0;
  parent?: number;
  hd?: true;
  ks: LottieTransform;
}

export interface LottieTextDoc { s: number; f: string; t: string; j: 0 | 1 | 2; tr: number; lh: number; ls: number; fc: number[] }

export type LottieLayer =
  | { ddd: 0; ind: number; ty: 1; nm: string; sc: string; sw: number; sh: number; ip: number; op: number; st: 0; ks: LottieTransform }
  | (LottieLayerBase & { ty: 3 })
  | (LottieLayerBase & { ty: 5; t: { d: { k: { t: number; s: LottieTextDoc }[] }; p: Record<string, never>; m: { g: 1; a: LottieProp }; a: [] } })
  | (LottieLayerBase & { ty: 2; refId: string })
  | (LottieLayerBase & { ty: 4; shapes: LottieShape[] });

export interface LottieAsset { id: string; w: 0; h: 0; u: ""; p: string; e: 0 }

/** The part of the Lottie (bodymovin) format that the exporter writes. */
export interface LottieAnimation {
  v: string;
  fr: number;
  ip: number;
  op: number;
  w: number;
  h: number;
  nm: string;
  ddd: 0;
  assets: LottieAsset[];
  layers: LottieLayer[];
  fonts: { list: [] };
  meta: { g: string };
}

const BEZ: Record<string, [number, number, number, number]> = {
  linear: [0, 0, 1, 1], easeIn: [0.42, 0, 1, 1], easeOut: [0, 0, 0.58, 1], easeInOut: [0.42, 0, 0.58, 1],
  easeInCubic: [0.32, 0, 0.67, 0], easeOutCubic: [0.33, 1, 0.68, 1], easeInOutCubic: [0.65, 0, 0.35, 1],
  easeInExpo: [0.7, 0, 0.84, 0], easeOutExpo: [0.16, 1, 0.3, 1], easeInOutExpo: [0.87, 0, 0.13, 1],
  backIn: [0.36, 0, 0.66, -0.56], backOut: [0.34, 1.56, 0.64, 1], backInOut: [0.68, -0.6, 0.32, 1.6],
  elasticOut: [0.34, 1.56, 0.64, 1], bounceOut: [0.34, 1.56, 0.64, 1],
};

function bez(e: Easing | undefined): [number, number, number, number] {
  if (Array.isArray(e)) return e;
  return BEZ[e ?? "easeInOut"] ?? BEZ.easeInOut;
}

/** The bezier handles out of a key (o) and into the next key (i). A name with no bezier ("hold") gets "easeInOut". */
function handles(e: Easing | undefined): { o: { x: number[]; y: number[] }; i: { x: number[]; y: number[] } } {
  const b = bez(e);
  return { o: { x: [b[0]], y: [b[1]] }, i: { x: [b[2]], y: [b[3]] } };
}

/** A Lottie property from an animatable value. `conv` gives the numbers of one value. */
export function prop<T>(a: Animatable<T> | undefined, fallback: T, conv: (x: T) => number[]): LottieProp {
  if (a === undefined || a === null) return { a: 0, k: conv(fallback) };
  if (!isKeyed(a)) return { a: 0, k: conv(a) };
  const keys = a.keys;
  return {
    a: 1,
    k: keys.map((k, i) => {
      const out: LottieKey = { t: k.t, s: conv(k.v) };
      if (i < keys.length - 1) {
        if (k.ease === "hold") out.h = 1;
        else Object.assign(out, handles(k.ease));
      }
      return out;
    }),
  };
}

/**
 * One end of a trim ([start, end] in percent) as a Lottie property. Unlike
 * prop, a "hold" key does not hold here: it gets the bezier of "easeInOut".
 */
export function trimProp(t: Animatable<Vec2>, end: 0 | 1): LottieProp {
  if (!isKeyed(t)) return { a: 0, k: t[end] };
  return { a: 1, k: t.keys.map((k, i, a) => ({ t: k.t, s: [k.v[end]], ...(i < a.length - 1 ? handles(k.ease) : {}) })) };
}

const n1 = (x: number) => [x];
const v2 = (x: Vec2) => [x[0], x[1]];
const v3 = (x: Vec2) => [x[0], x[1], 0];
const col = (x: string) => parseColor(x);

function paintColor(p: Paint): string {
  return typeof p === "string" ? p : p.stops[0]?.[1] ?? "#ffffff";
}

/** The value of the first key, or the constant. */
function firstValue<T>(a: Animatable<T>): T {
  return isKeyed(a) ? a.keys[0].v : a;
}

type LayerOf<T extends Layer["type"]> = Extract<Layer, { type: T }>;
type ShapeLayer = LayerOf<"rect" | "ellipse" | "polygon" | "path">;

/** The vertices and the tangents of a path. A point with 6 numbers is a cubic curve from the point before it. */
export function lottiePath(pts: number[][]): LottiePath {
  const v: number[][] = [], i: number[][] = [], o: number[][] = [];
  pts.forEach((pt, idx) => {
    const x = pt[pt.length - 2], y = pt[pt.length - 1];
    v.push([x, y]);
    i.push(pt.length >= 6 ? [pt[2] - x, pt[3] - y] : [0, 0]);
    o.push([0, 0]);
    if (pt.length >= 6 && idx > 0) o[idx - 1] = [pt[0] - v[idx - 1][0], pt[1] - v[idx - 1][1]];
  });
  return { i, o, v };
}

function lottieGeometry(l: ShapeLayer, warnings: string[]): LottieShape {
  switch (l.type) {
    case "rect": return { ty: "rc", nm: "rect", p: { a: 0, k: [0, 0] }, s: prop(l.props.size, [100, 100], v2), r: prop(l.props.radius, 0, n1) };
    case "ellipse": return { ty: "el", nm: "ellipse", p: { a: 0, k: [0, 0] }, s: prop(l.props.size, [100, 100], v2) };
    case "polygon": {
      const p = l.props;
      return {
        ty: "sr", nm: "polygon", sy: p.innerRadius !== undefined ? 1 : 2, pt: { a: 0, k: p.sides }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: 0 },
        or: prop(p.radius, 100, n1), os: { a: 0, k: 0 }, ...(p.innerRadius !== undefined ? { ir: prop(p.innerRadius, 50, n1), is: { a: 0, k: 0 } } : {}),
      };
    }
    case "path": {
      const p = l.props;
      if (isKeyed(p.points)) warnings.push(`layer ${l.id}: an animated path exports as its first key`);
      const pts = isKeyed(p.points) ? (p.points.keys[0]?.v ?? []) : p.points;
      return { ty: "sh", nm: "path", ks: { a: 0, k: { ...lottiePath(pts), c: !!p.closed } } };
    }
  }
}

/** The fill, the stroke and the trim of a shape layer. */
function lottieStyle(l: ShapeLayer, warnings: string[]): LottieShape[] {
  const p = l.props;
  const items: LottieShape[] = [];
  if (p.fill !== undefined && p.fill !== null) {
    if (isKeyed(p.fill)) items.push({ ty: "fl", nm: "fill", c: prop(p.fill, "#ffffff", (x: Paint) => col(paintColor(x))), o: { a: 0, k: 100 } });
    else {
      if (typeof p.fill !== "string") warnings.push(`layer ${l.id}: a gradient fill exports as its first colour`);
      items.push({ ty: "fl", nm: "fill", c: { a: 0, k: col(paintColor(p.fill)) }, o: { a: 0, k: 100 } });
    }
  }
  if (p.stroke) {
    items.push({ ty: "st", nm: "stroke", c: prop(p.stroke, "#ffffff", col), o: { a: 0, k: 100 }, w: prop(p.strokeWidth, 4, n1), lc: p.lineCap === "butt" ? 1 : p.lineCap === "square" ? 3 : 2, lj: p.lineJoin === "miter" ? 1 : p.lineJoin === "bevel" ? 3 : 2 });
  }
  if (p.trim) items.push({ ty: "tm", nm: "trim", s: trimProp(p.trim, 0), e: trimProp(p.trim, 1), o: { a: 0, k: 0 }, m: 1 });
  return items;
}

function lottieShapes(l: ShapeLayer | LayerOf<"solid">, warnings: string[]): LottieShape[] {
  if (l.type === "solid") {
    return [
      { ty: "rc", nm: "solid", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100000, 100000] }, r: { a: 0, k: 0 } },
      { ty: "fl", nm: "fill", c: { a: 0, k: col(paintColor(firstValue(l.props.color))) }, o: { a: 0, k: 100 } },
    ];
  }
  return [lottieGeometry(l, warnings), ...lottieStyle(l, warnings)];
}

function lottieText(l: LayerOf<"text">, base: LottieLayerBase, warnings: string[]): LottieLayer {
  const p = l.props;
  const size = isKeyed(p.size) ? p.size.keys[0].v : p.size ?? 72;
  const fill = p.fill === undefined ? "#ffffff" : paintColor(firstValue(p.fill));
  if (p.reveal !== undefined) warnings.push(`layer ${l.id}: the text reveal was left out`);
  return {
    ...base, ty: 5,
    t: { d: { k: [{ t: 0, s: { s: size, f: p.font ?? "DejaVu Sans", t: p.text, j: p.align === "left" ? 0 : p.align === "right" ? 1 : 2, tr: 0, lh: size * (p.lineHeight ?? 1.2), ls: 0, fc: col(fill).slice(0, 3) } }] }, p: {}, m: { g: 1, a: { a: 0, k: [0, 0] } }, a: [] },
  };
}

/** The transform at the end of each shape group. */
const GROUP_TRANSFORM: LottieShape = { ty: "tr", p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } };

/** The Lottie layer of one layer, or null when the layer has no Lottie form. */
function lottieLayer(l: Layer, base: LottieLayerBase, assets: LottieAsset[], warnings: string[]): LottieLayer | null {
  switch (l.type) {
    case "null": return { ...base, ty: 3 };
    case "text": return lottieText(l, base, warnings);
    case "image": {
      const aid = `image_${assets.length}`;
      assets.push({ id: aid, w: 0, h: 0, u: "", p: l.props.asset, e: 0 });
      return { ...base, ty: 2, refId: aid };
    }
    case "video":
      warnings.push(`layer ${l.id}: Lottie cannot hold a video, so the video layer was left out`);
      return null;
    case "particles":
    case "repeater":
      warnings.push(`layer ${l.id}: a ${l.type} layer has no Lottie form here and was left out`);
      return null;
    default:
      return { ...base, ty: 4, shapes: [{ ty: "gr", nm: "group", it: [...lottieShapes(l, warnings), GROUP_TRANSFORM] }] };
  }
}

export function exportLottie(project: Project, shotId: string): ExportResult<LottieAnimation> {
  const shot = project.shots[shotId];
  if (!shot) throw new Error(`no shot "${shotId}"`);
  const warnings: string[] = [];
  const pf = project.project;
  const ids = [...shot.layers].reverse(); // Lottie lists the front layer first.
  const index = new Map(shot.layers.map((id, i) => [id, i + 1]));
  const assets: LottieAsset[] = [];
  const layers: LottieLayer[] = [];
  if (shot.background) {
    layers.push({ ddd: 0, ind: 0, ty: 1, nm: "background", sc: paintColor(shot.background), sw: pf.width, sh: pf.height, ip: 0, op: shot.duration, st: 0, ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [pf.width / 2, pf.height / 2, 0] }, a: { a: 0, k: [pf.width / 2, pf.height / 2, 0] }, s: { a: 0, k: [100, 100, 100] } } });
  }
  for (const id of ids) {
    const l = shot.layerMap[id];
    if (!l) continue;
    const t = l.transform ?? {};
    if (t.wiggle?.length) warnings.push(`layer ${id}: wiggle has no Lottie form here and was left out`);
    if (l.effects?.length) warnings.push(`layer ${id}: effects (${l.effects.map((e) => e.type).join(", ")}) were left out`);
    const base: LottieLayerBase = {
      ddd: 0, ind: index.get(id), nm: l.name ?? id, ip: l.in ?? 0, op: l.out ?? shot.duration, st: 0, sr: 1, bm: 0,
      ...(l.parent ? { parent: index.get(l.parent) } : {}),
      ...(l.hidden ? { hd: true } : {}),
      ks: {
        o: prop(t.opacity, 100, n1), r: prop(t.rotation, 0, n1), p: prop(t.position, [0, 0] as Vec2, v3),
        a: prop(t.anchor, [0, 0] as Vec2, v3), s: prop(t.scale, [100, 100] as Vec2, (x) => [x[0], x[1], 100]),
      },
    };
    if (l.matte) warnings.push(`layer ${id}: the matte was left out`);
    const layer = lottieLayer(l, base, assets, warnings);
    if (layer) layers.push(layer);
  }
  return {
    data: {
      v: "5.7.4", fr: fps(pf.rate), ip: 0, op: shot.duration, w: pf.width, h: pf.height, nm: shot.name ?? shot.id, ddd: 0,
      assets, layers, fonts: { list: [] }, meta: { g: "cograph" },
    },
    warnings,
  };
}

// ---------------------------------------------------------------- OTIO

export interface OtioTime { OTIO_SCHEMA: "RationalTime.1"; rate: number; value: number }
export interface OtioRange { OTIO_SCHEMA: "TimeRange.1"; start_time: OtioTime; duration: OtioTime }

export interface OtioClip {
  OTIO_SCHEMA: "Clip.2";
  name: string;
  source_range: OtioRange;
  markers?: OtioMarker[];
  media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1"; target_url: string; available_range: OtioRange } };
  active_media_reference_key: "DEFAULT_MEDIA";
  /** A LinearTimeWarp plays the source range at `time_scalar` times its speed. */
  effects?: { OTIO_SCHEMA: "LinearTimeWarp.1"; name: string; time_scalar: number }[];
  metadata?: { cograph: Record<string, unknown> };
}

export interface OtioGap { OTIO_SCHEMA: "Gap.1"; name: string; source_range: OtioRange }

export interface OtioTransition { OTIO_SCHEMA: "Transition.1"; name: string; transition_type: string; in_offset: OtioTime; out_offset: OtioTime }

export interface OtioMarker { OTIO_SCHEMA: "Marker.2"; name: string; color: string; marked_range: OtioRange; comment: string; metadata: { cograph: Record<string, unknown> } }

export interface OtioTrack { OTIO_SCHEMA: "Track.1"; name: string; kind: "Video" | "Audio"; children: (OtioClip | OtioGap | OtioTransition)[] }

/** The part of the OTIO format that the exporter writes. */
export interface OtioTimeline {
  OTIO_SCHEMA: "Timeline.1";
  name: string;
  global_start_time: OtioTime;
  metadata?: { cograph: Record<string, unknown> };
  tracks: { OTIO_SCHEMA: "Stack.1"; name: string; children: OtioTrack[] };
}

function rt(value: number, rate: number): OtioTime {
  return { OTIO_SCHEMA: "RationalTime.1", rate, value };
}

function range(start: number, duration: number, rate: number): OtioRange {
  return { OTIO_SCHEMA: "TimeRange.1", start_time: rt(start, rate), duration: rt(duration, rate) };
}

/**
 * The length of a sound cue in frames, at least 1. A preset is its duration
 * and 0.5 s, a synth cue is the end of its last note and 0.2 s, and an asset
 * or a missing cue is 2 s.
 */
export function cueFrames(cue: SoundCue | undefined, rate: number): number {
  const secs = cue?.type === "preset" ? (cue.duration ?? 1) + 0.5
    : cue?.type === "synth" ? Math.max(...cue.voices.flatMap((v) => v.notes.map((n) => n.t + n.d))) + 0.2
    : 2;
  return Math.max(1, Math.round(secs * rate));
}

function audioTracks(audio: AudioPlacement[], project: Project, rate: number): OtioTrack[] {
  // OTIO tracks do not overlap, so each overlapping cue goes on a new track.
  const tracks: { end: number; children: (OtioClip | OtioGap)[] }[] = [];
  const sorted = [...audio].sort((a, b) => a.at - b.at);
  for (const a of sorted) {
    const cue = project.sound[a.cue];
    const len = cueFrames(cue, rate);
    let tr = tracks.find((t) => t.end <= a.at);
    if (!tr) { tr = { end: 0, children: [] }; tracks.push(tr); }
    if (a.at > tr.end) tr.children.push({ OTIO_SCHEMA: "Gap.1", name: "", source_range: range(0, a.at - tr.end, rate) });
    tr.children.push({
      OTIO_SCHEMA: "Clip.2", name: a.cue, source_range: range(0, len, rate),
      media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", target_url: cue?.type === "asset" ? cue.asset : `sound/${a.cue}.wav`, available_range: range(0, len, rate) } },
      active_media_reference_key: "DEFAULT_MEDIA",
      metadata: { cograph: { cue: a.cue, gain: a.gain ?? 1 } },
    });
    tr.end = a.at + len;
  }
  return tracks.map((t, i) => ({ OTIO_SCHEMA: "Track.1", name: `Sound ${i + 1}`, kind: "Audio", children: t.children }));
}

/**
 * A video layer of a clip of the timeline, as a part of its media. `at` and
 * `frames` are in the timeline. `from` and `sourceFrames` are in the video: at
 * a speed of 2, the layer uses two frames of the video for each frame.
 */
export interface VideoUse { clip: string; layer: string; asset: string; at: number; frames: number; from: number; sourceFrames: number; speed: number; loop: boolean }

/** The parts of the videos that show in a timeline, in the order of the clips. */
export function videoUses(timeline: Timeline): VideoUse[] {
  const out: VideoUse[] = [];
  for (const c of timeline.clips) {
    for (const id of c.shot.layers) {
      const l = c.shot.layerMap[id];
      if (l?.type !== "video" || l.hidden) continue;
      const a = Math.max(l.in ?? 0, c.srcIn), b = Math.min(l.out ?? c.shot.duration, c.srcIn + c.length);
      if (b <= a) continue;
      const speed = l.props.speed ?? 1;
      out.push({
        clip: c.shot.id, layer: id, asset: l.props.asset, at: c.start + a - c.srcIn, frames: b - a,
        from: Math.round((l.props.offset ?? 0) + (a - (l.in ?? 0)) * speed), sourceFrames: Math.max(1, Math.round((b - a) * speed)),
        speed, loop: !!l.props.loop,
      });
    }
  }
  return out;
}

/** A video that loops shows the start again, but the export names one pass of the source range. */
function loopWarning(u: VideoUse, warnings: string[]) {
  if (u.loop) warnings.push(`layer ${u.layer} of shot ${u.clip}: the video loops, but the export shows only the first pass of ${u.asset}`);
}

/** The media of the video layers, as video tracks. A use that overlaps another goes on a new track. */
function mediaTracks(uses: VideoUse[], rate: number, warnings: string[]): OtioTrack[] {
  const tracks: { end: number; children: (OtioClip | OtioGap)[] }[] = [];
  for (const u of [...uses].sort((a, b) => a.at - b.at)) {
    let tr = tracks.find((t) => t.end <= u.at);
    if (!tr) { tr = { end: 0, children: [] }; tracks.push(tr); }
    if (u.at > tr.end) tr.children.push({ OTIO_SCHEMA: "Gap.1", name: "", source_range: range(0, u.at - tr.end, rate) });
    tr.children.push({
      OTIO_SCHEMA: "Clip.2", name: u.asset.split("/").pop() ?? u.asset, source_range: range(u.from, u.sourceFrames, rate),
      media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", target_url: u.asset, available_range: range(0, u.from + u.sourceFrames, rate) } },
      active_media_reference_key: "DEFAULT_MEDIA",
      ...(u.speed !== 1 ? { effects: [{ OTIO_SCHEMA: "LinearTimeWarp.1" as const, name: "speed", time_scalar: u.speed }] } : {}),
      metadata: { cograph: { shot: u.clip, layer: u.layer } },
    });
    tr.end = u.at + u.frames;
    loopWarning(u, warnings);
  }
  return tracks.map((t, i) => ({ OTIO_SCHEMA: "Track.1", name: `Media ${i + 1}`, kind: "Video", children: t.children }));
}

export function exportOtio(project: Project, target: RenderTarget, mediaUrl: (shot: string) => string = (s) => `renders/${s}.mp4`): ExportResult<OtioTimeline> {
  if (target.kind === "shot") throw new Error("export a sequence or the edit to OTIO");
  const warnings: string[] = [];
  const { timeline, audio } = buildTarget(project, target);
  const rate = fps(project.project.rate);
  const children: OtioTrack["children"] = [];
  timeline.clips.forEach((c, i) => {
    const next = timeline.clips[i + 1];
    const xIn = c.transition.type === "crossfade" ? c.transition.duration : 0;
    const xOut = next?.transition.type === "crossfade" ? next.transition.duration : 0;
    // A crossfade in OTIO is a transition between two clips that sit end to end.
    const startTrim = Math.floor(xIn / 2), endTrim = Math.ceil(xOut / 2);
    if (xIn > 0) {
      // The incoming clip gives floor(x/2) frames before the cut, the outgoing clip ceil(x/2) after it.
      children.push({ OTIO_SCHEMA: "Transition.1", name: "crossfade", transition_type: "SMPTE_Dissolve", in_offset: rt(Math.floor(xIn / 2), rate), out_offset: rt(Math.ceil(xIn / 2), rate) });
    }
    if (c.transition.type === "dip") warnings.push(`clip ${c.shot.id}: a dip to colour exports as a cut`);
    children.push({
      OTIO_SCHEMA: "Clip.2", name: c.shot.name ?? c.shot.id,
      source_range: range(c.srcIn + startTrim, c.length - startTrim - endTrim, rate),
      media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", target_url: mediaUrl(c.shot.id), available_range: range(0, c.shot.duration, rate) } },
      active_media_reference_key: "DEFAULT_MEDIA",
      metadata: { cograph: { shot: c.shot.id } },
    });
  });
  const name = target.kind === "edit" ? project.edit?.name ?? "edit" : project.sequences[target.id]?.name ?? target.id;
  return {
    data: {
      OTIO_SCHEMA: "Timeline.1", name, global_start_time: rt(0, rate),
      metadata: { cograph: { project: project.project.name, target: target.kind === "edit" ? "edit" : `${target.kind}:${target.id}` } },
      // The media of the video layers is under the renders of the shots, so an editor can relink to the source files.
      tracks: { OTIO_SCHEMA: "Stack.1", name: "tracks", children: [...mediaTracks(videoUses(timeline), rate, warnings), { OTIO_SCHEMA: "Track.1", name: "Video 1", kind: "Video", children }, ...audioTracks(audio, project, rate)] },
    },
    warnings,
  };
}

export function exportEdl(project: Project, target: RenderTarget): ExportResult<string> {
  if (target.kind === "shot") throw new Error("export a sequence or the edit to EDL");
  const { timeline } = buildTarget(project, target);
  const rate = project.project.rate;
  const warnings: string[] = [];
  const uses = videoUses(timeline);
  const lines = [`TITLE: ${(target.kind === "edit" ? project.edit?.name : project.sequences[target.id]?.name) ?? "cograph"}`, "FCM: NON-DROP FRAME", ""];
  timeline.clips.forEach((c, i) => {
    const n = String(i + 1).padStart(3, "0");
    const reel = c.shot.id.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "AX";
    const kind = c.transition.type === "crossfade" ? `D    ${String(c.transition.duration).padStart(3, "0")}` : "C        ";
    if (c.transition.type === "dip") warnings.push(`clip ${c.shot.id}: a dip to colour exports as a cut`);
    lines.push(`${n}  ${reel.padEnd(8)} V     ${kind} ${timecode(c.srcIn, rate)} ${timecode(c.srcIn + c.length, rate)} ${timecode(c.start, rate)} ${timecode(c.start + c.length, rate)}`);
    lines.push(`* FROM CLIP NAME: ${c.shot.id}.mp4`);
    // A video layer of the shot: the source file and its timecode, as a comment that an editor reads to relink.
    for (const u of uses.filter((x) => x.clip === c.shot.id && x.at >= c.start && x.at < c.start + c.length)) {
      lines.push(`* SOURCE FILE: ${u.asset} ${timecode(u.from, rate)} ${timecode(u.from + u.sourceFrames, rate)} AT ${timecode(u.at, rate)}`);
      if (u.speed !== 1) warnings.push(`layer ${u.layer} of shot ${u.clip}: the video plays at speed ${u.speed}, and an EDL comment cannot hold a speed`);
      loopWarning(u, warnings);
    }
  });
  return { data: lines.join("\n") + "\n", warnings };
}

// ---------------------------------------------------------------- notes

export interface ExportNote {
  id: string;
  frame_in: number | null;
  frame_out: number | null;
  text: string;
  author: string;
  shapes: Shape[];
  status: string;
  created: string;
}

/** Review notes as OTIO markers on one clip, with the drawing in the metadata. */
export function exportNotesOtio(name: string, frames: number, rate: number, media: string, notes: ExportNote[]): ExportResult<OtioTimeline> {
  const markers: OtioMarker[] = notes.filter((n) => n.frame_in !== null).map((n) => ({
    OTIO_SCHEMA: "Marker.2", name: n.text.slice(0, 60), color: "RED",
    marked_range: range(n.frame_in!, Math.max(1, (n.frame_out ?? n.frame_in!) - n.frame_in! + 1), rate),
    comment: n.text,
    metadata: { cograph: { note: n.id, author: n.author, status: n.status, created: n.created, annotation: { coordinates: "normalized 0..1 of the frame, origin top left", shapes: n.shapes } } },
  }));
  return {
    data: {
      OTIO_SCHEMA: "Timeline.1", name, global_start_time: rt(0, rate),
      tracks: { OTIO_SCHEMA: "Stack.1", name: "tracks", children: [{ OTIO_SCHEMA: "Track.1", name: "Review", kind: "Video", children: [{
        OTIO_SCHEMA: "Clip.2", name, source_range: range(0, frames, rate), markers,
        media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", target_url: media, available_range: range(0, frames, rate) } },
        active_media_reference_key: "DEFAULT_MEDIA",
      }] }] },
    },
    warnings: notes.some((n) => n.frame_in === null) ? ["notes with no frame were left out"] : [],
  };
}
