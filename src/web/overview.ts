/**
 * The overview tab of a project: the last renders of main, the branches in
 * the merge queue, and the count of threads for each status.
 */
import * as z from "zod/mini";
import { h, clear, toast } from "./dom.js";
import { get, mediaUrl } from "./api.js";
import { state, onEvent } from "./state.js";
import { openMainTarget, selectThread } from "./main.js";
import { mainRenders, queueRows, threadCounts } from "./overviewdata.js";
import { errorMessage } from "../node/errors.js";
import { MainView, Merge, type Render } from "../api/types.js";

/** The state of the overview tab. */
interface OverviewView {
  mainEl: HTMLElement;
  queueEl: HTMLElement;
  countsEl: HTMLElement;
  disposed: boolean;
  main: MainView | null;
  merges: Merge[];
}

export function mountOverview(el: HTMLElement): () => void {
  const v: OverviewView = { mainEl: h("div"), queueEl: h("div"), countsEl: h("div"), disposed: false, main: null, merges: [] };
  clear(el, h("div.scroll.overview", null,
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
  clear(v.mainEl, mainSection(v));
  clear(v.queueEl, queueSection(v));
  clear(v.countsEl, countsSection());
}

/** The middle frame of a render of main. A click opens the main tab on this target. */
function mainThumb(target: string, r: Render): HTMLElement {
  const mid = Math.floor((r.info?.frames ?? 1) / 2);
  return h("button.ov-thumb", { title: `${target} · v${r.version ?? "?"} · open in the main tab`, onclick: () => openMainTarget(target) },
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
  return h("div.ov-counts", null, counts.map((c) => h(`span.ov-count.${c.key}`, null, `${c.mark ? c.mark + " " : ""}${c.count} ${c.key}`)));
}
