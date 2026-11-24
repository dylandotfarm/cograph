/**
 * Drawings on frames. A drawing is a list of shapes in coordinates from 0 to 1
 * of the frame, as in Frame.io. A width is a part of the frame height.
 *
 * The browser draws them over the player, and the server draws them over the
 * frame image that goes to the agent.
 */
export type Shape =
  | { type: "pen"; points: [number, number][]; color: string; width: number }
  | { type: "arrow"; from: [number, number]; to: [number, number]; color: string; width: number }
  | { type: "box"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "ellipse"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "text"; x: number; y: number; text: string; color: string; size: number };

export const SHAPE_TYPES = ["pen", "arrow", "box", "ellipse", "text"] as const;

export function isShape(s: any): s is Shape {
  if (!s || typeof s !== "object" || !SHAPE_TYPES.includes(s.type)) return false;
  const n = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const pt = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(n);
  switch (s.type) {
    case "pen": return Array.isArray(s.points) && s.points.length > 0 && s.points.length < 5000 && s.points.every(pt);
    case "arrow": return pt(s.from) && pt(s.to);
    case "box": case "ellipse": return n(s.x) && n(s.y) && n(s.w) && n(s.h);
    case "text": return n(s.x) && n(s.y) && typeof s.text === "string" && s.text.length < 500;
  }
  return false;
}

/** Draw shapes on a context that covers a frame of w by h pixels at (ox, oy). */
export function drawShapes(ctx: any, shapes: Shape[], w: number, h: number, ox = 0, oy = 0) {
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
    ctx.beginPath();
    if (s.type === "pen") {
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
  }
  ctx.restore();
}
