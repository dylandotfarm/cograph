/** The spring-loaded tool keys: a tap keeps the tool, a hold gives the old tool back. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOLD_MS, SpringKeys, press, release } from "../src/web/spring.ts";
import type { Tool } from "../src/web/draw.ts";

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

/** A SpringKeys on a tool in a variable. */
function keys(start: Tool = "none") {
  const st = { tool: start };
  return { st, k: new SpringKeys(() => st.tool, (t) => { st.tool = t; }) };
}

test("a lost keyup does not stop the next tool key", () => {
  const { st, k } = keys("box");
  k.down("text", "t", 0);
  // The keyup of t goes to a prompt, so k.up("t") never comes.
  k.down("pen", "s", 1000);
  assert.equal(st.tool, "pen");
  k.up("s", 1010);
  assert.equal(st.tool, "pen");
  assert.equal(k.held, false);
});

test("a hold that the text prompt ends gives the old tool back", () => {
  const { st, k } = keys("box");
  k.down("text", "t", 0);
  k.used();
  k.end(20);
  assert.equal(st.tool, "box");
  k.up("t", 2000);
  assert.equal(st.tool, "box");
});

test("only the key that is down ends the hold, and a drop keeps the tool", () => {
  const { st, k } = keys();
  k.down("arrow", "a", 0);
  k.up("s", 1000);
  assert.equal(st.tool, "arrow");
  k.drop();
  st.tool = "none";
  k.up("a", 1000);
  assert.equal(st.tool, "none");
});
