/**
 * The main tab: the renders of main.
 *
 * The browser could draw the source itself, but a person must look at the
 * same pixels on each machine. So this tab plays a file that the server
 * rendered: the render of the commit of main, or, when main moved after it,
 * the last approved render, with a button that renders main again. The tab
 * is for a look at the result, so the player has no version menu and no
 * compare.
 */
import { h, clear, act, toast } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";
import { mountReview } from "./review.js";
import { errorMessage } from "../node/errors.js";
import { MainView, Render } from "../api/types.js";
import { mainStatus } from "./mainstatus.js";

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
    const d = await get(`/api/projects/${state.projectId}/main`, MainView);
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
    const renderMain = () => act(async () => { await post(`/api/projects/${state.projectId}/renders`, Render, { target }); await load(); }, `rendering ${target} from main`);
    const st = row ? mainStatus(row) : null;
    let status: (HTMLElement | string)[] = [];
    if (!st) status = [h("span.dim", null, "main has no render target")];
    else if (st.kind === "busy") status = [h("span.dim", null, st.text)];
    else if (st.kind === "stale") status = [h("button.small", { onclick: renderMain, title: "main changed after this render: render main again" }, "sync with main")];
    else if (st.kind === "none") status = [h("button.small", { onclick: renderMain }, "render")];
    // st.kind is "ok": the render of main is on the screen, so the bar shows no status.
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
    if (id) unmountPlayer = mountReview(body, { renderId: id, noHead: true });
    else if (render) body.append(h("div.empty", null, `The render is ${render.status}…`));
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
