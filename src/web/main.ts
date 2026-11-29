/**
 * The cograph client. The layout is a terminal UI in a browser window: panels
 * of monospace cells with box-drawing borders. On the left are the projects
 * and the threads; in the middle is the conversation of the open thread; on
 * the right are the tabs of that thread, with the space where its work is
 * reviewed. When no thread is open, the middle is the chat of the project
 * agent, and the right column has the tabs of the project. Media get pixel panes inside the cells.
 */
import * as z from "zod/mini";
import { setToken, get, getToken, api, ApiError } from "./api.js";
import { h, clear, act } from "./dom.js";
import { post } from "./api.js";
import { state, connect, refreshProjects, refreshThreads, threadsByProject, onEvent, writeHash, readHash, currentProject, emitLocal, panesOf, paneFor, rememberPane, fitPane, type Me, type Pane } from "./state.js";
import { Item, Joined, Me as ApiMe, Ok, Thread } from "../api/types.js";
import { errorMessage, errorStatus } from "../node/errors.js";
import { renderSidebar, openProject } from "./sidebar.js";
import { renderThread, resetThreadView } from "./thread.js";
import { projectChatEvent } from "./projectchat.js";
import { mountSpace } from "./space.js";
import { mountMain } from "./mainview.js";
import { mountArtifacts } from "./panels.js";
import { mountAssets } from "./assets.js";
import { mountFleet } from "./fleet.js";
import { mountMachine } from "./machine.js";
import { watchServerVersion } from "./version.js";
import { mountOverview } from "./overview.js";
import { hasPane, paneView } from "./panes.js";
import { extsReady, loadExtensions, syncExtensions, watchExtensions } from "./extensions.js";
import { mountExtPanel } from "./extpanel.js";
import { mountExtensions } from "./extmanager.js";

let sidebarEl: HTMLElement, threadEl: HTMLElement, paneEl: HTMLElement, paneHead: HTMLElement;
let unmountPane: (() => void) | null = null;
let paneKey = "";

function layout() {
  const app = document.getElementById("app")!;
  sidebarEl = h("aside.col.sidebar");
  threadEl = h("main.col.thread");
  paneHead = h("div.pane-head");
  paneEl = h("div.pane");
  const mediaEl = h("section.col.media", null, paneHead, paneEl);
  const resizer = h("div.resizer", { title: "drag to resize" });
  let dragging = false;
  resizer.addEventListener("pointerdown", (e) => { dragging = true; resizer.setPointerCapture(e.pointerId); });
  resizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const w = Math.max(300, Math.min(window.innerWidth - 600, e.clientX - sidebarEl.getBoundingClientRect().width));
    document.documentElement.style.setProperty("--thread-w", `${w}px`);
  });
  resizer.addEventListener("pointerup", () => { dragging = false; });
  clear(app, h("div.frame", null, h("div.cols", null, sidebarEl, threadEl, resizer, mediaEl)));
}

/** Open the project view: the chat of the project, and the tabs of the project on the right. */
export function selectProject(id: string | null) {
  if (state.projectId === id) {
    if (state.threadId) selectThread(null);
    return;
  }
  state.projectId = id;
  state.threadId = null;
  state.machine = null;
  state.mainTarget = null;
  state.items = [];
  state.renderId = null;
  state.boardId = null;
  state.threads = (id && threadsByProject.get(id)) || [];
  state.pane = paneFor(id, null);
  refreshThreads();
  rerender();
}

export async function selectThread(id: string | null) {
  state.threadId = id;
  state.machine = null;
  state.items = [];
  state.pane = paneFor(state.projectId, id);
  rerender();
  if (id) {
    const items = await get(`/api/threads/${id}/items`, z.array(Item));
    if (state.threadId !== id) return;
    state.items = items;
    resetThreadView();
    renderThread(threadEl);
  }
}

/** Show a tab. A tab that only the project view has opens the project view. */
export function selectPane(pane: Pane) {
  state.machine = null;
  if (!hasPane(state.threadId, pane)) {
    state.threadId = null;
    state.items = [];
  }
  state.pane = pane;
  rememberPane(state.projectId, state.threadId, pane);
  rerender();
}

/** Open the fleet, or the page of one machine of the fleet, in the project view. */
export function openMachine(key: string | null) {
  state.threadId = null;
  state.items = [];
  state.pane = "fleet";
  rememberPane(state.projectId, null, "fleet");
  state.machine = key;
  rerender();
}

/** Open the main tab on one render target. */
export function openMainTarget(target: string) {
  state.mainTarget = target;
  selectPane("main");
}

/** Open a render of the open thread in its space. */
export function openRender(renderId: string) {
  state.renderId = renderId;
  if (state.pane !== "space") selectPane("space");
  emitLocal({ type: "focus-render", renderId });
}

/** Take the tab out of the right column. The next renderPane mounts a tab again. */
function clearPane() {
  paneKey = "";
  unmountPane?.();
  unmountPane = null;
  paneEl.replaceChildren();
}

/** The tabs of the right column: the tabs of the thread view, or the tabs of the project view. */
function renderPaneHead() {
  const p = currentProject();
  paneHead.hidden = !p;
  if (!p) return;
  const tab = (id: Pane, label: string) => h(`button.link${state.pane === id ? ".on" : ""}`, { onclick: () => selectPane(id) }, label);
  clear(paneHead,
    h("div.pviews", null, panesOf(state.threadId).map((v) => tab(v.id, v.label))),
    h("span.spacer"),
    state.threadId ? null : h("button.link.dim", {
      title: p.archived ? "show the project in the list again" : "move the project to the archived projects; it keeps its threads and its files",
      onclick: () => act(() => post(`/api/projects/${p.id}/archive`, Ok, { archived: !p.archived })),
    }, p.archived ? "unarchive project" : "archive project"));
}

function renderPane() {
  // The tab of a panel waits for the list of extensions of this view: the panel may be in another project only.
  if (state.pane.startsWith("ext:") && !extsReady()) { clearPane(); return; }
  state.pane = fitPane(state.threadId, state.pane);
  const key = `${state.projectId}|${state.threadId}|${state.pane}|${state.machine}`;
  if (key === paneKey) return;
  clearPane();
  paneKey = key;
  const view = paneView(state);
  if (view === "machine" && state.machine) { unmountPane = mountMachine(paneEl, state.machine); return; }
  if (view === "empty") {
    paneEl.append(h("div.empty", null, "Pick a project on the left, or make one."));
    return;
  }
  const pane = state.pane;
  if (pane.startsWith("ext:")) { unmountPane = mountExtPanel(paneEl, pane); return; }
  const builtin = { space: mountSpace, overview: mountOverview, main: mountMain, assets: mountAssets, fleet: mountFleet, artifacts: mountArtifacts, extensions: mountExtensions };
  const m = builtin[pane as keyof typeof builtin];
  unmountPane = m(paneEl) ?? null;
}

export function rerender() {
  if (!state.me) return;
  syncExtensions();
  renderSidebar(sidebarEl);
  renderThread(threadEl);
  renderPane();
  renderPaneHead();
  writeHash();
}

function login(message?: string) {
  const app = document.getElementById("app")!;
  const input = h("input.input", { type: "password", placeholder: "join token", autofocus: true }) as HTMLInputElement;
  const go = async () => {
    const t = input.value.trim();
    if (!t) return;
    if (!await useToken(t)) return;
    await start();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  clear(app, h("div.login", null,
    h("pre.logo", null, "┌─────────────┐\n│   cograph   │\n└─────────────┘"),
    h("p", null, "Give the join token of the fleet, or a login token. The server prints its link when it starts, and the fleet view of a client that joined shows the join token."),
    message ? h("p.err", null, message) : null,
    input, h("button.primary", { onclick: go }, "log in")));
}

/**
 * Log in with a token. A login token (cgu_…) is used as it is. Any other token
 * is the join token of the fleet: the server makes a client for this host and
 * gives back a login token for it.
 */
async function useToken(t: string): Promise<boolean> {
  if (t.startsWith("cgu_")) { setToken(t); return true; }
  try {
    const r = await api("POST", "/api/join", Joined, {}, t);
    setToken(r.token);
    return true;
  } catch (e) {
    setToken(null);
    login(errorStatus(e) === 401 ? "That join token does not work on this server." : errorMessage(e));
    return false;
  }
}

/** The client of a person token. A thread token is not a person. The server gives each person a userId. */
function isPerson(me: ApiMe): me is Me {
  return me.kind === "person";
}

async function start() {
  const fromUrl = new URLSearchParams(location.search).get("token");
  if (fromUrl) history.replaceState(null, "", location.pathname + location.hash);
  const saved = getToken() ?? localStorage.getItem("cograph_token");
  // A client that joined before keeps its login, so the join link does not make a second login.
  if (fromUrl && (fromUrl.startsWith("cgu_") || !saved)) { if (!await useToken(fromUrl)) return; }
  else if (saved) setToken(saved);
  if (!getToken()) return login();
  let me = await get("/api/me", ApiMe).catch((e: unknown) => e as ApiError);
  if (me instanceof ApiError && me.status === 401 && fromUrl && !fromUrl.startsWith("cgu_") && saved) {
    // The saved login is gone from the server: join again with the token of the link.
    if (!await useToken(fromUrl)) return;
    me = await get("/api/me", ApiMe).catch((e: unknown) => e as ApiError);
  }
  if (me instanceof Error) {
    setToken(null);
    return login((me as ApiError).status === 401 ? "That token does not work on this server." : me.message);
  }
  if (!isPerson(me)) { setToken(null); return login("Use a person token, not a thread token."); }
  state.me = me;
  layout();
  const hash = readHash();
  Object.assign(state, hash);
  await refreshProjects();
  // Open the first live project; an archived project opens only when a person picks it.
  const first = (state.projects.find((p) => !p.archived) ?? state.projects[0])?.id ?? null;
  if (!state.projectId) state.projectId = first;
  if (state.projectId && !state.projects.some((p) => p.id === state.projectId)) state.projectId = first;
  if (state.projectId) {
    state.threads = await get(`/api/projects/${state.projectId}/threads`, z.array(Thread));
    threadsByProject.set(state.projectId, state.threads);
    openProject(state.projectId);
  }
  if (state.threadId) state.items = await act(() => get(`/api/threads/${state.threadId}/items`, z.array(Item))) ?? [];
  // The tabs of the panels of extensions must be known before the tab of the address is chosen.
  await loadExtensions();
  state.pane = hash.pane ? fitPane(state.threadId, hash.pane) : paneFor(state.projectId, state.threadId);
  watchExtensions();
  watchServerVersion(me.server.commit);
  connect();
  onEvent((e) => {
    if (["threads", "projects", "connection"].includes(e.type)) rerender();
    if (e.type === "item" && e.threadId === state.threadId) renderThread(threadEl, e.item);
    if (e.type === "project-chat" || e.type === "project-chat-busy") projectChatEvent(e);
    if (e.type === "extensions-loaded") { renderPane(); renderPaneHead(); writeHash(); }
    if (e.type === "rename") {
      // The rows of past work now show the new name.
      if (state.me && state.me.name === e.from) state.me.name = e.to;
      paneKey = "";
      refreshThreads();
      if (state.threadId) get(`/api/threads/${state.threadId}/items`, z.array(Item)).then((items) => { state.items = items; renderThread(threadEl); }).catch(() => {});
      rerender();
    }
  });
  rerender();
}

start();
