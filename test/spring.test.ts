/** The spring-loaded tool keys: a tap keeps the tool, a hold gives the old tool back. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOLD_MS, press, release } from "../src/web/spring.ts";

test("a tap turns a tool on, and a tap of the tool that is on turns it off", () => {
  assert.equal(release(press("none", "pen", "s", 0), HOLD_MS - 1), "pen");
  assert.equal(release(press("box", "pen", "s", 0), 10), "pen");
  assert.equal(release(press("pen", "pen", "s", 0), 10), "none");
});

test("a hold gives back the tool from before the hold", () => {
  assert.equal(release(press("none", "pen", "s", 0), HOLD_MS), "none");
  assert.equal(release(press("box", "arrow", "a", 0), 1000), "box");
  assert.equal(release(press("pen", "pen", "s", 0), 1000), "pen");
});

test("a short press that drew is a hold", () => {
  const s = press("none", "box", "R", 0);
  s.used = true;
  assert.equal(release(s, 50), "none");
  assert.equal(s.key, "r");
});
