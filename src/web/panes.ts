/**
 * The tabs of the right column. A thread view and a project view each have
 * their own tabs. The panels of extensions add tabs after the tabs of
 * cograph: setExtPanes gives them.
 */
/** A tab of cograph itself. */
export type BuiltinPane = "space" | "overview" | "main" | "assets" | "fleet" | "artifacts" | "extensions";
/** The tab of a panel of an extension: ext:<h|p>.<extension>.<panel>. */
export type ExtPane = `ext:${string}`;
/** What the right column shows: a view of the open thread, or a view of the project. */
export type Pane = BuiltinPane | ExtPane;

/** The id of the tab of a panel. A user or fleet extension is "h", a project extension is "p". */
export function extPaneId(scope: "user" | "fleet" | "project", ext: string, panel: string): ExtPane {
  return `ext:${scope === "project" ? "p" : "h"}.${ext}.${panel}`;
}

/** The panel tabs of the extensions, for each view. */
const extPanes: { thread: { id: Pane; label: string }[]; project: { id: Pane; label: string }[] } = { thread: [], project: [] };

/** Set the panel tabs of the extensions, when the list of extensions loads. */
export function setExtPanes(thread: { id: ExtPane; label: string }[], project: { id: ExtPane; label: string }[]) {
  extPanes.thread = thread;
  extPanes.project = project;
}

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
  { id: "extensions", label: "extensions" },
];

/** The tabs of the view that shows: the thread view when a thread is open, else the project view. */
export function panesOf(threadId: string | null): { id: Pane; label: string }[] {
  return threadId ? [...THREAD_PANES, ...extPanes.thread] : [...PROJECT_PANES, ...extPanes.project];
}

/** True when the view has the tab. */
export function hasPane(threadId: string | null, pane: Pane): boolean {
  return panesOf(threadId).some((x) => x.id === pane);
}

/** True when the value names a tab. */
export function isPane(v: unknown): v is Pane {
  return (typeof v === "string" && /^ext:[hp]\.[a-z0-9-]+\.[a-z0-9-]+$/.test(v)) || [...THREAD_PANES, ...PROJECT_PANES].some((x) => x.id === v);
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
