/**
 * What the overview tab of a project shows, from the data of the server: the
 * count of threads for each status, the branches in the merge queue, and the
 * last renders of main. This module has no DOM, so the tests can use it.
 */
import type { MainView, Merge, Render, Thread } from "../api/types.js";
import { CORNER_MARK, cornerOf, type Corner } from "./chipstatus.js";

/** A status of a thread on the overview, with its mark. */
export interface ThreadCount {
  key: Corner | "settled";
  mark: string;
  count: number;
}

/** The order of the counts. A settled thread counts as settled, also when its agent runs. */
const COUNT_ORDER: ThreadCount["key"][] = ["working", "done", "question", "error", "settling", "idle", "settled"];

/** The status of a thread as the overview counts it: the status corner of the sidebar, or settled. */
function countKey(t: Thread): ThreadCount["key"] {
  return t.state === "merged" || t.state === "archived" ? "settled" : cornerOf(t);
}

/** The count of threads for each status. A status with no threads is not in the list. */
export function threadCounts(threads: Thread[]): ThreadCount[] {
  const n = new Map<ThreadCount["key"], number>();
  for (const t of threads) n.set(countKey(t), (n.get(countKey(t)) ?? 0) + 1);
  return COUNT_ORDER.filter((k) => n.has(k))
    .map((k) => ({ key: k, mark: k === "settled" ? "" : CORNER_MARK[k], count: n.get(k) ?? 0 }));
}

/** A branch in the merge queue, and why it waits or why it failed. */
export interface QueueRow {
  merge: Merge;
  title: string;
  kind: "waits" | "merging" | "failed";
  reason: string;
}

/**
 * The branches that the merge queue still holds, in the order of the queue. A
 * merged branch, or a branch with nothing to merge, is not in the list.
 */
export function queueRows(merges: Merge[], threads: Thread[]): QueueRow[] {
  const title = (id: string) => threads.find((t) => t.id === id)?.title ?? id.slice(0, 8);
  const open = merges.filter((m) => m.status !== "merged" && m.status !== "nothing")
    .sort((a, b) => a.created.localeCompare(b.created));
  const running = open.find((m) => m.status === "merging");
  return open.map((m): QueueRow => {
    if (m.status === "merging") return { merge: m, title: title(m.thread_id), kind: "merging", reason: "merges now" };
    if (m.status === "queued") {
      const before = running ?? open.find((x) => x.status === "queued" && x !== m && x.created < m.created);
      return { merge: m, title: title(m.thread_id), kind: "waits", reason: before ? `waits for ${title(before.thread_id)}` : "waits for its turn" };
    }
    const why = m.message ?? (m.status === "conflict" ? "conflicts with main" : "the merge failed");
    return { merge: m, title: title(m.thread_id), kind: "failed", reason: why };
  });
}

/** The render of main that each target shows: the render of the head of main, or else the last approved render. */
export function mainRenders(view: MainView): { target: string; render: Render }[] {
  const out: { target: string; render: Render }[] = [];
  for (const row of view.targets) {
    const render = row.current?.status === "done" ? row.current : row.approved;
    if (render?.status === "done") out.push({ target: row.target, render });
  }
  return out;
}
