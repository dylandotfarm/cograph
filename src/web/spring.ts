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
