/**
 * The dot grid behind the cards of a space.
 */
/** The space between the dots of the grid, in canvas pixels, at zoom 1. */
export const GRID = 24;

/**
 * The space between the dots of the grid, in screen pixels. Far out, the grid
 * skips dots, so that the dots are never closer than GRID / 2 on the screen.
 */
export function gridStep(k: number): number {
  let s = GRID * k;
  while (s < GRID / 2) s *= 2;
  return s;
}
