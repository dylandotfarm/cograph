/** The cards of a space: which card opens a render. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardOfRender } from "../src/web/space/match.ts";
import { GRID, gridDots, gridStep } from "../src/web/space/grid.ts";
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

test("each dot of the grid stays at one point of the canvas at each zoom", () => {
  // Zoom in and out about the screen point (300, 200), as the wheel does.
  const mx = 300, my = 200;
  let vx = 17, vy = -41, k = 0.1;
  while (k < 3) {
    const k2 = k * 1.07;
    vx = mx - ((mx - vx) * k2) / k;
    vy = my - ((my - vy) * k2) / k;
    k = k2;
    const dots = gridDots(vx, vy, k, 800, 600);
    assert.ok(dots.length > 0, `zoom ${k}`);
    for (const d of dots) {
      // The canvas point of the dot is a whole number of grid steps.
      const cx = (d.x - vx) / k / GRID, cy = (d.y - vy) / k / GRID;
      assert.ok(Math.abs(cx - Math.round(cx)) < 1e-6 && Math.abs(cy - Math.round(cy)) < 1e-6, `zoom ${k}: dot at ${cx}, ${cy}`);
    }
  }
});

test("a dot that the grid is about to skip fades out, and a dot of the wider grid stays clear", () => {
  const near = gridDots(0, 0, 0.51, 100, 100);
  assert.ok(near.some((d) => d.a < 0.1), "the dots between fade out");
  assert.ok(near.filter((d) => d.a === 1).every((d) => Math.round(d.x / (GRID * 0.51)) % 2 === 0));
  assert.ok(gridDots(0, 0, 1, 100, 100).every((d) => d.a === 1));
});
