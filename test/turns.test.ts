/**
 * The turns of the chat: how items fold into turns and groups, and what the
 * small model reads and answers.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsOf, turnsOf, outputsOf, replyOf, outputTitle, groupTurns, runningTurn, importsLabel, type Turn, type Group, type Imports } from "../src/api/turns.ts";
import { Agents, preamble } from "../src/server/agent.ts";
import { turnDigest, parseAnswer, importsDigest } from "../src/server/summary.ts";
import { importReason, parseImportReason } from "../src/api/imports.ts";
import type { Item } from "../src/api/types.ts";

let seq = 0;
const base = (id: string, author: string | null) => ({ id, thread_id: "t", seq: ++seq, author, created: new Date(2026, 10, 26, 10, 0, seq).toISOString() });
const user = (id: string, author = "dylan", authorKind: "person" | "agent" = "person"): Item =>
  ({ ...base(id, author), kind: "user", data: { text: `message ${id}`, chips: [], authorKind, queued: false, images: [] } });
const say = (id: string, text: string, parent?: string): Item => ({ ...base(id, "agent"), kind: "assistant", data: { text, parent } });
const tool = (id: string, name = "Bash", parent?: string): Item => ({ ...base(id, "agent"), kind: "tool", data: { name, summary: `run ${id}`, status: "done", parent } });
const result = (id: string, extra: Record<string, unknown> = {}): Item => ({ ...base(id, null), kind: "result", data: { ok: true, ...extra } });
const space = (id: string, card: string, title?: string): Item =>
  ({ ...base(id, "agent:1"), kind: "event", data: { text: `the agent put the file "${title ?? card}" in the space`, event: "space", itemId: card, title } });
const event = (id: string, text: string): Item => ({ ...base(id, "cograph"), kind: "event", data: { text } });

test("a turn runs from a message to its result, and a loose event stays outside", () => {
  const rows = turnsOf([event("e0", "dylan started the thread"), user("u1"), tool("a"), say("s", "done."), result("r1"), event("e1", "dylan approved v1")]);
  assert.deepEqual(rows.map((r) => r.kind), ["item", "turn", "item"]);
  const t = rows[1] as Turn;
  assert.equal(t.start?.id, "u1");
  assert.deepEqual(t.body.map((i) => i.id), ["a", "s"]);
  assert.equal(t.end?.id, "r1");
  assert.equal(replyOf(t)?.id, "s");
});

test("a message that arrives during a turn starts the next turn, after the result", () => {
  const rows = turnsOf([user("u1"), tool("a"), user("u2"), tool("b"), result("r1"), tool("c"), result("r2"), user("u3")]);
  const turns = rows as Turn[];
  assert.deepEqual(turns.map((t) => t.start?.id), ["u1", "u2", "u3"]);
  assert.deepEqual(turns[0].body.map((i) => i.id), ["a", "b"]);
  assert.deepEqual(turns[1].body.map((i) => i.id), ["c"]);
  // The last message still waits: it has no body and no end.
  assert.equal(turns[2].end, null);
});

test("an error of the session ends a turn, and an error of the reviewer does not", () => {
  const reviewerError: Item = { ...base("x", "reviewer"), kind: "error", data: { text: "the reviewer agent failed" } };
  const sessionError: Item = { ...base("y", null), kind: "error", data: { text: "the agent session ended" } };
  const [t] = turnsOf([user("u1"), reviewerError, sessionError]) as Turn[];
  assert.deepEqual(t.body.map((i) => i.id), ["x"]);
  assert.equal(t.end?.id, "y");
});

test("the turns that agents start after a person's turn fold into one group", () => {
  const rows = rowsOf([
    user("u1"), tool("a"), result("r1"),
    event("v", "the reviewer agent is reviewing v1"),
    user("u2", "cograph"), tool("b"), result("r2"),
    event("after", "the merge queue merged the branch"),
    user("u3"), tool("c"), result("r3"),
  ]);
  assert.deepEqual(rows.map((r) => r.kind), ["group", "item", "turn"]);
  const g = rows[0] as Group;
  assert.equal(g.key, "group-u1");
  assert.deepEqual(groupTurns(g).map((t) => t.key), ["u1", "u2"]);
  // The event between the two turns is in the group; the event after the last turn is not.
  assert.deepEqual(g.rows.map((r) => r.key), ["u1", "v", "u2"]);
  assert.equal(rows[1].key, "after");
});

test("a person's turn alone is not a group", () => {
  assert.deepEqual(rowsOf([user("u1"), result("r1"), user("u2"), result("r2")]).map((r) => r.kind), ["turn", "turn"]);
});

test("the outputs of a turn are the cards that its agent put in the space", () => {
  const [t] = turnsOf([user("u1"), space("o1", "card1", "logo v2.png"), event("e", "agent delivered the artifact a.psd"), result("r1")]) as Turn[];
  assert.deepEqual(outputsOf(t).map((i) => i.id), ["o1"]);
  assert.equal(outputTitle(t.body[0]), "logo v2.png");
  // An old event has no title field: the title comes from its text.
  const old: Item = { ...base("o2", "agent"), kind: "event", data: { text: 'the agent put the file "old.png" in the space', event: "space", itemId: "c2" } };
  assert.equal(outputTitle(old), "old.png");
});

test("the digest names each output, and a long turn loses its middle but not its outputs", () => {
  const items: Item[] = [user("u1")];
  for (let i = 0; i < 1000; i++) items.push(tool(`t${i}`));
  items.splice(500, 0, space("o1", "card1", "the middle card"));
  items.push(say("s", "All done."), result("r1"));
  const [t] = turnsOf(items) as Turn[];
  const d = turnDigest(t);
  assert.equal(d.outputs.length, 1);
  assert.match(d.text, /\[O1\] put "the middle card" in the space/);
  assert.match(d.text, /^Request from dylan: message u1/);
  assert.match(d.text, /steps left out/);
  assert.match(d.text, /said: All done\./);
  assert.ok(d.text.length <= 12100, `the digest has ${d.text.length} characters`);
});

test("the digest marks the work of a subagent", () => {
  const [t] = turnsOf([user("u1"), tool("task", "Task"), tool("sub", "Read", "task"), say("ss", "found it", "task"), result("r1")]) as Turn[];
  const d = turnDigest(t);
  assert.match(d.text, /- {3}subagent Read: run sub/);
  assert.match(d.text, /subagent said: found it/);
  // The words of a subagent are not the reply of the turn.
  assert.equal(replyOf(t), null);
});

test("the answer of the model is read from the JSON object in it", () => {
  assert.deepEqual(parseAnswer('Sure:\n{"turn": "Rendered 100 frames.", "outputs": ["agent\'s rework of the logo"]}'),
    { turn: "Rendered 100 frames", outputs: ["agent's rework of the logo"] });
  assert.deepEqual(parseAnswer('{"turn": "fixed the title"}'), { turn: "fixed the title", outputs: [] });
  assert.equal(parseAnswer("no json here"), null);
  assert.equal(parseAnswer('{"turn": ""}'), null);
  assert.equal(parseAnswer('{"outputs": []}'), null);
});

test("the turn that runs is open, and a message that waits behind it is not", () => {
  const rows = rowsOf([user("u1"), result("r1"), user("u2"), tool("a"), user("u3")]);
  // The waiting message is the last row, but the turn of u2 is the one that runs.
  assert.equal(rows[rows.length - 1].key, "u3");
  assert.equal(runningTurn(rows)?.key, "u2");
  assert.equal(runningTurn(rowsOf([user("u1"), result("r1")])), null);
});

test("a stop during a turn ends the turn, so the next message starts a turn of its own", async () => {
  const added: { kind: string; data: unknown }[] = [];
  const app = { db: { all: () => [], run: () => {} }, addItem: (_t: string, kind: string, _a: unknown, data: unknown) => { added.push({ kind, data }); return { id: "x" }; } };
  const agents = new Agents(app as never);
  // A session with a turn that runs, as Agents makes it.
  const session = (agents as unknown as { session(id: string): { busy: boolean } }).session("t1");
  session.busy = true;
  await agents.stop("t1");
  assert.deepEqual(added, [{ kind: "result", data: { ok: false, error: "stopped" } }]);
  // An idle session ends no turn when it stops.
  (agents as unknown as { session(id: string): unknown }).session("t2");
  await agents.stop("t2");
  assert.equal(added.length, 1);
});

const imported = (id: string, path: string, author = "dylan"): Item =>
  ({ ...base(id, author), kind: "change", data: { kind: "import", reason: importReason(author, path.split("/").pop() ?? "", path), files: ["assets.json"] } } as unknown as Item);

test("files that one person adds one after the other fold into one row", () => {
  const rows = rowsOf([
    imported("i1", "assets/images/a.png"), imported("i2", "assets/images/b.png"), imported("i3", "assets/images/c.png"),
    imported("j1", "assets/files/notes.txt", "sam"),
    user("u1"), result("r1"),
    imported("k1", "assets/images/d.png"), imported("k2", "assets/files/e.txt"),
  ]);
  assert.deepEqual(rows.map((r) => r.kind), ["imports", "item", "turn", "imports"]);
  assert.equal(importsLabel(rows[0] as Imports), "dylan added 3 files to assets/images");
  assert.deepEqual((rows[0] as Imports).items.map((i) => i.id), ["i1", "i2", "i3"]);
  // One import alone stays a row of its own.
  assert.equal(rows[1].kind === "item" && rows[1].item.id, "j1");
  // Files in more than one folder name no folder.
  assert.equal(importsLabel(rows[3] as Imports), "dylan added 2 files to the project");
});

test("the small model reads the files of a row of imports, and its line replaces the count", () => {
  const items = [imported("m1", "assets/images/board1.png"), imported("m2", "assets/images/board2.png"), imported("m3", "assets/video/ref.mp4")];
  const r = rowsOf(items)[0] as Imports;
  assert.equal(importsDigest(r), "Plain line: added 3 files to the project\n\n- board1.png → assets/images/board1.png\n- board2.png → assets/images/board2.png\n- ref.mp4 → assets/video/ref.mp4");
  assert.equal(importsLabel(r), "dylan added 3 files to the project");
  (items[2].data as { runSummary?: string; runSize?: number }).runSummary = "added 2 storyboard frames and a reference video";
  (items[2].data as { runSize?: number }).runSize = 3;
  assert.equal(importsLabel(r), "dylan added 2 storyboard frames and a reference video");
  // One more import makes a longer run: the line of the shorter run no longer fits it.
  const longer = rowsOf([...items, imported("m4", "assets/images/board3.png")])[0] as Imports;
  assert.equal(importsLabel(longer), "dylan added 4 files to the project");
});

test("a file name with spaces keeps its folder in the line of the imports", () => {
  const shot = (id: string, n: number) => imported(id, `assets/images/Screenshot 2026-11-26 at 10.0${n}.00.png`);
  const r = rowsOf([shot("s1", 1), shot("s2", 2)])[0] as Imports;
  assert.equal(importsLabel(r), "dylan added 2 files to assets/images");
  assert.match(importsDigest(r), /- Screenshot 2026-11-26 at 10\.01\.00\.png → assets\/images\/Screenshot 2026-11-26 at 10\.01\.00\.png/);
  assert.deepEqual(parseImportReason(importReason("dylan", "a b.png", "assets/images/a b.png")), { name: "a b.png", path: "assets/images/a b.png" });
  // A line of the model that does not start with "added" is not used.
  Object.assign(r.items[1].data, { runSummary: "storyboard screenshots", runSize: 2 });
  assert.equal(importsLabel(r), "dylan added 2 files to assets/images");
});

test("the preamble tells the agent that a person reads only its last message", () => {
  const thread = { id: "abcdef0123", title: "Logo sting", kind: "shot", branch: "shot/logo" } as Parameters<typeof preamble>[0];
  const text = preamble(thread);
  assert.match(text, /shows only your last message/);
  assert.match(text, /Make the last message complete/);
});

test("a message that the agent read during a turn stays in that turn, and the digest names it", () => {
  const folded: Item = { ...user("u2"), data: { text: "the lantern is on the wrong side", chips: [], authorKind: "person", queued: false, folded: true, images: [] } } as Item;
  const rows = turnsOf([user("u1"), tool("a"), folded, tool("b"), say("s", "moved the lantern."), result("r1")]);
  assert.equal(rows.length, 1);
  const t = rows[0] as Turn;
  assert.deepEqual(t.body.map((i) => i.id), ["a", "u2", "b", "s"]);
  assert.equal(replyOf(t)?.id, "s");
  assert.match(turnDigest(t).text, /dylan wrote during the turn: the lantern is on the wrong side/);
});

/** A session of Agents with a stand-in for the CLI: the test gives it the frames of the CLI. */
function standInSession() {
  const updates: { id: string; data: Record<string, unknown> }[] = [];
  const statuses: string[] = [];
  let n = 0;
  const app = {
    config: { agents: false },
    db: { all: () => [], run: () => {}, raw: { isOpen: false } },
    asked: new Set<string>(),
    thread: () => ({ id: "t1", project_id: "p1", worktree: "/tmp" }),
    addItem: (_t: string, kind: string) => ({ id: `${kind}-${++n}` }),
    updateItem: (id: string, data: Record<string, unknown>) => updates.push({ id, data }),
    updateThread: (_t: string, d: { status?: string }) => { if (d.status) statuses.push(d.status); },
  };
  const agents = new Agents(app as never);
  const session = (agents as unknown as { session(id: string): Record<string, unknown> }).session("t1");
  const inbox = { items: [] as { uuid: string }[], wake: null, closed: false };
  // A query that runs already, so the session does not start the CLI.
  session.q = { close() {}, interrupt: async () => {} };
  session.inbox = inbox;
  const handle = (m: unknown) => (session.handle as (m: unknown) => void).call(session, m);
  return { agents, session, inbox, handle, updates, statuses, app };
}

test("a message during a turn goes to the CLI at once, and joins the turn when the CLI starts it", () => {
  const { agents, session, inbox, handle, updates, statuses, app } = standInSession();
  const thread = app.thread() as never;
  agents.send(thread, "build the shot", { kind: "person", name: "dylan" });
  assert.equal(inbox.items.length, 1);
  handle({ type: "command_lifecycle", command_uuid: inbox.items[0].uuid, state: "started" });
  // The first message starts the turn. It was never queued, so nothing changes.
  assert.deepEqual(updates, []);
  agents.send(thread, "the lantern is on the wrong side", { kind: "person", name: "dylan" });
  // It goes to the CLI while the turn runs, not after it.
  assert.equal(inbox.items.length, 2);
  assert.equal(agents.queueLength("t1"), 1);
  handle({ type: "command_lifecycle", command_uuid: inbox.items[1].uuid, state: "started" });
  assert.deepEqual(updates, [{ id: "user-2", data: { queued: false, folded: true } }]);
  assert.equal(agents.queueLength("t1"), 0);
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1, user_message_uuids: inbox.items.map((m) => m.uuid) });
  assert.equal(session.busy, false);
  assert.deepEqual(statuses, ["running", "done"]);
});

test("a message after the last tool call starts the next turn, and the agent still works", () => {
  const { agents, session, inbox, handle, updates, statuses, app } = standInSession();
  const thread = app.thread() as never;
  agents.send(thread, "build the shot", { kind: "person", name: "dylan" });
  handle({ type: "command_lifecycle", command_uuid: inbox.items[0].uuid, state: "started" });
  agents.send(thread, "and make it blue", { kind: "person", name: "dylan" });
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1, user_message_uuids: [inbox.items[0].uuid] });
  assert.equal(session.busy, true);
  assert.deepEqual(statuses, ["running"]);
  handle({ type: "command_lifecycle", command_uuid: inbox.items[1].uuid, state: "started" });
  // It starts a turn of its own, so it is not folded.
  assert.deepEqual(updates, [{ id: "user-2", data: { queued: false } }]);
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1, user_message_uuids: [inbox.items[1].uuid] });
  assert.equal(session.busy, false);
  assert.deepEqual(statuses, ["running", "done"]);
});

test("an older CLI that tells nothing about the messages answers one message in each turn", () => {
  const { agents, session, handle, app, updates } = standInSession();
  const thread = app.thread() as never;
  agents.send(thread, "one", { kind: "person", name: "dylan" });
  // The message that the turn answers does not wait, so a wait of the agent goes on.
  assert.equal(agents.queueLength("t1"), 0);
  agents.send(thread, "two", { kind: "person", name: "dylan" });
  assert.equal(agents.queueLength("t1"), 1);
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1 });
  assert.equal(session.busy, true);
  // The second message starts its turn, so the chat shows it as queued no more.
  assert.equal(agents.queueLength("t1"), 0);
  assert.deepEqual(updates, [{ id: "user-2", data: { queued: false } }]);
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1 });
  assert.equal(session.busy, false);
});

test("a message that the CLI cancels before the model gets it waits no more", () => {
  const { agents, session, inbox, handle, app } = standInSession();
  const thread = app.thread() as never;
  agents.send(thread, "one", { kind: "person", name: "dylan" });
  handle({ type: "command_lifecycle", command_uuid: inbox.items[0].uuid, state: "started" });
  agents.send(thread, "two", { kind: "person", name: "dylan" });
  handle({ type: "command_lifecycle", command_uuid: inbox.items[1].uuid, state: "cancelled" });
  assert.equal(agents.queueLength("t1"), 0);
  handle({ type: "result", subtype: "success", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1, user_message_uuids: [inbox.items[0].uuid] });
  assert.equal(session.busy, false);
});
