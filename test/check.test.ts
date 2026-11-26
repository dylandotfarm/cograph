/**
 * The check of an answer of the API against its schema.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as z from "zod/mini";
import { checkAnswer } from "../src/api/check.ts";
import { Item, Ok, ServerEvent, Thread } from "../src/api/types.ts";

const thread = {
  id: "t1", project_id: "p1", title: "", kind: "general", branch: "cograph/t1", worktree: "/w", base: "main",
  status: "idle", state: "active", session_id: null, target: null, model: null, created_by: null,
  created: "2026-01-01", updated: "2026-01-01", auto_rounds: 0, behind: 0, meta: { boardFrame: "b/f1", extra: 1 },
};

test("an answer that matches the schema is its data, without the fields that the schema does not name", () => {
  const r = checkAnswer(Thread, { ...thread, token: "secret" });
  assert.ok(r.ok);
  assert.equal("token" in r.data, false);
  // The meta of a thread keeps each field: the schema of meta is open.
  assert.deepEqual(r.data.meta, { boardFrame: "b/f1", extra: 1 });
});

test("an answer that does not match the schema names the first problem and its path", () => {
  const r = checkAnswer(z.array(Thread), [thread, { ...thread, status: "asleep", title: 3 }]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "at 1.title: expected string (and 1 more)");
  const status = checkAnswer(Thread, { ...thread, status: "asleep" });
  if (!status.ok) assert.equal(status.problem, 'at status: expected "idle" or "starting" or "running" or "done" or "question" or "error"');
  else assert.fail("a status that the schema does not name passed");
  const html = checkAnswer(Ok, "<html>a proxy page</html>");
  assert.equal(html.ok, false);
  if (!html.ok) assert.equal(html.problem, "expected object");
});

test("the kind of an item and the type of an event choose the schema of the rest", () => {
  const base = { id: "i1", thread_id: "t1", seq: 1, author: null, created: "2026-01-01" };
  assert.ok(checkAnswer(Item, { ...base, kind: "assistant", data: { text: "hi" } }).ok);
  assert.equal(checkAnswer(Item, { ...base, kind: "assistant", data: { name: "x" } }).ok, false);
  assert.equal(checkAnswer(Item, { ...base, kind: "unknown", data: {} }).ok, false);
  assert.ok(checkAnswer(ServerEvent, { type: "hello", actor: { kind: "person", name: "dy" } }).ok);
  assert.ok(checkAnswer(ServerEvent, { type: "thread", projectId: "p1", threadId: "t1" }).ok);
  assert.equal(checkAnswer(ServerEvent, { type: "thread", projectId: "p1" }).ok, false);
});
