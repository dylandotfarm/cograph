/**
 * The tabs of the right column. A thread view and a project view each have
 * their own tabs.
 */
/** What the right column shows: a view of the open thread, or a view of the project. */
export type Pane = "space" | "overview" | "main" | "assets" | "fleet" | "artifacts";

/** The tabs of the right column when a thread is open. */
export const THREAD_PANES: { id: Pane; label: string }[] = [
  { id: "space", label: "space" },
  { id: "assets", label: "assets" },
];

/** The tabs of the right column when the project is open. */
export const PROJECT_PANES: { id: Pane; label: string }[] = [
  { id: "overview", label: "overview" },
  { id: "main", label: "main" },
  { id: "assets", label: "assets" },
  { id: "artifacts", label: "artifacts" },
  { id: "fleet", label: "fleet" },
];

/** The tabs of the view that shows: the thread view when a thread is open, else the project view. */
export function panesOf(threadId: string | null): { id: Pane; label: string }[] {
  return threadId ? THREAD_PANES : PROJECT_PANES;
}

/** True when the view has the tab. */
export function hasPane(threadId: string | null, pane: Pane): boolean {
  return panesOf(threadId).some((x) => x.id === pane);
}

/** True when the value names a tab. */
export function isPane(v: unknown): v is Pane {
  return [...THREAD_PANES, ...PROJECT_PANES].some((x) => x.id === v);
}

/** The tab to show: the pane when the view has it, else the last tab of that view. */
export function fitPaneOf(threadId: string | null, pane: Pane, last: { thread: Pane; project: Pane }): Pane {
  return hasPane(threadId, pane) ? pane : threadId ? last.thread : last.project;
}

/**
 * What the right column shows: the page of a machine, the empty text when no
 * project is open, or the tab. The page of a machine does not use the project,
 * so it shows also when no project is open.
 */
export function paneView(s: { projectId: string | null; pane: Pane; machine: string | null }): "machine" | "empty" | "pane" {
  if (s.pane === "fleet" && s.machine) return "machine";
  return s.projectId ? "pane" : "empty";
}
