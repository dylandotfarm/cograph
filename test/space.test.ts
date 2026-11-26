/** The cards of a space: which card opens a render. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardOfRender } from "../src/web/space/match.ts";
import { GRID, gridStep } from "../src/web/space/grid.ts";
import type { SpaceCard } from "../src/api/types.ts";

const card = (id: string, render?: { id: string; target: string }): SpaceCard =>
  ({ id, kind: render ? "render" : "text", ref: render?.id ?? null, render: render ?? null } as unknown as SpaceCard);

test("a render opens in its own card, and an older version or a draft in the card of its target", () => {
  const items = [card("note"), card("eel", { id: "v2", target: "shot:eel-bike" }), card("fox", { id: "f1", target: "shot:fox" })];
  assert.equal(cardOfRender(items, { id: "v2", target: "shot:eel-bike" })?.id, "eel");
  assert.equal(cardOfRender(items, { id: "v1", target: "shot:eel-bike" })?.id, "eel");
  assert.equal(cardOfRender(items, { id: "draft", target: "shot:eel-bike" })?.id, "eel");
  assert.equal(cardOfRender(items, { id: "x", target: "shot:owl" }), null);
});

test("the dots of the grid scale with the zoom, and far out the grid skips dots", () => {
  assert.equal(gridStep(1), GRID);
  assert.equal(gridStep(2), GRID * 2);
  assert.equal(gridStep(0.5), GRID / 2);
  // At zoom 0.25 each dot is 6 screen pixels from the next, so the grid shows every second dot.
  assert.equal(gridStep(0.25), GRID / 2);
  for (const k of [0.1, 0.13, 0.3, 0.7, 3]) assert.ok(gridStep(k) >= GRID / 2, `zoom ${k}`);
});
