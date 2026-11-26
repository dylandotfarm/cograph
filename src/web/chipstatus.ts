/**
 * The status corner of a thread chip in the sidebar, the summary of a folded
 * project, and the short names of the apps of a machine. This module uses no
 * DOM, so the tests can call it.
 */
import type { Thread } from "../api/types.js";
import type { ToolRow } from "../api/inventory.js";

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

const SHORT_APP: Record<string, string> = {
  "After Effects": "AE", "Premiere Pro": "Premiere", "Media Encoder": "AME", "Cinema 4D": "C4D",
  "DaVinci Resolve": "Resolve", "Unreal Editor": "Unreal", "Substance 3D Painter": "Substance",
};

/**
 * The key of a machine name, with the rule of cleanName in src/server/app.ts.
 * The server keeps its own row under the clean host name, and /api/me gives the raw host name.
 */
export function machineKey(name: string): string {
  return name.split(".")[0].replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).toLowerCase();
}

/** The short names of the apps that the probe found on each machine, by machineKey. */
export function appsByMachine(tools: Pick<ToolRow, "machine" | "name">[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const t of tools) {
    const key = machineKey(t.machine);
    const list = out.get(key) ?? [];
    const name = SHORT_APP[t.name] ?? t.name;
    if (!list.includes(name)) list.push(name);
    out.set(key, list);
  }
  return out;
}
