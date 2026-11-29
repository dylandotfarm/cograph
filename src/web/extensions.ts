/**
 * The extensions of the open view, in the client: the list, the panel tabs
 * that they add, and the theme of the person.
 *
 * The list loads again when the server says that an extension changed, and
 * when the view changes (a project extension in a thread is the version of
 * its branch). The theme sets the color tokens on the page, and each panel
 * gets the same tokens.
 */
import { get } from "./api.js";
import { state, onEvent, emitLocal } from "./state.js";
import { extPaneId, setExtPanes, type Pane } from "./panes.js";
import { themeChanged } from "./theme.js";
import { ExtList, THEME_TOKENS, type ExtInfo, type PanelSpec } from "../api/extensions.js";

export const exts: { list: ExtInfo[]; theme: string | null; view: string } = { list: [], theme: null, view: "" };

/** The tokens that the theme set on the page, to take them off at the next theme. */
let applied: string[] = [];
let loading: Promise<void> | null = null;
let again = false;

function viewKey(): string {
  return `${state.projectId ?? ""}|${state.threadId ?? ""}`;
}

/** True when the list of extensions is the list of the view that shows. */
export function extsReady(): boolean {
  return exts.view === viewKey();
}

/** The panels of the list for one view. */
function panesFor(view: "project" | "thread"): { id: `ext:${string}`; label: string }[] {
  return exts.list.filter((e) => e.ok).flatMap((e) => (e.manifest?.panels ?? [])
    .filter((p) => (p.where ?? ["project", "thread"]).includes(view))
    .map((p) => ({ id: extPaneId(e.scope, e.name, p.id), label: p.title })));
}

/** The extension and the panel of a tab, or null. */
export function panelOf(pane: Pane): { ext: ExtInfo; panel: PanelSpec } | null {
  if (!pane.startsWith("ext:")) return null;
  for (const e of exts.list) {
    for (const p of e.manifest?.panels ?? []) if (extPaneId(e.scope, e.name, p.id) === pane) return { ext: e, panel: p };
  }
  return null;
}

/** The value of each token on the page now: the theme, or the colors of cograph. */
export function currentTokens(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(THEME_TOKENS.map((t) => [t, cs.getPropertyValue(t).trim()]));
}

function applyTheme() {
  const root = document.documentElement.style;
  for (const t of applied) root.removeProperty(t);
  applied = [];
  const ext = exts.list.find((e) => e.key === exts.theme);
  for (const [k, v] of Object.entries(ext?.manifest?.theme?.tokens ?? {})) {
    if (!k.startsWith("--")) continue;
    root.setProperty(k, v);
    applied.push(k);
  }
  themeChanged();
}

async function fetchList() {
  const view = viewKey();
  const q = new URLSearchParams();
  if (state.projectId) q.set("project", state.projectId);
  if (state.threadId) q.set("thread", state.threadId);
  const r = await get(`/api/extensions?${q}`, ExtList);
  if (view !== viewKey()) { again = true; return; }
  const themeBefore = JSON.stringify(exts.list.find((e) => e.key === exts.theme)?.manifest?.theme ?? null) + exts.theme;
  exts.list = r.extensions;
  exts.theme = r.theme;
  exts.view = view;
  setExtPanes(panesFor("thread"), panesFor("project"));
  const themeNow = JSON.stringify(exts.list.find((e) => e.key === exts.theme)?.manifest?.theme ?? null) + exts.theme;
  if (themeBefore !== themeNow) applyTheme();
  emitLocal({ type: "extensions-loaded" });
}

/** Load the list of the open view. Calls that come while a load runs make one more load. */
export function loadExtensions(): Promise<void> {
  if (loading) { again = true; return loading; }
  loading = fetchList().catch((e: unknown) => console.warn("cograph: the list of extensions did not load:", e)).finally(() => {
    loading = null;
    if (again) { again = false; void loadExtensions(); }
  });
  return loading;
}

/** Load the list when the view changes. Call it at each render of the page. */
export function syncExtensions() {
  if (exts.view !== viewKey()) void loadExtensions();
}

/** Load the list again when an extension changes, or when main changes (a merge can add a project extension). */
export function watchExtensions() {
  onEvent((e) => {
    if (e.type === "extensions" || (e.type === "merge" && e.projectId === state.projectId)) void loadExtensions();
  });
}
