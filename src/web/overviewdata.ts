/**
 * What the overview tab of a project shows, from the data of the server: the
 * count of threads for each status, the branches in the merge queue, and the
 * last renders of main. This module has no DOM, so the tests can use it.
 */
import type { MainView, Merge, Render, Thread } from "../api/types.js";

/** A status of a thread on the overview, with its glyph. */
export interface ThreadCount {
  key: "working" | "idle" | "error" | "settling" | "settled";
  glyph: string;
  count: number;
}

const COUNT_GLYPH: Record<ThreadCount["key"], string> = { working: "◐", idle: "○", error: "✕", settling: "→", settled: "" };

/** The status of a thread as the overview counts it. */
function countKey(t: Thread): ThreadCount["key"] {
  if (t.state === "merged" || t.state === "archived") return "settled";
  if (t.state === "approved") return "settling";
  if (t.status === "error") return "error";
  if (t.status === "running" || t.status === "starting") return "working";
  return "idle";
}

/** The count of threads for each status. A status with no threads is not in the list. */
export function threadCounts(threads: Thread[]): ThreadCount[] {
  const n = new Map<ThreadCount["key"], number>();
  for (const t of threads) n.set(countKey(t), (n.get(countKey(t)) ?? 0) + 1);
  return (Object.keys(COUNT_GLYPH) as ThreadCount["key"][])
    .filter((k) => n.has(k))
    .map((k) => ({ key: k, glyph: COUNT_GLYPH[k], count: n.get(k) ?? 0 }));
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
