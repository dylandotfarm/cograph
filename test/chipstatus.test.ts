import { test } from "node:test";
import assert from "node:assert/strict";
import { canSettle, chipLine, cornerOf, gigabytes, projectSummary, rolesLine } from "../src/web/chipstatus.ts";

test("the status corner of a thread chip", () => {
  assert.equal(cornerOf({ status: "running", state: "active" }), "working");
  assert.equal(cornerOf({ status: "running", state: "approved" }), "working");
  assert.equal(cornerOf({ status: "done", state: "active" }), "done");
  assert.equal(cornerOf({ status: "question", state: "active" }), "question");
  assert.equal(cornerOf({ status: "error", state: "active" }), "error");
  assert.equal(cornerOf({ status: "done", state: "approved" }), "settling");
  assert.equal(cornerOf({ status: "idle", state: "active" }), "idle");
  assert.equal(cornerOf({ status: "done", state: "merged" }), "idle");
});

test("only an active thread has a settle button", () => {
  assert.equal(canSettle({ state: "active" }), true);
  for (const state of ["approved", "merged", "archived"] as const) assert.equal(canSettle({ state }), false);
});

test("the second line of a chip is the target or the kind, and the age", () => {
  assert.equal(chipLine({ target: "shot:eel-bike", kind: "shot" }, "4m"), "shot:eel-bike · 4m");
  assert.equal(chipLine({ target: null, kind: "sound" }, "12m"), "sound · 12m");
});

test("a folded project counts its threads, and the threads that work or wait", () => {
  assert.equal(projectSummary([
    { status: "running", state: "active" }, { status: "done", state: "active" }, { status: "idle", state: "approved" },
    { status: "idle", state: "merged" },
  ]), "◐ 1 · 3 threads");
  assert.equal(projectSummary([{ status: "question", state: "active" }]), "? 1 · 1 thread");
  assert.equal(projectSummary([]), "0 threads");
});

test("the title of a machine row names each role, and a size reads as GB", () => {
  const roles = [{ role: "server" as const, online: true, seen: null, names: [] }, { role: "client" as const, online: false, seen: null, names: ["dylan"] }];
  assert.equal(rolesLine({ roles }), "server, client (offline)");
  assert.equal(gigabytes(64e9), "64 GB");
  assert.equal(gigabytes(8.5e9), "8.5 GB");
});
