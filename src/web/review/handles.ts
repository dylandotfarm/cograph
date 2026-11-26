/** The handles of the work area on the timeline. */

/** The distance in CSS pixels at which the pointer takes a handle of the work area. */
const GRAB = 7;

/**
 * The handle of the work area near the pointer, if any. When both handles are
 * near, the pointer takes the nearer one: left of the middle is the in handle.
 */
export function handleAt(x: number, width: number, frames: number, workIn: number, workOut: number): "in" | "out" | null {
  if (!frames || !width) return null;
  const xin = (workIn / frames) * width, xout = ((workOut + 1) / frames) * width;
  if (Math.min(Math.abs(x - xin), Math.abs(x - xout)) > GRAB) return null;
  return x < (xin + xout) / 2 ? "in" : "out";
}
