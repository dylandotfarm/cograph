/** The tabs of the right column, and what the overview tab of a project shows. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extPaneId, fitPaneOf, hasPane, isPane, logPane, PANE_LOG_MAX, paneView, panesOf, setExtPanes, viewKeyOf, type Pane } from "../src/web/panes.ts";
import { mainRenders, queueRows, threadCounts } from "../src/web/overviewdata.ts";
import type { MainView, Merge, Render, Thread } from "../src/api/types.ts";

const thread = (id: string, status: Thread["status"], state: Thread["state"] = "active"): Thread =>
  ({ id, title: `t-${id}`, status, state } as unknown as Thread);
const merge = (id: string, threadId: string, status: Merge["status"], created: string, extra: Partial<Merge> = {}): Merge =>
  ({ id, thread_id: threadId, status, created, message: null, merge_thread_id: null, ...extra } as unknown as Merge);
const render = (id: string, status: Render["status"]): Render => ({ id, status } as unknown as Render);

test("a thread view has the space and the assets, and a project view has the overview and the project tabs", () => {
  assert.deepEqual(panesOf("t1").map((x) => x.id), ["space", "assets"]);
  assert.deepEqual(panesOf(null).map((x) => x.id), ["overview", "main", "assets", "artifacts", "extensions"]);
  assert.equal(hasPane("t1", "main"), false);
  assert.equal(hasPane(null, "space"), false);
  assert.equal(isPane("overview"), true);
  assert.equal(isPane("nope"), false);
});

test("the panels of extensions are tabs after the tabs of cograph, in the views that they name", () => {
  const fx = extPaneId("user", "render-fx", "main");
  const tl = extPaneId("project", "timeline", "edit");
  assert.equal(fx, "ext:h.render-fx.main");
  assert.equal(tl, "ext:p.timeline.edit");
  assert.equal(isPane(fx), true);
  assert.equal(isPane("ext:h.render-fx"), false);
  assert.equal(isPane("ext:x.a.b"), false);
  setExtPanes([{ id: fx, label: "fx" }], [{ id: fx, label: "fx" }, { id: tl, label: "timeline" }]);
  try {
    assert.deepEqual(panesOf("t1").map((x) => x.id), ["space", "assets", fx]);
    assert.deepEqual(panesOf(null).map((x) => x.id).slice(-2), [fx, tl]);
    assert.equal(hasPane("t1", tl), false);
    assert.equal(fitPaneOf("t1", tl, { thread: "space", project: "overview" }), "space");
  } finally {
    setExtPanes([], []);
  }
});

test("a tab that the view does not have gives the last tab of that view", () => {
  const last = { thread: "assets", project: "main" } as const;
  assert.equal(fitPaneOf("t1", "main", last), "assets");
  assert.equal(fitPaneOf(null, "space", last), "main");
  assert.equal(fitPaneOf(null, "fleet", last), "fleet");
  assert.equal(fitPaneOf("t1", "assets", last), "assets");
});

test("a panel that the view does not have gives the first tab, not a panel of another project", () => {
  const other = extPaneId("project", "studio", "board");
  assert.equal(fitPaneOf("t1", other, { thread: other, project: "overview" }), "space");
  assert.equal(fitPaneOf(null, other, { thread: "space", project: other }), "overview");
});

test("the log of tabs keeps the last tab of each project and thread, and forgets the oldest view", () => {
  assert.equal(viewKeyOf("p1", "t1"), "t:t1");
  assert.equal(viewKeyOf("p1", null), "p:p1");
  assert.equal(viewKeyOf(null, null), null);
  const log = new Map<string, Pane>();
  logPane(log, "p:p1", "main");
  logPane(log, "t:t1", "assets");
  logPane(log, "p:p1", "fleet");
  assert.deepEqual([...log], [["t:t1", "assets"], ["p:p1", "fleet"]]);
  for (let i = 0; i < PANE_LOG_MAX; i++) logPane(log, `t:x${i}`, "space");
  assert.equal(log.size, PANE_LOG_MAX);
  assert.equal(log.has("t:t1"), false);
});

test("the overview counts the threads for each status, and leaves out a status with no threads", () => {
  const counts = threadCounts([
    thread("a", "running"), thread("b", "starting"), thread("c", "idle"), thread("d", "error"),
    thread("e", "idle", "approved"), thread("f", "idle", "merged"), thread("g", "running", "archived"),
    thread("h", "done"), thread("i", "question"),
  ]);
  assert.deepEqual(counts.map((c) => [c.key, c.count]), [["working", 2], ["done", 1], ["question", 1], ["error", 1], ["settling", 1], ["idle", 1], ["settled", 2]]);
  assert.deepEqual(counts.map((c) => c.mark), ["◐", "✓", "?", "✕", "⇢", "○", ""]);
  assert.deepEqual(threadCounts([thread("a", "error")]).map((c) => c.key), ["error"]);
});

test("the merge queue on the overview says why each branch waits or failed", () => {
  const threads = [thread("a", "idle"), thread("b", "idle"), thread("c", "idle"), thread("d", "idle")];
  const rows = queueRows([
    merge("m4", "d", "merged", "2026-01-01T00:00:00Z"),
    merge("m2", "b", "queued", "2026-01-02T00:00:00Z"),
    merge("m1", "a", "merging", "2026-01-01T00:00:01Z"),
    merge("m3", "c", "conflict", "2026-01-03T00:00:00Z", { message: "conflict in shots/end-card.json", merge_thread_id: "x" }),
  ], threads);
  assert.deepEqual(rows.map((r) => [r.title, r.kind, r.reason]), [
    ["t-a", "merging", "merges now"],
    ["t-b", "waits", "waits for t-a"],
    ["t-c", "failed", "conflict in shots/end-card.json"],
  ]);
  const alone = queueRows([merge("m1", "a", "queued", "2026-01-01T00:00:00Z"), merge("m2", "b", "queued", "2026-01-02T00:00:00Z")], threads);
  assert.deepEqual(alone.map((r) => r.reason), ["waits for its turn", "waits for t-a"]);
});

test("the overview shows the render of the head of main, or else the last approved render", () => {
  const view = {
    head: "abc",
    targets: [
      { target: "shot:a", current: render("a2", "done"), approved: render("a1", "done") },
      { target: "shot:b", current: render("b2", "running"), approved: render("b1", "done") },
      { target: "shot:c", current: render("c1", "running"), approved: null },
    ],
  } as unknown as MainView;
  assert.deepEqual(mainRenders(view).map((x) => [x.target, x.render.id]), [["shot:a", "a2"], ["shot:b", "b1"]]);
});

test("the fleet has no tab, but the project view opens it from the machines box", () => {
  assert.equal(panesOf(null).some((x) => x.id === "fleet"), false);
  assert.equal(hasPane(null, "fleet"), true);
  assert.equal(hasPane("t1", "fleet"), false);
  assert.equal(isPane("fleet"), true);
});

test("the page of a machine shows in the fleet page, also when no project is open", () => {
  assert.equal(paneView({ projectId: null, pane: "fleet", machine: "studio" }), "machine");
  assert.equal(paneView({ projectId: "p1", pane: "fleet", machine: "studio" }), "machine");
  assert.equal(paneView({ projectId: "p1", pane: "fleet", machine: null }), "pane");
  assert.equal(paneView({ projectId: null, pane: "fleet", machine: null }), "pane");
  assert.equal(paneView({ projectId: null, pane: "main", machine: null }), "empty");
  assert.equal(paneView({ projectId: "p1", pane: "overview", machine: "studio" }), "pane");
});
