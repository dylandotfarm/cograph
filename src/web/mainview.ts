/**
 * The main tab: the renders of main.
 *
 * The browser could draw the source itself, but a person must look at the
 * same pixels on each machine. So this tab plays a file that the server
 * rendered: the render of the commit of main, or, when main moved after it,
 * the last approved render, with a button that renders main again.
 */
import { h, clear, act, toast } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";
import { mountReview } from "./review.js";
import { errorMessage } from "../node/errors.js";
import type { MainView, Render } from "../api/types.js";

export function mountMain(el: HTMLElement): () => void {
  let disposed = false;
  let data: MainView | null = null;
  let target: string | null = null;
  let shown: string | null = null;
  let unmountPlayer: (() => void) | null = null;
  const bar = h("div.review-head");
  const body = h("div.main-render");
  clear(el, h("div.review", null, bar, body));

  async function load() {
    const d = await get<MainView>(`/api/projects/${state.projectId}/main`);
    if (disposed) return;
    data = d;
    if (!target || !d.targets.some((x) => x.target === target)) target = d.targets[0]?.target ?? null;
    paint();
  }

  function paint() {
    if (!data) return;
    const row = data.targets.find((x) => x.target === target) ?? null;
    // While a new render of main runs, keep the last approved render on the screen.
    const render = row?.current?.status === "done" ? row.current : row?.approved ?? row?.current ?? null;
    const busy = row?.current && !["done"].includes(row.current.status);
    const renderMain = () => act(async () => { await post<Render>(`/api/projects/${state.projectId}/renders`, { target }); await load(); }, `rendering ${target} from main`);
    let status: (HTMLElement | string)[] = [];
    if (!row) status = [h("span.dim", null, "main has no render target")];
    else if (row.current && busy && row.approved) status = [h("span.dim", null, `the approved v${row.approved.version} · rendering main ${data.head.slice(0, 8)}: ${row.current.status} ${Math.round((row.current.progress ?? 0) * 100)}%`)];
    else if (row.current) status = [h("span.dim", null, `v${row.current.version} · the render of main ${data.head.slice(0, 8)}${busy ? ` · ${row.current.status} ${Math.round((row.current.progress ?? 0) * 100)}%` : ""}`)];
    else if (row.approved) status = [h("span.warn", null, `the approved v${row.approved.version}; main changed after it `), h("button.small", { onclick: renderMain }, "render main")];
    else status = [h("span.dim", null, "no render of this target yet "), h("button.small", { onclick: renderMain }, "render main")];
    clear(bar,
      h("span.rtitle", null, "main "),
      h("select.input", { onchange: (e: Event) => { target = (e.target as HTMLSelectElement).value; paint(); } },
        (data.targets ?? []).map((x) => h("option", { value: x.target, selected: x.target === target }, x.target))),
      " ", ...status);
    // Mount the player again only when the render changes, so a progress event does not reset it.
    const id = render && render.status === "done" ? render.id : null;
    if (id === shown) return;
    shown = id;
    unmountPlayer?.();
    unmountPlayer = null;
    body.replaceChildren();
    if (id) unmountPlayer = mountReview(body, { renderId: id });
    else body.append(h("div.empty", null, render ? `The render is ${render.status}…` : "Render main to see it here. The server renders it, so each machine shows the same pixels."));
  }

  // A render sends an event for each step of its progress: load at most twice a second.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const off = onEvent((e) => {
    if (e.projectId !== state.projectId || !["render", "merge", "project"].includes(e.type) || timer) return;
    timer = setTimeout(() => { timer = null; if (!disposed) load().catch(() => {}); }, 500);
  });
  load().catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { disposed = true; off(); if (timer) clearTimeout(timer); unmountPlayer?.(); };
}
