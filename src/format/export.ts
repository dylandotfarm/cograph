/**
 * Exporters from the cograph format to open formats:
 *
 * - Lottie (bodymovin JSON) for a shot. Particles and repeaters have no
 *   Lottie form here; the exporter leaves them out and says so.
 * - OpenTimelineIO (OTIO) JSON for a sequence or the edit, with a video track
 *   and sound tracks. The OTIO adapters convert it to FCPXML, AAF or EDL.
 * - CMX 3600 EDL for a sequence or the edit, for an editor that reads only EDL.
 * - Review notes as OTIO markers, with the drawing in the marker metadata.
 */
import type { Project, Layer, Animatable, Easing, Paint, Vec2, RenderTarget, AudioPlacement } from "./types.js";
import { isKeyed, parseColor, fps, timecode } from "./animate.js";
import { buildTarget } from "./timeline.js";
import type { Shape } from "./annotate.js";

export interface ExportResult {
  data: unknown;
  warnings: string[];
}

// ---------------------------------------------------------------- Lottie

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

function arr(v: unknown, conv: (x: any) => number[]): number[] {
  return conv(v);
}

function prop<T>(a: Animatable<T> | undefined, fallback: T, conv: (x: T) => number[]): any {
  if (a === undefined || a === null) return { a: 0, k: conv(fallback) };
  if (!isKeyed(a)) return { a: 0, k: arr(a, conv as any) };
  const keys = a.keys;
  return {
    a: 1,
    k: keys.map((k, i) => {
      const b = bez(k.ease);
      const out: any = { t: k.t, s: conv(k.v) };
      if (i < keys.length - 1) {
        if (k.ease === "hold") out.h = 1;
        else { out.o = { x: [b[0]], y: [b[1]] }; out.i = { x: [b[2]], y: [b[3]] }; }
      }
      return out;
    }),
  };
}

const n1 = (x: number) => [x];
const v2 = (x: Vec2) => [x[0], x[1]];
const v3 = (x: Vec2) => [x[0], x[1], 0];
const col = (x: string) => parseColor(x);

function paintColor(p: Paint): string {
  return typeof p === "string" ? p : p.stops[0]?.[1] ?? "#ffffff";
}

function lottieShapes(l: Layer, warnings: string[]): any[] {
  const p: any = (l as any).props ?? {};
  const items: any[] = [];
  switch (l.type) {
    case "rect": items.push({ ty: "rc", nm: "rect", p: { a: 0, k: [0, 0] }, s: prop(p.size, [100, 100], v2), r: prop(p.radius, 0, n1) }); break;
    case "ellipse": items.push({ ty: "el", nm: "ellipse", p: { a: 0, k: [0, 0] }, s: prop(p.size, [100, 100], v2) }); break;
    case "polygon":
      items.push({
        ty: "sr", nm: "polygon", sy: p.innerRadius !== undefined ? 1 : 2, pt: { a: 0, k: p.sides }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: 0 },
        or: prop(p.radius, 100, n1), os: { a: 0, k: 0 }, ...(p.innerRadius !== undefined ? { ir: prop(p.innerRadius, 50, n1), is: { a: 0, k: 0 } } : {}),
      });
      break;
    case "path": {
      if (isKeyed(p.points)) warnings.push(`layer ${l.id}: an animated path exports as its first key`);
      const pts: number[][] = isKeyed(p.points) ? (p.points.keys[0]?.v ?? []) : p.points;
      const v: number[][] = [], i: number[][] = [], o: number[][] = [];
      pts.forEach((pt, idx) => {
        const x = pt[pt.length - 2], y = pt[pt.length - 1];
        v.push([x, y]);
        i.push(pt.length >= 6 ? [pt[2] - x, pt[3] - y] : [0, 0]);
        o.push([0, 0]);
        if (pt.length >= 6 && idx > 0) o[idx - 1] = [pt[0] - v[idx - 1][0], pt[1] - v[idx - 1][1]];
      });
      items.push({ ty: "sh", nm: "path", ks: { a: 0, k: { i, o, v, c: !!p.closed } } });
      break;
    }
    case "solid":
      items.push({ ty: "rc", nm: "solid", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [100000, 100000] }, r: { a: 0, k: 0 } });
      items.push({ ty: "fl", nm: "fill", c: { a: 0, k: col(paintColor(isKeyed(p.color) ? p.color.keys[0].v : p.color)) }, o: { a: 0, k: 100 } });
      return items;
  }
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
  if (p.trim) {
    const t = p.trim;
    items.push({
      ty: "tm", nm: "trim",
      s: isKeyed(t) ? { a: 1, k: (t.keys as any[]).map((k, i, a) => ({ t: k.t, s: [k.v[0]], ...(i < a.length - 1 ? { o: { x: [bez(k.ease)[0]], y: [bez(k.ease)[1]] }, i: { x: [bez(k.ease)[2]], y: [bez(k.ease)[3]] } } : {}) })) } : { a: 0, k: t[0] },
      e: isKeyed(t) ? { a: 1, k: (t.keys as any[]).map((k, i, a) => ({ t: k.t, s: [k.v[1]], ...(i < a.length - 1 ? { o: { x: [bez(k.ease)[0]], y: [bez(k.ease)[1]] }, i: { x: [bez(k.ease)[2]], y: [bez(k.ease)[3]] } } : {}) })) } : { a: 0, k: t[1] },
      o: { a: 0, k: 0 }, m: 1,
    });
  }
  return items;
}

export function exportLottie(project: Project, shotId: string): ExportResult {
  const shot = project.shots[shotId];
  if (!shot) throw new Error(`no shot "${shotId}"`);
  const warnings: string[] = [];
  const pf = project.project;
  const ids = [...shot.layers].reverse(); // Lottie lists the front layer first.
  const index = new Map(shot.layers.map((id, i) => [id, i + 1]));
  const assets: any[] = [];
  const layers: any[] = [];
  if (shot.background) {
    layers.push({ ddd: 0, ind: 0, ty: 1, nm: "background", sc: paintColor(shot.background), sw: pf.width, sh: pf.height, ip: 0, op: shot.duration, st: 0, ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [pf.width / 2, pf.height / 2, 0] }, a: { a: 0, k: [pf.width / 2, pf.height / 2, 0] }, s: { a: 0, k: [100, 100, 100] } } });
  }
  for (const id of ids) {
    const l = shot.layerMap[id];
    if (!l) continue;
    const t = l.transform ?? {};
    if (t.wiggle?.length) warnings.push(`layer ${id}: wiggle has no Lottie form here and was left out`);
    if (l.effects?.length) warnings.push(`layer ${id}: effects (${l.effects.map((e) => e.type).join(", ")}) were left out`);
    const base: any = {
      ddd: 0, ind: index.get(id), nm: l.name ?? id, ip: l.in ?? 0, op: l.out ?? shot.duration, st: 0, sr: 1, bm: 0,
      ...(l.parent ? { parent: index.get(l.parent) } : {}),
      ...(l.hidden ? { hd: true } : {}),
      ks: {
        o: prop(t.opacity, 100, n1), r: prop(t.rotation, 0, n1), p: prop(t.position, [0, 0] as Vec2, v3),
        a: prop(t.anchor, [0, 0] as Vec2, v3), s: prop(t.scale, [100, 100] as Vec2, (x) => [x[0], x[1], 100]),
      },
    };
    if (l.matte) warnings.push(`layer ${id}: the matte was left out`);
    switch (l.type) {
      case "null": layers.push({ ...base, ty: 3 }); break;
      case "text": {
        const p = l.props;
        const size = isKeyed(p.size) ? p.size.keys[0].v : p.size ?? 72;
        const fill = p.fill === undefined ? "#ffffff" : paintColor(isKeyed(p.fill) ? p.fill.keys[0].v : p.fill);
        if (p.reveal !== undefined) warnings.push(`layer ${id}: the text reveal was left out`);
        layers.push({
          ...base, ty: 5,
          t: { d: { k: [{ t: 0, s: { s: size, f: p.font ?? "DejaVu Sans", t: p.text, j: p.align === "left" ? 0 : p.align === "right" ? 1 : 2, tr: 0, lh: size * (p.lineHeight ?? 1.2), ls: 0, fc: col(fill).slice(0, 3) } }] }, p: {}, m: { g: 1, a: { a: 0, k: [0, 0] } }, a: [] },
        });
        break;
      }
      case "image": {
        const aid = `image_${assets.length}`;
        assets.push({ id: aid, w: 0, h: 0, u: "", p: l.props.asset, e: 0 });
        layers.push({ ...base, ty: 2, refId: aid });
        break;
      }
      case "particles":
      case "repeater":
        warnings.push(`layer ${id}: a ${l.type} layer has no Lottie form here and was left out`);
        break;
      default:
        layers.push({ ...base, ty: 4, shapes: [{ ty: "gr", nm: "group", it: [...lottieShapes(l, warnings), { ty: "tr", p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } }] }] });
    }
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

function rt(value: number, rate: number) {
  return { OTIO_SCHEMA: "RationalTime.1", rate, value };
}

function range(start: number, duration: number, rate: number) {
  return { OTIO_SCHEMA: "TimeRange.1", start_time: rt(start, rate), duration: rt(duration, rate) };
}

function audioTracks(audio: AudioPlacement[], project: Project, rate: number): any[] {
  // OTIO tracks do not overlap, so each overlapping cue goes on a new track.
  const tracks: { end: number; children: any[] }[] = [];
  const sorted = [...audio].sort((a, b) => a.at - b.at);
  for (const a of sorted) {
    const cue = project.sound[a.cue];
    const len = Math.max(1, Math.round(((cue?.type === "preset" ? (cue.duration ?? 1) + 0.5 : cue?.type === "synth" ? Math.max(...cue.voices.flatMap((v) => v.notes.map((n) => n.t + n.d))) + 0.2 : 2)) * rate));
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

export function exportOtio(project: Project, target: RenderTarget, mediaUrl: (shot: string) => string = (s) => `renders/${s}.mp4`): ExportResult {
  if (target.kind === "shot") throw new Error("export a sequence or the edit to OTIO");
  const warnings: string[] = [];
  const { timeline, audio } = buildTarget(project, target);
  const rate = fps(project.project.rate);
  const children: any[] = [];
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
      tracks: { OTIO_SCHEMA: "Stack.1", name: "tracks", children: [{ OTIO_SCHEMA: "Track.1", name: "Video 1", kind: "Video", children }, ...audioTracks(audio, project, rate)] },
    },
    warnings,
  };
}

export function exportEdl(project: Project, target: RenderTarget): ExportResult {
  if (target.kind === "shot") throw new Error("export a sequence or the edit to EDL");
  const { timeline } = buildTarget(project, target);
  const rate = project.project.rate;
  const warnings: string[] = [];
  const lines = [`TITLE: ${(target.kind === "edit" ? project.edit?.name : project.sequences[target.id]?.name) ?? "cograph"}`, "FCM: NON-DROP FRAME", ""];
  timeline.clips.forEach((c, i) => {
    const n = String(i + 1).padStart(3, "0");
    const reel = c.shot.id.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "AX";
    const kind = c.transition.type === "crossfade" ? `D    ${String(c.transition.duration).padStart(3, "0")}` : "C        ";
    if (c.transition.type === "dip") warnings.push(`clip ${c.shot.id}: a dip to colour exports as a cut`);
    lines.push(`${n}  ${reel.padEnd(8)} V     ${kind} ${timecode(c.srcIn, rate)} ${timecode(c.srcIn + c.length, rate)} ${timecode(c.start, rate)} ${timecode(c.start + c.length, rate)}`);
    lines.push(`* FROM CLIP NAME: ${c.shot.id}.mp4`);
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
export function exportNotesOtio(name: string, frames: number, rate: number, media: string, notes: ExportNote[]): ExportResult {
  const markers = notes.filter((n) => n.frame_in !== null).map((n) => ({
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
