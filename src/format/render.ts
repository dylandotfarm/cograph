/**
 * The cograph renderer: it draws one frame of a shot on a 2D canvas.
 *
 * The same code runs in the server (on @napi-rs/canvas, for renders) and in
 * the browser (on an HTML canvas, for a live preview), so the preview and the
 * render agree.
 */
import type {
  Layer, Shot, Paint, Vec2, Transform, Effect, Rate, ShapeStyle, BoardFrame, ProjectFile, BlendMode,
} from "./types.js";
import { valueAt, paintAt, noise1, rng, hashUnit, fps, parseColor, formatColor } from "./animate.js";
import { context2d, type Ctx, type CanvasLike, type GradientLike, type ImageLike } from "./canvas.js";
import { videoFrameAt, type VideoSource } from "./video.js";

export type { Ctx, CanvasLike } from "./canvas.js";
export type { VideoSource } from "./video.js";

export interface RenderEnv {
  createCanvas(w: number, h: number): CanvasLike;
  /** An image that the caller loaded before the render, by its asset path. */
  image(asset: string): { width: number; height: number } | null;
  /** A video by its asset path. An environment with no videos leaves it out, and a video layer draws a magenta box. */
  video?(asset: string): VideoSource | null;
}

/** The layer of one type. */
type LayerOf<T extends Layer["type"]> = Extract<Layer, { type: T }>;

/** A 2D affine matrix [a, b, c, d, e, f], as in canvas setTransform. */
type M = [number, number, number, number, number, number];

const IDENTITY: M = [1, 0, 0, 1, 0, 0];

function mul(m: M, n: M): M {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function localMatrix(pos: Vec2, anchor: Vec2, scale: Vec2, rotDeg: number): M {
  const r = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(r), sin = Math.sin(r);
  const sx = scale[0] / 100, sy = scale[1] / 100;
  const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
  return [a, b, c, d, pos[0] - (a * anchor[0] + c * anchor[1]), pos[1] - (b * anchor[0] + d * anchor[1])];
}

interface Evaluated {
  pos: Vec2;
  anchor: Vec2;
  scale: Vec2;
  rotation: number;
  opacity: number;
}

function evalTransform(t: Transform | undefined, frame: number, rate: Rate): Evaluated {
  const e: Evaluated = {
    pos: [...valueAt<Vec2>(t?.position, frame, [0, 0])] as Vec2,
    anchor: valueAt<Vec2>(t?.anchor, frame, [0, 0]),
    scale: [...valueAt<Vec2>(t?.scale, frame, [100, 100])] as Vec2,
    rotation: valueAt<number>(t?.rotation, frame, 0),
    opacity: valueAt<number>(t?.opacity, frame, 100),
  };
  for (const w of t?.wiggle ?? []) {
    const s = (frame / fps(rate)) * w.freq;
    const seed = w.seed ?? 1;
    switch (w.prop ?? "position") {
      case "position":
        e.pos[0] += noise1(s, seed) * w.amp;
        e.pos[1] += noise1(s, seed + 7) * w.amp;
        break;
      case "rotation": e.rotation += noise1(s, seed) * w.amp; break;
      case "scale": {
        const k = noise1(s, seed) * w.amp;
        e.scale[0] += k; e.scale[1] += k;
        break;
      }
      case "opacity": e.opacity = Math.min(100, Math.max(0, e.opacity + noise1(s, seed) * w.amp)); break;
    }
  }
  return e;
}

export interface FrameContext {
  project: ProjectFile;
  shot: Shot;
  frame: number;
  env: RenderEnv;
  /** Output pixels for each project pixel. */
  scale: number;
}

function worldMatrix(fc: FrameContext, layer: Layer, frame: number, depth = 0): M {
  const e = evalTransform(layer.transform, frame, fc.project.rate);
  const local = localMatrix(e.pos, e.anchor, e.scale, e.rotation);
  if (layer.parent && depth < 32) {
    const p = fc.shot.layerMap[layer.parent];
    if (p) return mul(worldMatrix(fc, p, frame, depth + 1), local);
  }
  return local;
}

function setStyle(ctx: Ctx, paint: Paint): string | GradientLike {
  if (typeof paint === "string") return paint;
  const g = paint.type === "radial"
    ? ctx.createRadialGradient(paint.from[0], paint.from[1], 0, paint.from[0], paint.from[1], Math.hypot(paint.to[0] - paint.from[0], paint.to[1] - paint.from[1]) || 1)
    : ctx.createLinearGradient(paint.from[0], paint.from[1], paint.to[0], paint.to[1]);
  for (const [o, c] of paint.stops) g.addColorStop(Math.min(1, Math.max(0, o)), c);
  return g;
}

const BLEND: Record<BlendMode, string> = {
  normal: "source-over", multiply: "multiply", screen: "screen", overlay: "overlay", darken: "darken",
  lighten: "lighten", "color-dodge": "color-dodge", "color-burn": "color-burn", "hard-light": "hard-light",
  "soft-light": "soft-light", difference: "difference", exclusion: "exclusion", add: "lighter",
};

// ---------------------------------------------------------------- outlines

/** A shape as a list of polylines, for trim. Each polyline is [x0, y0, x1, y1, ...]. */
type Polyline = { pts: number[]; closed: boolean };

function ellipsePoly(w: number, h: number): Polyline {
  const n = 128, pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    pts.push((Math.cos(a) * w) / 2, (Math.sin(a) * h) / 2);
  }
  return { pts, closed: false };
}

function rectPoly(w: number, h: number, r: number): Polyline {
  const pts: number[] = [];
  const x0 = -w / 2, y0 = -h / 2, x1 = w / 2, y1 = h / 2;
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const corner = (cx: number, cy: number, start: number) => {
    for (let i = 0; i <= 8; i++) {
      const a = start + (i / 8) * (Math.PI / 2);
      pts.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  };
  pts.push(0, y0);
  corner(x1 - r, y0 + r, -Math.PI / 2);
  corner(x1 - r, y1 - r, 0);
  corner(x0 + r, y1 - r, Math.PI / 2);
  corner(x0 + r, y0 + r, Math.PI);
  pts.push(0, y0);
  return { pts, closed: false };
}

function polygonPoints(sides: number, radius: number, inner: number | undefined): number[] {
  const pts: number[] = [];
  const n = Math.max(3, Math.round(sides));
  const count = inner !== undefined ? n * 2 : n;
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i / count) * Math.PI * 2;
    const r = inner !== undefined && i % 2 === 1 ? inner : radius;
    pts.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  return pts;
}

function pathPoly(points: number[][], closed: boolean): Polyline {
  const pts: number[] = [];
  let px = 0, py = 0;
  points.forEach((p, i) => {
    if (i === 0 || p.length < 6) {
      pts.push(p[p.length - 2], p[p.length - 1]);
    } else {
      // A cubic curve from the last point.
      for (let s = 1; s <= 16; s++) {
        const t = s / 16, u = 1 - t;
        pts.push(
          u * u * u * px + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t * t * t * p[4],
          u * u * u * py + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t * t * t * p[5],
        );
      }
    }
    px = p[p.length - 2];
    py = p[p.length - 1];
  });
  if (closed && points.length > 1) pts.push(pts[0], pts[1]);
  return { pts, closed };
}

function trimPoly(poly: Polyline, start: number, end: number): number[] {
  const p = poly.pts;
  const lens: number[] = [0];
  for (let i = 2; i < p.length; i += 2) lens.push(lens[lens.length - 1] + Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]));
  const total = lens[lens.length - 1];
  const a = (Math.min(start, end) / 100) * total, b = (Math.max(start, end) / 100) * total;
  const out: number[] = [];
  const at = (d: number) => {
    for (let i = 1; i < lens.length; i++) {
      if (d <= lens[i]) {
        const seg = lens[i] - lens[i - 1] || 1;
        const t = (d - lens[i - 1]) / seg;
        return [p[(i - 1) * 2] + (p[i * 2] - p[(i - 1) * 2]) * t, p[(i - 1) * 2 + 1] + (p[i * 2 + 1] - p[(i - 1) * 2 + 1]) * t];
      }
    }
    return [p[p.length - 2], p[p.length - 1]];
  };
  out.push(...at(a));
  for (let i = 1; i < lens.length; i++) if (lens[i] > a && lens[i] < b) out.push(p[i * 2], p[i * 2 + 1]);
  out.push(...at(b));
  return out;
}

function tracePolyline(ctx: Ctx, pts: number[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
}

function drawShape(ctx: Ctx, style: ShapeStyle, frame: number, native: () => void, poly: () => Polyline, alwaysOpen = false) {
  const fill = paintAt(style.fill, frame);
  const stroke = style.stroke ? valueAt<string>(style.stroke, frame, "#ffffff") : null;
  const sw = valueAt<number>(style.strokeWidth, frame, stroke ? 4 : 0);
  const trim = style.trim ? valueAt<Vec2>(style.trim, frame, [0, 100]) : null;
  ctx.lineCap = style.lineCap ?? "round";
  ctx.lineJoin = style.lineJoin ?? "round";
  if (style.dash && ctx.setLineDash) ctx.setLineDash(style.dash);
  if (trim && (trim[0] > 0 || trim[1] < 100)) {
    if (Math.abs(trim[1] - trim[0]) < 0.01) return;
    const pts = trimPoly(poly(), trim[0], trim[1]);
    tracePolyline(ctx, pts);
    if (fill && !alwaysOpen) { ctx.fillStyle = setStyle(ctx, fill); ctx.fill(); }
    if (stroke && sw > 0) { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
  } else {
    native();
    if (fill && !alwaysOpen) { ctx.fillStyle = setStyle(ctx, fill); ctx.fill(); }
    if (stroke && sw > 0) { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
  }
  if (style.dash && ctx.setLineDash) ctx.setLineDash([]);
}

// ---------------------------------------------------------------- layer bodies

function drawText(ctx: Ctx, layer: LayerOf<"text">, frame: number) {
  const p = layer.props;
  const size = valueAt<number>(p.size, frame, 72);
  const weight = p.weight ?? "normal";
  const family = p.font ?? "DejaVu Sans";
  ctx.font = `${p.italic ? "italic " : ""}${weight} ${size}px "${family}"`;
  ctx.textBaseline = "middle";
  const fill = paintAt(p.fill, frame) ?? "#ffffff";
  const stroke = p.stroke ? valueAt<string>(p.stroke, frame, "#000000") : null;
  const sw = valueAt<number>(p.strokeWidth, frame, 0);
  const tracking = valueAt<number>(p.tracking, frame, 0);
  const reveal = p.reveal === undefined ? 1 : Math.min(1, Math.max(0, valueAt<number>(p.reveal, frame, 1)));
  const lines = p.text.split("\n");
  const lh = size * (p.lineHeight ?? 1.2);
  const totalChars = lines.reduce((n, l) => n + [...l].length, 0);
  const shown = reveal * totalChars;
  const style = p.revealStyle ?? "fade";
  const align = p.align ?? "center";
  ctx.fillStyle = setStyle(ctx, fill);
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = sw; }
  let idx = 0;
  lines.forEach((line, li) => {
    const y = (li - (lines.length - 1) / 2) * lh;
    const chars = [...line];
    const simple = tracking === 0 && reveal >= 1;
    if (simple) {
      ctx.textAlign = align;
      if (stroke && sw > 0) ctx.strokeText(line, 0, y);
      ctx.fillText(line, 0, y);
      idx += chars.length;
      return;
    }
    const widths = chars.map((c) => ctx.measureText(c).width);
    const lineW = widths.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
    let x = align === "left" ? 0 : align === "right" ? -lineW : -lineW / 2;
    ctx.textAlign = "left";
    const baseAlpha = ctx.globalAlpha;
    chars.forEach((c, ci) => {
      let a = 1, dy = 0;
      const k = shown - idx;
      if (style === "cut") a = k >= 1 ? 1 : 0;
      else a = Math.min(1, Math.max(0, k));
      if (style === "rise") dy = (1 - a) * size * 0.4;
      if (a > 0) {
        ctx.globalAlpha = baseAlpha * a;
        if (stroke && sw > 0) ctx.strokeText(c, x, y + dy);
        ctx.fillText(c, x, y + dy);
      }
      x += widths[ci] + tracking;
      idx++;
    });
    ctx.globalAlpha = baseAlpha;
  });
}

function drawParticles(ctx: Ctx, layer: LayerOf<"particles">, frame: number, rate: Rate) {
  const p = layer.props;
  const s = (frame - (layer.in ?? 0)) / fps(rate);
  if (s < 0 || p.rate <= 0) return;
  const seed = p.seed ?? 1;
  const first = Math.max(0, Math.ceil((s - p.life) * p.rate));
  const last = Math.floor(s * p.rate);
  const colors = p.colors?.length ? p.colors : ["#ffffff"];
  const baseAlpha = ctx.globalAlpha;
  for (let k = first; k <= last && k - first < 5000; k++) {
    const birth = k / p.rate;
    const age = s - birth;
    if (age < 0 || age > p.life) continue;
    const r = rng(seed * 100003 + k);
    const area = p.area ?? [0, 0];
    const ox = (r() - 0.5) * area[0], oy = (r() - 0.5) * area[1];
    const dir = (((p.direction ?? -90) + (r() - 0.5) * (p.spread ?? 360)) * Math.PI) / 180;
    const speed = (p.speed ?? 200) + (r() - 0.5) * 2 * (p.speedVariance ?? 0);
    const size = Math.max(0.5, (p.size ?? 8) + (r() - 0.5) * 2 * (p.sizeVariance ?? 0));
    const color = colors[Math.floor(r() * colors.length) % colors.length];
    const x = ox + Math.cos(dir) * speed * age;
    const y = oy + Math.sin(dir) * speed * age + 0.5 * (p.gravity ?? 0) * age * age;
    ctx.globalAlpha = baseAlpha * (p.fade === false ? 1 : 1 - age / p.life);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (p.shape === "square") ctx.fillRect(x - size / 2, y - size / 2, size, size);
    else if (p.shape === "line") {
      ctx.lineWidth = Math.max(1, size / 4);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - Math.cos(dir) * size * 2, y - Math.sin(dir) * size * 2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = baseAlpha;
}

/** A solid fills the frame, whatever its transform. */
function drawSolid(fc: FrameContext, ctx: Ctx, layer: LayerOf<"solid">, frame: number) {
  ctx.save();
  ctx.setTransform(fc.scale, 0, 0, fc.scale, 0, 0);
  const c = paintAt(layer.props.color, frame) ?? "#000000";
  ctx.fillStyle = setStyle(ctx, c);
  ctx.fillRect(0, 0, fc.project.width, fc.project.height);
  ctx.restore();
}

function drawRect(ctx: Ctx, layer: LayerOf<"rect">, frame: number) {
  const [w, h] = valueAt<Vec2>(layer.props.size, frame, [100, 100]);
  const r = valueAt<number>(layer.props.radius, frame, 0);
  drawShape(ctx, layer.props, frame, () => {
    ctx.beginPath();
    if (r > 0 && ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(r, w / 2, h / 2));
    else ctx.rect(-w / 2, -h / 2, w, h);
  }, () => rectPoly(w, h, r));
}

function drawEllipse(ctx: Ctx, layer: LayerOf<"ellipse">, frame: number) {
  const [w, h] = valueAt<Vec2>(layer.props.size, frame, [100, 100]);
  drawShape(ctx, layer.props, frame, () => {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
  }, () => ellipsePoly(w, h));
}

function drawPolygon(ctx: Ctx, layer: LayerOf<"polygon">, frame: number) {
  const r = valueAt<number>(layer.props.radius, frame, 100);
  const inner = layer.props.innerRadius !== undefined ? valueAt<number>(layer.props.innerRadius, frame, r / 2) : undefined;
  const pts = polygonPoints(layer.props.sides, r, inner);
  drawShape(ctx, layer.props, frame, () => {
    tracePolyline(ctx, pts);
    ctx.closePath();
  }, () => ({ pts: [...pts, pts[0], pts[1]], closed: true }));
}

function drawPath(ctx: Ctx, layer: LayerOf<"path">, frame: number) {
  const points = valueAt<number[][]>(layer.props.points, frame, []);
  if (points.length < 2) return;
  const closed = !!layer.props.closed;
  drawShape(ctx, layer.props, frame, () => {
    ctx.beginPath();
    points.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p[p.length - 2], p[p.length - 1]);
      else if (p.length >= 6) ctx.bezierCurveTo(p[0], p[1], p[2], p[3], p[4], p[5]);
      else ctx.lineTo(p[0], p[1]);
    });
    if (closed) ctx.closePath();
  }, () => pathPoly(points, closed), !closed);
}

/** Draw a picture of `iw` by `ih` pixels in a box of `size`, centred on the origin, with `fit`. */
function drawFitted(ctx: Ctx, img: ImageLike, iw: number, ih: number, size: [number, number], fit: "fill" | "contain" | "cover") {
  const [w, h] = size;
  let dw = w, dh = h;
  if (fit !== "fill") {
    const k = fit === "contain" ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
    dw = iw * k;
    dh = ih * k;
  }
  if (fit === "cover") {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  } else ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
}

/** A missing image or video draws a magenta box, so a check or a reviewer sees it. */
function drawMissing(ctx: Ctx) {
  ctx.fillStyle = "#ff00ff";
  ctx.fillRect(-50, -50, 100, 100);
}

function drawImageLayer(fc: FrameContext, ctx: Ctx, layer: LayerOf<"image">, frame: number) {
  const img = fc.env.image(layer.props.asset);
  if (!img) return drawMissing(ctx);
  drawFitted(ctx, img, img.width, img.height, valueAt<Vec2>(layer.props.size, frame, [img.width, img.height]), layer.props.fit ?? "fill");
}

/** A video draws the frame of the video at this frame of the shot. A frame that is not ready yet draws nothing. */
function drawVideoLayer(fc: FrameContext, ctx: Ctx, layer: LayerOf<"video">, frame: number) {
  const v = fc.env.video?.(layer.props.asset);
  if (!v) return drawMissing(ctx);
  const pic = v.frame(videoFrameAt(layer, frame, v.frames));
  if (!pic) return;
  drawFitted(ctx, pic, v.width, v.height, valueAt<Vec2>(layer.props.size, frame, [v.width, v.height]), layer.props.fit ?? "fill");
}

function drawBody(fc: FrameContext, ctx: Ctx, layer: Layer, frame: number) {
  switch (layer.type) {
    case "null":
    case "repeater":
      return;
    case "solid": return drawSolid(fc, ctx, layer, frame);
    case "rect": return drawRect(ctx, layer, frame);
    case "ellipse": return drawEllipse(ctx, layer, frame);
    case "polygon": return drawPolygon(ctx, layer, frame);
    case "path": return drawPath(ctx, layer, frame);
    case "text": return drawText(ctx, layer, frame);
    case "image": return drawImageLayer(fc, ctx, layer, frame);
    case "video": return drawVideoLayer(fc, ctx, layer, frame);
    case "particles": return drawParticles(ctx, layer, frame, fc.project.rate);
  }
}

function visible(layer: Layer, frame: number, duration: number): boolean {
  return frame >= (layer.in ?? 0) && frame < (layer.out ?? duration);
}

function applyEffectsBefore(ctx: Ctx, effects: Effect[] | undefined, frame: number, k: number) {
  const filters: string[] = [];
  for (const e of effects ?? []) {
    if (e.type === "blur") {
      const r = valueAt<number>(e.radius, frame, 0);
      if (r > 0) filters.push(`blur(${r * k}px)`);
    } else if (e.type === "shadow") {
      ctx.shadowColor = e.color ?? "#00000099";
      ctx.shadowBlur = valueAt<number>(e.blur, frame, 12) * k;
      const off = valueAt<Vec2>(e.offset, frame, [6, 6]);
      ctx.shadowOffsetX = off[0] * k;
      ctx.shadowOffsetY = off[1] * k;
    }
  }
  if (filters.length) ctx.filter = filters.join(" ");
}

/** Draw a layer and its glow, with the transform and the effects. `ctx` is a full-frame canvas. */
function drawLayer(fc: FrameContext, ctx: Ctx, layer: Layer, frame: number, extra: M = IDENTITY, alpha = 1) {
  const world = mul(extra, worldMatrix(fc, layer, frame));
  const e = evalTransform(layer.transform, frame, fc.project.rate);
  const opacity = Math.max(0, Math.min(1, e.opacity / 100)) * alpha;
  if (opacity <= 0) return;
  const k = fc.scale;
  const base: M = [k, 0, 0, k, 0, 0];
  const m = mul(base, world);
  const glows = (layer.effects ?? []).filter((x): x is Extract<Effect, { type: "glow" }> => x.type === "glow");
  for (const g of glows) {
    const radius = valueAt<number>(g.radius, frame, 20);
    const strength = Math.max(0, Math.min(4, valueAt<number>(g.strength, frame, 1)));
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.setTransform(...m);
    ctx.filter = `blur(${radius * k}px)`;
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < Math.ceil(strength); i++) {
      ctx.globalAlpha = opacity * Math.min(1, strength - i);
      drawBody(fc, ctx, tinted(layer, g.color), frame);
    }
    ctx.restore();
  }
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation = BLEND[layer.blend ?? "normal"] ?? "source-over";
  ctx.setTransform(...m);
  applyEffectsBefore(ctx, layer.effects, frame, k);
  drawBody(fc, ctx, layer, frame);
  ctx.restore();
}

/** A copy of a shape or text layer in one colour, for a glow of that colour. */
function tinted(layer: Layer, color: string | undefined): Layer {
  if (!color) return layer;
  const p: Record<string, unknown> = { ...layer.props };
  if ((p.fill !== undefined && p.fill !== null) || layer.type === "text") p.fill = color;
  if (p.stroke) p.stroke = color;
  if (layer.type === "solid") p.color = color;
  if (layer.type === "particles") p.colors = [color];
  return { ...layer, props: p } as Layer;
}

function drawRepeater(fc: FrameContext, ctx: Ctx, layer: LayerOf<"repeater">, frame: number) {
  const src = fc.shot.layerMap[layer.props.source];
  if (!src) return;
  const count = Math.max(0, Math.round(valueAt<number>(layer.props.count, frame, 1)));
  const off = layer.props.offset ?? {};
  const step = localMatrix(off.position ?? [0, 0], [0, 0], off.scale ?? [100, 100], off.rotation ?? 0);
  const rep = worldMatrix(fc, layer, frame);
  const e = evalTransform(layer.transform, frame, fc.project.rate);
  let acc: M = IDENTITY;
  let alpha = e.opacity / 100;
  for (let i = 0; i < count && i < 1000; i++) {
    const f = frame - (layer.props.delay ?? 0) * i;
    if (visible(src, f, fc.shot.duration)) drawLayer(fc, ctx, { ...src, hidden: false }, f, mul(rep, acc), alpha);
    acc = mul(acc, step);
    alpha *= (off.opacity ?? 100) / 100;
  }
}

function paintBackground(ctx: Ctx, bg: Paint | undefined, w: number, h: number, k: number) {
  ctx.save();
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = bg ? setStyle(ctx, bg) : "#000000";
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/**
 * Draw frame `frame` of a shot. The canvas must be `project.width * scale`
 * by `project.height * scale` pixels. A null context is an error.
 */
export function renderShotFrame(canvasCtx: Ctx | null, fc: FrameContext) {
  const ctx = context2d(canvasCtx);
  const { shot, frame, project, scale } = fc;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  paintBackground(ctx, shot.background, project.width, project.height, scale);
  const matteSources = new Set<string>();
  for (const id of shot.layers) {
    const l = shot.layerMap[id];
    if (l?.matte) matteSources.add(l.matte.layer);
    if (l?.type === "repeater") matteSources.add(l.props.source);
  }
  const W = Math.round(project.width * scale), H = Math.round(project.height * scale);
  for (const id of shot.layers) {
    const layer = shot.layerMap[id];
    if (!layer || layer.hidden || matteSources.has(id)) continue;
    if (!visible(layer, frame, shot.duration)) continue;
    if (layer.type === "repeater") { drawRepeater(fc, ctx, layer, frame); continue; }
    if (layer.matte && shot.layerMap[layer.matte.layer]) {
      const src = shot.layerMap[layer.matte.layer];
      const a = fc.env.createCanvas(W, H), b = fc.env.createCanvas(W, H);
      const actx = context2d(a.getContext("2d")), bctx = context2d(b.getContext("2d"));
      drawLayer(fc, actx, { ...layer, blend: "normal" }, frame);
      if (visible(src, frame, shot.duration)) drawLayer(fc, bctx, { ...src, hidden: false, blend: "normal" }, frame);
      actx.setTransform(1, 0, 0, 1, 0, 0);
      actx.globalCompositeOperation = layer.matte.mode === "alphaInverted" ? "destination-out" : "destination-in";
      actx.drawImage(b, 0, 0);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = BLEND[layer.blend ?? "normal"] ?? "source-over";
      ctx.drawImage(a, 0, 0);
      ctx.restore();
      continue;
    }
    drawLayer(fc, ctx, layer, frame);
  }
}

// ---------------------------------------------------------------- timelines

export interface TimelineClip {
  shot: Shot;
  /** The first frame of the clip in the timeline. */
  start: number;
  /** The first source frame. */
  srcIn: number;
  /** Frames. */
  length: number;
  /** Frames of overlap with the clip before (crossfade), or of dip (dip to colour). */
  transition: { type: "cut" | "crossfade" | "dip"; duration: number; color: string };
}

export interface Timeline {
  clips: TimelineClip[];
  duration: number;
}

export function shotTimeline(shot: Shot): Timeline {
  return {
    clips: [{ shot, start: 0, srcIn: 0, length: shot.duration, transition: { type: "cut", duration: 0, color: "#000000" } }],
    duration: shot.duration,
  };
}

/** Draw one frame of a timeline: a shot, a sequence, or the edit. */
export function renderTimelineFrame(ctx: Ctx, project: ProjectFile, tl: Timeline, frame: number, env: RenderEnv, scale: number) {
  const active = tl.clips.filter((c) => frame >= c.start && frame < c.start + c.length);
  const W = Math.round(project.width * scale), H = Math.round(project.height * scale);
  if (active.length === 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, W, H);
    return;
  }
  const first = active[0];
  renderShotFrame(ctx, { project, shot: first.shot, frame: frame - first.start + first.srcIn, env, scale });
  for (const c of active.slice(1)) {
    // A crossfade: the later clip comes in over the earlier one.
    const t = c.transition.duration > 0 ? (frame - c.start + 1) / (c.transition.duration + 1) : 1;
    const off = env.createCanvas(W, H);
    const octx = context2d(off.getContext("2d"));
    renderShotFrame(octx, { project, shot: c.shot, frame: frame - c.start + c.srcIn, env, scale });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = Math.max(0, Math.min(1, t));
    ctx.drawImage(off, 0, 0);
    ctx.restore();
  }
  // A dip to colour: the frames near the cut fade to the colour and back.
  for (let i = 0; i < tl.clips.length; i++) {
    const c = tl.clips[i];
    if (c.transition.type !== "dip" || c.transition.duration <= 0) continue;
    const half = c.transition.duration / 2;
    const d = Math.abs(frame + 0.5 - c.start);
    if (d < half) {
      const rgba = parseColor(c.transition.color);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1 - d / half;
      ctx.fillStyle = formatColor([rgba[0], rgba[1], rgba[2], 1]);
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }
}

// ---------------------------------------------------------------- boards

/** A board frame scene as a shot, so the renderer can draw it. */
export function sceneShot(frame: BoardFrame): Shot {
  const layers = frame.scene?.layers ?? [];
  return {
    id: `board-frame-${frame.id}`,
    duration: Math.max(1, (frame.scene?.frame ?? 0) + 1, frame.duration ?? 1),
    background: frame.scene?.background ?? "#1b1b1b",
    layers: layers.map((l) => l.id),
    layerMap: Object.fromEntries(layers.map((l) => [l.id, l])),
  };
}

/** A small deterministic value from a string, for colours of authors and the like. */
export function stringHue(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.floor(hashUnit(h) * 360);
}
