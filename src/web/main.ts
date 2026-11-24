/**
 * The cograph client. The layout is a terminal UI in a browser window: panels
 * of monospace cells with box-drawing borders. On the left are the projects
 * and the threads; in the middle is the conversation of the open thread; on
 * the right is the space of that thread, where its work is reviewed. Media
 * get pixel panes inside the cells.
 */
import { setToken, get, getToken } from "./api.js";
import { h, clear, act } from "./dom.js";
import { post } from "./api.js";
import { state, connect, refreshProjects, refreshThreads, threadsByProject, onEvent, writeHash, readHash, currentThread, currentProject, emitLocal, type Pane } from "./state.js";
import { renderSidebar, openProject } from "./sidebar.js";
import { renderThread, resetThreadView } from "./thread.js";
import { mountSpace } from "./space.js";
import { mountPreview } from "./preview.js";
import { mountChanges, mountAssets, mountMerge, mountTeam, mountExport } from "./panels.js";

export const PROJECT_PANES: { id: Pane; label: string }[] = [
  { id: "main", label: "main" },
  { id: "changes", label: "changes" },
  { id: "merge", label: "merge queue" },
  { id: "assets", label: "assets" },
  { id: "export", label: "export" },
  { id: "team", label: "team" },
];

let sidebarEl: HTMLElement, threadEl: HTMLElement, statusEl: HTMLElement, paneEl: HTMLElement, paneHead: HTMLElement;
let unmountPane: (() => void) | null = null;
let paneKey = "";

function layout() {
  const app = document.getElementById("app")!;
  sidebarEl = h("aside.col.sidebar");
  threadEl = h("main.col.thread");
  paneHead = h("div.pane-head");
  paneEl = h("div.pane");
  const mediaEl = h("section.col.media", null, paneHead, paneEl);
  statusEl = h("footer.status");
  const resizer = h("div.resizer", { title: "drag to resize" });
  let dragging = false;
  resizer.addEventListener("pointerdown", (e) => { dragging = true; resizer.setPointerCapture(e.pointerId); });
  resizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const w = Math.max(300, Math.min(window.innerWidth - 600, e.clientX - sidebarEl.getBoundingClientRect().width));
    document.documentElement.style.setProperty("--thread-w", `${w}px`);
  });
  resizer.addEventListener("pointerup", () => { dragging = false; });
  clear(app, h("div.frame", null, h("div.cols", null, sidebarEl, threadEl, resizer, mediaEl), statusEl));
}

export function selectProject(id: string | null) {
  if (state.projectId === id) return;
  state.projectId = id;
  state.threadId = null;
  state.items = [];
  state.renderId = null;
  state.boardId = null;
  state.threads = (id && threadsByProject.get(id)) || [];
  state.pane = "main";
  refreshThreads();
  rerender();
}

export async function selectThread(id: string | null) {
  state.threadId = id;
  state.items = [];
  state.pane = id ? "space" : "main";
  rerender();
  if (id) {
    const items = await get(`/api/threads/${id}/items`);
    if (state.threadId !== id) return;
    state.items = items;
    resetThreadView();
    renderThread(threadEl);
  }
}

export function selectPane(pane: Pane) {
  state.pane = pane;
  rerender();
}

/** Open a render of the open thread in its space. */
export function openRender(renderId: string) {
  state.renderId = renderId;
  if (state.pane !== "space") selectPane("space");
  emitLocal({ type: "focus-render", renderId });
}

/** The views of the right column: the space of the open thread, then the views of the project. */
function renderPaneHead() {
  const p = currentProject();
  paneHead.hidden = !p;
  if (!p) return;
  const tab = (id: Pane, label: string) => h(`button.link${state.pane === id ? ".on" : ""}`, { onclick: () => selectPane(id) }, label);
  clear(paneHead,
    h("div.pviews", null, currentThread() ? tab("space", "space") : null, PROJECT_PANES.map((v) => tab(v.id, v.label))),
    h("span.spacer"),
    state.me?.role === "owner" ? h("button.link.dim", {
      title: p.archived ? "show the project in the list again" : "move the project to the archived projects; it keeps its threads and its files",
      onclick: () => act(() => post(`/api/projects/${p.id}/archive`, { archived: !p.archived })),
    }, p.archived ? "unarchive project" : "archive project") : null);
}

function renderPane() {
  const key = `${state.projectId}|${state.threadId}|${state.pane}`;
  if (key === paneKey) return;
  paneKey = key;
  unmountPane?.();
  unmountPane = null;
  paneEl.replaceChildren();
  if (!state.projectId) {
    paneEl.append(h("div.empty", null, "Pick a project on the left, or make one."));
    return;
  }
  if (state.pane === "space" && !state.threadId) state.pane = "main";
  const m = { space: mountSpace, main: (el: HTMLElement) => mountPreview(el), changes: mountChanges, assets: mountAssets, merge: mountMerge, team: mountTeam, export: mountExport }[state.pane];
  unmountPane = m(paneEl) ?? null;
}

function renderStatus() {
  clear(statusEl,
    h(`span.conn.${state.connected ? "ok" : "bad"}`, null, state.connected ? "● connected" : "○ offline"),
    h("span", null, `${state.me?.name ?? ""} (${state.me?.role ?? ""})`));
}

export function rerender() {
  if (!state.me) return;
  renderSidebar(sidebarEl);
  renderThread(threadEl);
  renderPane();
  renderPaneHead();
  renderStatus();
  writeHash();
}

function login(message?: string) {
  const app = document.getElementById("app")!;
  const input = h("input.input", { type: "password", placeholder: "cgu_…", autofocus: true }) as HTMLInputElement;
  const go = async () => {
    setToken(input.value.trim());
    await start();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  clear(app, h("div.login", null,
    h("pre.logo", null, "┌─────────────┐\n│   cograph   │\n└─────────────┘"),
    h("p", null, "Give your login token. The server prints the owner link when it starts; an owner makes other users with `cograph user add`."),
    message ? h("p.err", null, message) : null,
    input, h("button.primary", { onclick: go }, "log in")));
}

async function start() {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get("token");
  if (fromUrl) {
    setToken(fromUrl);
    history.replaceState(null, "", location.pathname + location.hash);
  } else if (!getToken()) {
    const saved = localStorage.getItem("cograph_token");
    if (saved) setToken(saved);
  }
  if (!getToken()) return login();
  try {
    state.me = await get("/api/me");
  } catch (e: any) {
    setToken(null);
    return login(e?.status === 401 ? "That token does not work on this server." : String(e?.message ?? e));
  }
  if ((state.me as any).kind !== "person") { setToken(null); return login("Use a person token, not a thread token."); }
  layout();
  Object.assign(state, readHash());
  await refreshProjects();
  // Open the first live project; an archived project opens only when a person picks it.
  const first = (state.projects.find((p) => !p.archived) ?? state.projects[0])?.id ?? null;
  if (!state.projectId) state.projectId = first;
  if (state.projectId && !state.projects.some((p) => p.id === state.projectId)) state.projectId = first;
  if (state.projectId) {
    state.threads = await get(`/api/projects/${state.projectId}/threads`);
    threadsByProject.set(state.projectId, state.threads);
    openProject(state.projectId);
  }
  if (state.threadId) state.items = await act(() => get(`/api/threads/${state.threadId}/items`)) ?? [];
  if (!state.threadId && state.pane === "space") state.pane = "main";
  connect();
  onEvent((e) => {
    if (["threads", "projects", "connection"].includes(e.type)) rerender();
    if (e.type === "item" && e.threadId === state.threadId) renderThread(threadEl, e.item);
    if (e.type === "thread" && e.threadId === state.threadId) renderStatus();
  });
  rerender();
}

start();
