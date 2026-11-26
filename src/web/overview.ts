/**
 * The overview tab of a project: the goals of the project, the last renders
 * of main, the branches in the merge queue, and the count of threads for
 * each status.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, ago } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentProject, refreshProjects } from "./state.js";
import { selectPane, selectThread } from "./main.js";
import { mainRenders, queueRows, threadCounts } from "./overviewdata.js";
import { errorMessage } from "../node/errors.js";
import { MainView, Merge, ProjectInfo, type Render } from "../api/types.js";

/** The state of the overview tab. The words of the goals stay while a person edits them. */
interface OverviewView {
  goalsEl: HTMLElement;
  mainEl: HTMLElement;
  queueEl: HTMLElement;
  countsEl: HTMLElement;
  disposed: boolean;
  /** The text of the goals while a person edits them, else null. */
  draft: string | null;
  main: MainView | null;
  merges: Merge[];
}

export function mountOverview(el: HTMLElement): () => void {
  const v: OverviewView = { goalsEl: h("div"), mainEl: h("div"), queueEl: h("div"), countsEl: h("div"), disposed: false, draft: null, main: null, merges: [] };
  clear(el, h("div.scroll.overview", null,
    h("div.ov-title", null, "project goals"), v.goalsEl,
    h("div.ov-title", null, "main"), v.mainEl,
    h("div.ov-title", null, "merge queue"), v.queueEl,
    h("div.ov-title", null, "threads"), v.countsEl));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const off = onEvent((e) => {
    if (["projects", "threads"].includes(e.type)) paintOverview(v);
    // A render sends an event for each step of its progress: load at most twice a second.
    if (e.projectId !== state.projectId || !["render", "merge", "thread"].includes(e.type) || timer) return;
    timer = setTimeout(() => { timer = null; loadOverview(v).catch(() => {}); }, 500);
  });
  loadOverview(v).catch((e: unknown) => toast(errorMessage(e), "error"));
  paintOverview(v);
  return () => { v.disposed = true; off(); if (timer) clearTimeout(timer); };
}

async function loadOverview(v: OverviewView) {
  const [main, merges] = await Promise.all([
    get(`/api/projects/${state.projectId}/main`, MainView),
    get(`/api/projects/${state.projectId}/merges`, z.array(Merge)),
  ]);
  if (v.disposed) return;
  v.main = main;
  v.merges = merges;
  paintOverview(v);
}

function paintOverview(v: OverviewView) {
  if (v.disposed) return;
  // Do not paint the editor of the goals again, so that an event does not take the focus of a person.
  if (v.draft === null) paintGoals(v);
  clear(v.mainEl, mainSection(v));
  clear(v.queueEl, queueSection(v));
  clear(v.countsEl, countsSection());
}

function paintGoals(v: OverviewView) {
  const p = currentProject();
  if (!p) return clear(v.goalsEl);
  if (v.draft !== null) return clear(v.goalsEl, goalsEditor(v, p));
  clear(v.goalsEl, h("div.goals", null,
    p.goals ? h("div.goals-text", null, p.goals) : h("div.dim", null, "No goals yet."),
    h("div.dim", null,
      h("button.link", { onclick: () => { v.draft = p.goals; paintGoals(v); } }, "edit"),
      p.goals_by && p.goals_updated ? ` · last change by ${p.goals_by}, ${ago(p.goals_updated)} ago` : null)));
}

function goalsEditor(v: OverviewView, p: ProjectInfo): HTMLElement {
  const ta = h("textarea.input", { rows: 4, placeholder: "What is the project for?" }) as HTMLTextAreaElement;
  ta.value = v.draft ?? "";
  ta.addEventListener("input", () => { v.draft = ta.value; });
  const close = () => { v.draft = null; paintGoals(v); };
  const save = async () => {
    const r = await act(() => post(`/api/projects/${p.id}/goals`, ProjectInfo, { goals: ta.value }), "the goals are saved");
    if (!r) return;
    await refreshProjects();
    close();
  };
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
    if (e.key === "Escape") close();
  });
  setTimeout(() => ta.focus());
  return h("div.goals-edit", null, ta, h("div.btns", null, h("button.primary", { onclick: save }, "save"), h("button", { onclick: close }, "cancel")));
}

/** The middle frame of a render of main. A click opens the main tab. */
function mainThumb(target: string, r: Render): HTMLElement {
  const mid = Math.floor((r.info?.frames ?? 1) / 2);
  return h("button.ov-thumb", { title: `${target} · v${r.version ?? "?"} · open the main tab`, onclick: () => selectPane("main") },
    h("img", { src: mediaUrl(`/api/renders/${r.id}/file/frames/${String(mid).padStart(5, "0")}.jpg`), loading: "lazy", decoding: "async", draggable: "false" }),
    h("span.dim", null, target));
}

function mainSection(v: OverviewView): HTMLElement {
  if (!v.main) return h("div.dim", null, "loading…");
  const renders = mainRenders(v.main);
  if (!renders.length) return h("div.dim", null, "No render of main yet. Open the main tab to render it.");
  return h("div.ov-thumbs", null, renders.map((x) => mainThumb(x.target, x.render)));
}

const QUEUE_GLYPH = { waits: "→", merging: "◐", failed: "✕" } as const;

function queueSection(v: OverviewView): HTMLElement {
  const rows = queueRows(v.merges, state.threads);
  if (!rows.length) return h("div.dim", null, "The queue is empty.");
  return h("div.ov-list", null, rows.map((r) => h(`div.ov-row.${r.kind}`, null,
    h("span.glyph", null, QUEUE_GLYPH[r.kind]),
    h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); selectThread(r.merge.thread_id); } }, r.title),
    h("span.dim", null, r.reason),
    r.merge.merge_thread_id ? h("button.link", { onclick: () => selectThread(r.merge.merge_thread_id) }, "open merge thread") : null)));
}

function countsSection(): HTMLElement {
  const counts = threadCounts(state.threads);
  if (!counts.length) return h("div.dim", null, "no threads");
  return h("div.ov-counts", null, counts.map((c) => h(`span.ov-count.${c.key}`, null, `${c.glyph ? c.glyph + " " : ""}${c.count} ${c.key}`)));
}
