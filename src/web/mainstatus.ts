/** What the bar of the main tab shows for one render target. */
import type { MainView } from "../api/types.js";

type Row = MainView["targets"][number];

/**
 * The state of the bar:
 *
 * - `none`: the target has no render, so the bar shows a `render` button.
 * - `stale`: main moved after the approved render, so the bar shows a `sync with main` button.
 * - `busy`: a render of main runs; `text` gives its progress.
 * - `ok`: the render of main is on the screen, and the bar shows nothing.
 */
export type MainStatus = { kind: "none" } | { kind: "stale" } | { kind: "busy"; text: string } | { kind: "ok" };

export function mainStatus(row: Row): MainStatus {
  const cur = row.current;
  if (cur && cur.status !== "done") return { kind: "busy", text: `rendering main: ${cur.status} ${Math.round((cur.progress ?? 0) * 100)}%` };
  if (cur) return { kind: "ok" };
  return row.approved ? { kind: "stale" } : { kind: "none" };
}

/** The target that the main tab shows: the wanted target when main has it, or else the first target. */
export function pickTarget(targets: Row[], wanted: string | null): string | null {
  if (wanted && targets.some((x) => x.target === wanted)) return wanted;
  return targets[0]?.target ?? null;
}
