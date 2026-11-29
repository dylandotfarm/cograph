/**
 * The turns of the chat of a project agent: how its messages fold.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectReply, projectTurns } from "../src/api/projectturns.ts";
import type { ProjectMessage } from "../src/api/types.ts";

let seq = 0;
const msg = (kind: ProjectMessage["kind"], data: ProjectMessage["data"] = {}): ProjectMessage =>
  ({ seq: ++seq, project_id: "p", kind, author: kind === "user" ? "dylan" : null, data, created: new Date(2026, 10, 28).toISOString() });

test("a turn folds its tool calls, and its reply is the last words of the agent", () => {
  const u = msg("user", { text: "what waits in the merge queue?" });
  const t1 = msg("tool", { name: "merge_queue", summary: "{}" });
  const a1 = msg("assistant", { text: "I look at the queue." });
  const t2 = msg("tool", { name: "list_threads", summary: "{}" });
  const a2 = msg("assistant", { text: "Two branches wait." });
  const end = msg("result", { ok: true, durationMs: 4000 });
  const [t] = projectTurns([u, t1, a1, t2, a2, end]);
  assert.equal(t.start, u);
  assert.deepEqual(t.body, [t1, a1, t2, a2]);
  assert.equal(t.end, end);
  assert.equal(t.done, true);
  assert.equal(projectReply(t), a2);
});

test("a message that comes during a turn starts its turn after the result", () => {
  const u1 = msg("user"), tool = msg("tool"), u2 = msg("user"), a1 = msg("assistant"), r1 = msg("result", { ok: true }), a2 = msg("assistant");
  const turns = projectTurns([u1, tool, u2, a1, r1, a2]);
  assert.deepEqual(turns.map((t) => t.start), [u1, u2]);
  assert.deepEqual(turns[0].body, [tool, a1]);
  assert.deepEqual(turns[1].body, [a2]);
  assert.equal(turns[1].done, false);
});

test("an error ends a turn, and a chat from before the results ends each turn at the next message", () => {
  const u1 = msg("user"), e = msg("error", { text: "the turn stopped" }), u2 = msg("user"), a = msg("assistant");
  const turns = projectTurns([u1, e, u2, a]);
  assert.equal(turns[0].end, e);
  const old = projectTurns([msg("user"), msg("assistant"), msg("user"), msg("tool")]);
  assert.deepEqual(old.map((t) => t.done), [true, false]);
});

test("a row goes to the message that it names, when a turn before it ended with no result", () => {
  // An old turn that the server stopped: it has no result, and the message after it waited in a queue that went.
  const old = msg("user", { text: "check the queue" }), lost = msg("user", { text: "i installed codex" });
  const clean = msg("user", { text: "can we clean up the unused assets?" });
  const a1 = msg("assistant", { text: "Should I remove all 282?", of: clean.seq }), r1 = msg("result", { ok: true, of: clean.seq });
  const ping = msg("user", { text: "ping" }), yes = msg("user", { text: "yes" });
  const a2 = msg("assistant", { text: "Here.", of: ping.seq }), r2 = msg("result", { ok: true, of: ping.seq });
  const tool = msg("tool", { name: "Bash", of: yes.seq });
  const turns = projectTurns([old, msg("assistant"), msg("result", { ok: true }), lost, clean, a1, r1, ping, a2, r2, yes, tool]);
  const of = (m: ProjectMessage) => turns.find((t) => t.start === m)!;
  assert.deepEqual(turns.map((t) => t.start), [old, lost, clean, ping, yes]);
  assert.equal(projectReply(of(clean)), a1);
  assert.equal(projectReply(of(ping)), a2);
  assert.deepEqual(of(yes).body, [tool]);
  assert.equal(of(yes).done, false, "the turn of the last message runs");
});

test("a message with no rows before a turn that started got no answer, and does not run", () => {
  const lost = msg("user"), next = msg("user"), a = msg("assistant", { text: "on it", of: next.seq });
  const turns = projectTurns([lost, next, a]);
  assert.deepEqual(turns.map((t) => [t.start, t.done]), [[lost, true], [next, false]]);
});
