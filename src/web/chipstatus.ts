/**
 * The status corner of a thread chip in the sidebar, the summary of a folded
 * project, and the lines of a machine. This module uses no
 * DOM, so the tests can call it.
 */
import type { Thread } from "../api/types.js";
import type { Machine } from "../api/inventory.js";

export type Corner = "working" | "done" | "question" | "error" | "settling" | "idle";

export const CORNER_MARK: Record<Corner, string> = {
  working: "◐", done: "✓", question: "?", error: "✕", settling: "⇢", idle: "○",
};

/** The status corner of a thread. A settled or archived thread is idle unless its agent runs. */
export function cornerOf(t: Pick<Thread, "status" | "state">): Corner {
  if (t.status === "running" || t.status === "starting") return "working";
  if (t.state === "merged" || t.state === "archived") return "idle";
  if (t.status === "error") return "error";
  if (t.status === "question") return "question";
  if (t.state === "approved") return "settling";
  if (t.status === "done") return "done";
  return "idle";
}

/** A thread that is not settled and not in the merge queue can be settled. */
export function canSettle(t: Pick<Thread, "state">): boolean {
  return t.state === "active";
}

/** The second line of a chip: the target or the kind, and the age. */
export function chipLine(t: Pick<Thread, "target" | "kind">, age: string): string {
  return `${t.target ?? t.kind} · ${age}`;
}

/** The summary of a folded project, for example "◐ 1 · 3 threads". */
export function projectSummary(threads: Pick<Thread, "status" | "state">[]): string {
  const live = threads.filter((t) => t.state === "active" || t.state === "approved");
  const count = (c: Corner) => live.filter((t) => cornerOf(t) === c).length;
  const parts: string[] = [];
  for (const c of ["working", "question", "error"] as const) {
    const n = count(c);
    if (n) parts.push(`${CORNER_MARK[c]} ${n}`);
  }
  parts.push(live.length === 1 ? "1 thread" : `${live.length} threads`);
  return parts.join(" · ");
}

/** What a machine does, for the title of its row in the sidebar: for example "server, client". */
export function rolesLine(m: Pick<Machine, "roles">): string {
  return m.roles.map((r) => r.online ? r.role : `${r.role} (offline)`).join(", ");
}

/** A size in bytes as GB, for the capacity of a machine. */
export function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes < 10e9 ? 1 : 0)} GB`;
}
