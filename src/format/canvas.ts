/**
 * The part of the 2D canvas API that the renderer and the drawings use.
 *
 * The browser and @napi-rs/canvas both have this API, but their types are
 * different, and the server compiles with no DOM types. This interface names
 * only what the code calls, so a context of each kind fits it.
 */

export interface GradientLike {
  addColorStop(offset: number, color: string): void;
}

/**
 * An image or a canvas to draw. The browser and @napi-rs/canvas each take
 * their own image types, and each one checks the image when it draws.
 */
export type ImageLike = object;

export interface Ctx {
  // A gradient or a pattern of the canvas library is an object.
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  lineCap: "butt" | "round" | "square";
  lineJoin: "miter" | "round" | "bevel";
  font: string;
  textAlign: "left" | "right" | "center" | "start" | "end";
  textBaseline: "top" | "hanging" | "middle" | "alphabetic" | "ideographic" | "bottom";
  globalAlpha: number;
  globalCompositeOperation: string;
  filter: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  /** An old browser does not have it. */
  roundRect?(x: number, y: number, w: number, h: number, radius: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  setLineDash?(segments: number[]): void;
  drawImage(image: ImageLike, dx: number, dy: number): void;
  drawImage(image: ImageLike, dx: number, dy: number, dw: number, dh: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): GradientLike;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): GradientLike;
}

/** A canvas. In the browser, getContext gives null when the canvas has no 2D context. */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d"): Ctx | null;
}

/** The context, or an error. Use it on a context from the browser, which can be null. */
export function context2d(ctx: Ctx | null): Ctx {
  if (!ctx) throw new Error("the canvas has no 2D context");
  return ctx;
}
