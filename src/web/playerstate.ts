/**
 * The player of the review tab, as the composer reads it. The built-in @
 * references (`@playhead`, `@workarea` and the others) read this when a
 * message goes.
 */
import type { PlayerState } from "../api/refs.js";

let source: (() => PlayerState | null) | null = null;

/** The review tab gives the function that reads its player. The return value removes it. */
export function setPlayerSource(f: () => PlayerState | null): () => void {
  source = f;
  return () => { if (source === f) source = null; };
}

/** The state of the open player, or null when no render is open. */
export function playerState(): PlayerState | null {
  return source?.() ?? null;
}
