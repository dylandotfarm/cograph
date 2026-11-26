/**
 * The dot grid behind the cards of a space. Each dot is at a fixed point of
 * the canvas, so a person can see where they are while they pan and zoom.
 */
/** The space between the dots of the grid, in canvas pixels, at zoom 1. */
export const GRID = 24;

/** The color of a dot. */
const DOT = "#2a2633";

/**
 * The space between the dots of the grid, in screen pixels. Far out, the grid
 * skips dots, so that the dots are never closer than GRID / 2 on the screen.
 */
export function gridStep(k: number): number {
  let s = GRID * k;
  while (s < GRID / 2) s *= 2;
  return s;
}

/** One dot of the grid: its position in screen pixels and its opacity. */
export interface Dot {
  x: number;
  y: number;
  a: number;
}

/**
 * The dots of the grid on a screen of w by h pixels, for the pan (vx, vy) and
 * the zoom k. Each dot is at a multiple of the step on the canvas, so a dot
 * that shows at one zoom is at the same canvas point at each other zoom. When
 * the grid is about to skip a dot, that dot fades out, so no dot pops.
 */
export function gridDots(vx: number, vy: number, k: number, w: number, h: number): Dot[] {
  const s = gridStep(k);
  // The step on the canvas is GRID times a power of 2, so a dot with even indices is also on the next, wider grid.
  // A dot that only this grid has is clear at s = GRID and gone at s = GRID / 2.
  const fade = Math.max(0, Math.min(1, (s - GRID / 2) / (GRID / 2)));
  const i0 = Math.ceil(-vx / s), i1 = Math.floor((w - vx) / s);
  const j0 = Math.ceil(-vy / s), j1 = Math.floor((h - vy) / s);
  const dots: Dot[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const a = i % 2 === 0 && j % 2 === 0 ? 1 : fade;
      if (a > 0) dots.push({ x: vx + i * s, y: vy + j * s, a });
    }
  }
  return dots;
}

/** Draw the grid on a canvas that covers the stage. dpr is the device pixel ratio. */
export function paintGrid(canvas: HTMLCanvasElement, vx: number, vy: number, k: number, dpr: number) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const x = canvas.getContext("2d");
  if (!x) return;
  x.clearRect(0, 0, W, H);
  x.fillStyle = DOT;
  for (const d of gridDots(vx, vy, k, w, h)) {
    x.globalAlpha = d.a;
    x.beginPath();
    x.arc(d.x * dpr, d.y * dpr, 1.2 * dpr, 0, Math.PI * 2);
    x.fill();
  }
  x.globalAlpha = 1;
}
