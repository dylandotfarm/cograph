import { test } from "node:test";
import assert from "node:assert/strict";
import { mainStatus } from "../src/web/mainstatus.ts";
import type { Render } from "../src/api/types.ts";

const render = (status: string, progress = 0) => ({ status, progress }) as unknown as Render;

test("the main bar offers a render when the target has no render", () => {
  assert.deepEqual(mainStatus({ target: "shot:a", current: null, approved: null }), { kind: "none" });
});

test("the main bar offers a sync when main moved after the approved render", () => {
  assert.deepEqual(mainStatus({ target: "shot:a", current: null, approved: render("done") }), { kind: "stale" });
});

test("the main bar shows nothing when the render of main is done", () => {
  assert.deepEqual(mainStatus({ target: "shot:a", current: render("done"), approved: render("done") }), { kind: "ok" });
});

test("the main bar shows the progress of a render of main", () => {
  assert.deepEqual(mainStatus({ target: "shot:a", current: render("running", 0.42), approved: render("done") }), { kind: "busy", text: "rendering main: running 42%" });
});
