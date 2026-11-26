/**
 * The spring-loaded tool keys. A tap of a tool key turns the tool on, and a
 * second tap turns it off. A hold turns the tool on until the key comes up,
 * and then the tool from before the hold comes back.
 */
import type { Tool } from "./draw.js";

/** A press that is longer than this is a hold, in milliseconds. */
export const HOLD_MS = 250;

/** One tool key that is down. `used` is true when the pointer drew during the press. */
export type Spring = { key: string; tool: Tool; prev: Tool; at: number; used: boolean };

/** The key goes down. While the key is down, the tool is `tool`. */
export function press(prev: Tool, tool: Tool, key: string, now: number): Spring {
  return { key: key.toLowerCase(), tool, prev, at: now, used: false };
}

/** The key comes up at `now`. Returns the tool for after the release. */
export function release(s: Spring, now: number): Tool {
  if (s.used || now - s.at >= HOLD_MS) return s.prev;
  return s.prev === s.tool ? "none" : s.tool;
}

/**
 * The state of the tool keys of one drawing. `get` reads the tool that is on, and `set` changes it.
 * A press of a tool key ends the hold before it, so a lost keyup never leaves a key that does nothing.
 */
export class SpringKeys {
  private s: Spring | null = null;

  constructor(private get: () => Tool, private set: (t: Tool) => void) {}

  /** True while a tool key is down. */
  get held(): boolean {
    return this.s !== null;
  }

  /** A tool key goes down. A repeat of a key that is down does nothing. */
  down(tool: Tool, key: string, now: number) {
    this.end(now);
    this.s = press(this.get(), tool, key, now);
    this.set(tool);
  }

  /** A key comes up. Only the key that is down ends the hold. */
  up(key: string, now: number) {
    if (this.s && key.toLowerCase() === this.s.key) this.end(now);
  }

  /** The pointer drew while the key is down. */
  used() {
    if (this.s) this.s.used = true;
  }

  /** End the hold now, as if the key came up. */
  end(now: number) {
    const s = this.s;
    if (!s) return;
    this.s = null;
    this.set(release(s, now));
  }

  /** Forget the hold, and keep the tool that is on now. */
  drop() {
    this.s = null;
  }
}
