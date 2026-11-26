/** The cards of a space: which card opens a render. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardOfRender } from "../src/web/space/match.ts";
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
