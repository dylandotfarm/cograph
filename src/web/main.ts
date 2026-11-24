/**
 * The cograph client. The layout is a terminal UI in a browser window: panels
 * of monospace cells with box-drawing borders. Media (the player, the board,
 * the live preview) get pixel panes inside the cells.
 */
import { setToken, get, getToken } from "./api.js";
import { h, clear, act } from "./dom.js";
import { state, connect, refreshProjects, refreshThreads, onEvent, writeHash, readHash, currentThread, type Tab } from "./state.js";
import { renderSidebar } from "./sidebar.js";
import { renderThread } from "./thread.js";
import { mountReview } from "./review.js";
import { mountBoard } from "./board.js";
import { mountPreview } from "./preview.js";
import { mountChanges, mountAssets, mountMerge, mountTeam, mountExport } from "./panels.js";

const TABS: { id: Tab; label: string; key: string }[] = [
  { id: "review", label: "review", key: "1" },
  { id: "board", label: "board", key: "2" },
  { id: "preview", label: "preview", key: "3" },
  { id: "changes", label: "changes", key: "4" },
  { id: "assets", label: "assets", key: "5" },
  { id: "merge", label: "merge queue", key: "6" },
  { id: "export", label: "export", key: "7" },
  { id: "team", label: "team", key: "8" },
];

let sidebarEl: HTMLElement, threadEl: HTMLElement, mediaEl: HTMLElement, tabsEl: HTMLElement, statusEl: HTMLElement, paneEl: HTMLElement;
let unmountPane: (() => void) | null = null;
let paneKey = "";

function layout() {
  const app = document.getElementById("app")!;
  sidebarEl = h("aside.col.sidebar");
  threadEl = h("main.col.thread");
  tabsEl = h("nav.tabs");
  paneEl = h("div.pane");
  mediaEl = h("section.col.media", null, tabsEl, paneEl);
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
  state.threads = [];
  refreshThreads();
  rerender();
}

export async function selectThread(id: string | null) {
  state.threadId = id;
  state.items = [];
  rerender();
  if (id) {
    state.items = await get(`/api/threads/${id}/items`);
    renderThread(threadEl);
  }
}

export function selectTab(tab: Tab, item?: string | null) {
  state.tab = tab;
  if (tab === "review" && item !== undefined) state.renderId = item;
  if (tab === "board" && item !== undefined) state.boardId = item;
  rerender();
}

function renderTabs() {
  clear(tabsEl, TABS.map((t) => h(`button.tab${state.tab === t.id ? ".on" : ""}`, { onclick: () => selectTab(t.id), title: `alt+${t.key}` }, `${t.key} ${t.label}`)));
}

function renderPane() {
  const key = `${state.projectId}|${state.threadId}|${state.tab}|${state.tab === "review" ? state.renderId : state.tab === "board" ? state.boardId : ""}`;
  if (key === paneKey) return;
  paneKey = key;
  unmountPane?.();
  unmountPane = null;
  paneEl.replaceChildren();
  if (!state.projectId) {
    paneEl.append(h("div.empty", null, "Pick a project on the left, or make one."));
    return;
  }
  const m = { review: mountReview, board: mountBoard, preview: mountPreview, changes: mountChanges, assets: mountAssets, merge: mountMerge, team: mountTeam, export: mountExport }[state.tab];
  unmountPane = m(paneEl) ?? null;
}

function renderStatus() {
  const t = currentThread();
  clear(statusEl,
    h(`span.conn.${state.connected ? "ok" : "bad"}`, null, state.connected ? "● connected " : "○ offline "),
    h("span", null, ` ${state.me?.name ?? ""} (${state.me?.role ?? ""})`),
    t ? h("span.dim", null, ` │ ${t.branch} │ ${t.state} │ ${t.status}`) : null,
    h("span.keys", null, "alt+1…8 tabs · space play · ←/→ step · shift+←/→ 10 frames · i/o loop · [ ] notes"),
  );
}

export function rerender() {
  if (!state.me) return;
  renderSidebar(sidebarEl);
  renderThread(threadEl);
  renderTabs();
  renderPane();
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
  if (!state.projectId && state.projects.length) state.projectId = state.projects[0].id;
  if (state.projectId && !state.projects.some((p) => p.id === state.projectId)) state.projectId = state.projects[0]?.id ?? null;
  if (state.projectId) state.threads = await get(`/api/projects/${state.projectId}/threads`);
  if (state.threadId) state.items = await act(() => get(`/api/threads/${state.threadId}/items`)) ?? [];
  connect();
  onEvent((e) => {
    if (["threads", "projects", "connection"].includes(e.type)) rerender();
    if (e.type === "item" && e.threadId === state.threadId) renderThread(threadEl, e.item);
    if (e.type === "thread" && e.threadId === state.threadId) renderStatus();
  });
  rerender();
  document.addEventListener("keydown", (e) => {
    if (e.altKey && /^[1-8]$/.test(e.key)) {
      e.preventDefault();
      selectTab(TABS[Number(e.key) - 1].id);
    }
  });
}

start();
