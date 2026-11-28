/**
 * The color tokens of the client, for code that draws on a canvas. CSS reads
 * the tokens itself; a canvas needs the value. A theme of an extension
 * changes the tokens, so read them at each draw, not once.
 */
let cache: CSSStyleDeclaration | null = null;
let stamp = 0;

/** Forget the values: the theme changed. */
export function themeChanged() {
  cache = null;
  stamp++;
}

/** A number that changes when the theme changes, for code that caches a drawing. */
export function themeStamp(): number {
  return stamp;
}

/** The value of a token, for example tok("--text"). */
export function tok(name: string): string {
  cache ??= getComputedStyle(document.documentElement);
  return cache.getPropertyValue(name).trim() || "#888";
}
