/**
 * Drawings on frames. A drawing is a list of shapes in coordinates from 0 to 1
 * of the frame, as in Frame.io. A width is a part of the frame height.
 *
 * The browser draws them over the player, and the server draws them over the
 * frame image that goes to the agent.
 */
import { context2d, type Ctx } from "./canvas.js";

export type Shape =
  | { type: "pen"; points: [number, number][]; color: string; width: number }
  /** A wide stroke that the picture shows through, like a marker. */
  | { type: "highlight"; points: [number, number][]; color: string; width: number }
  | { type: "arrow"; from: [number, number]; to: [number, number]; color: string; width: number }
  | { type: "box"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "ellipse"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "text"; x: number; y: number; text: string; color: string; size: number };

export const SHAPE_TYPES = ["pen", "highlight", "arrow", "box", "ellipse", "text"] as const;

export function isShape(v: unknown): v is Shape {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  if (!(SHAPE_TYPES as readonly unknown[]).includes(s.type)) return false;
  const n = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const pt = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(n);
  switch (s.type) {
    case "pen": case "highlight": return Array.isArray(s.points) && s.points.length > 0 && s.points.length < 5000 && s.points.every(pt);
    case "arrow": return pt(s.from) && pt(s.to);
    case "box": case "ellipse": return n(s.x) && n(s.y) && n(s.w) && n(s.h);
    case "text": return n(s.x) && n(s.y) && typeof s.text === "string" && s.text.length < 500;
  }
  return false;
}

/** Draw shapes on a context that covers a frame of w by h pixels at (ox, oy). A null context is an error. */
export function drawShapes(canvasCtx: Ctx | null, shapes: Shape[], w: number, h: number, ox = 0, oy = 0) {
  const ctx = context2d(canvasCtx);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of shapes) {
    const X = (x: number) => ox + x * w, Y = (y: number) => oy + y * h;
    if (s.type === "text") {
      ctx.font = `bold ${Math.max(10, s.size * h)}px "DejaVu Sans", sans-serif`;
      ctx.textBaseline = "top";
      ctx.lineWidth = Math.max(2, s.size * h * 0.15);
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.strokeText(s.text, X(s.x), Y(s.y));
      ctx.fillStyle = s.color;
      ctx.fillText(s.text, X(s.x), Y(s.y));
      continue;
    }
    ctx.strokeStyle = s.color;
    ctx.lineWidth = Math.max(1.5, s.width * h);
    ctx.globalAlpha = s.type === "highlight" ? 0.35 : 1;
    ctx.beginPath();
    if (s.type === "pen" || s.type === "highlight") {
      s.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(X(x), Y(y)) : ctx.lineTo(X(x), Y(y))));
      if (s.points.length === 1) ctx.lineTo(X(s.points[0][0]) + 0.1, Y(s.points[0][1]));
    } else if (s.type === "arrow") {
      const x0 = X(s.from[0]), y0 = Y(s.from[1]), x1 = X(s.to[0]), y1 = Y(s.to[1]);
      const a = Math.atan2(y1 - y0, x1 - x0), head = Math.max(10, s.width * h * 5);
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.moveTo(x1 - head * Math.cos(a - 0.45), y1 - head * Math.sin(a - 0.45));
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1 - head * Math.cos(a + 0.45), y1 - head * Math.sin(a + 0.45));
    } else if (s.type === "box") {
      ctx.rect(X(s.x), Y(s.y), s.w * w, s.h * h);
    } else if (s.type === "ellipse") {
      ctx.ellipse(X(s.x + s.w / 2), Y(s.y + s.h / 2), Math.abs((s.w * w) / 2), Math.abs((s.h * h) / 2), 0, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** The index of the top shape under point p (0 to 1 of the frame), or -1. For the eraser. */
export function hitShape(shapes: Shape[], p: [number, number], tolerance = 0.012): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    let d = Infinity;
    if (s.type === "pen" || s.type === "highlight") {
      const pts = s.points;
      for (let j = 0; j < pts.length; j++) d = Math.min(d, segDist(p, pts[j], pts[Math.min(pts.length - 1, j + 1)]));
      d -= s.width / 2;
    } else if (s.type === "arrow") d = segDist(p, s.from, s.to);
    else if (s.type === "box" || s.type === "ellipse") {
      // Near the outline, or inside it.
      const inside = p[0] >= s.x && p[0] <= s.x + s.w && p[1] >= s.y && p[1] <= s.y + s.h;
      d = inside ? 0 : Math.min(
        segDist(p, [s.x, s.y], [s.x + s.w, s.y]), segDist(p, [s.x + s.w, s.y], [s.x + s.w, s.y + s.h]),
        segDist(p, [s.x, s.y + s.h], [s.x + s.w, s.y + s.h]), segDist(p, [s.x, s.y], [s.x, s.y + s.h]));
    } else if (s.type === "text") {
      d = p[0] >= s.x && p[0] <= s.x + s.text.length * s.size * 0.6 && p[1] >= s.y && p[1] <= s.y + s.size * 1.2 ? 0 : Infinity;
    }
    if (d <= tolerance) return i;
  }
  return -1;
}
