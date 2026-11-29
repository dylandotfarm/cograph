/**
 * The client state, and the events from the server that change it.
 */
import * as z from "zod/mini";
import { get, getToken } from "./api.js";
import { type Item, type Me as ApiMe, ProjectInfo, type Scope, ServerEvent, Thread } from "../api/types.js";
import { checkAnswer } from "../api/check.js";
import { fitPaneOf, hasPane, homePane, isPane, logPane, viewKeyOf, type Pane } from "./panes.js";

export { PROJECT_PANES, THREAD_PANES, panesOf, type Pane } from "./panes.js";

/** The client of this browser: GET /api/me for a person. */
export type Me = ApiMe & { kind: "person"; userId: string };

/** An event that the client makes for itself, not the server. */
export type LocalEvent =
  | (Scope & { type: "connection" })
  | (Scope & { type: "projects" })
  | (Scope & { type: "threads" })
  /** Open a card of the space. */
  | (Scope & { type: "focus-item"; itemId: string })
  /** Move the view of the space to a card, and mark it. */
  | (Scope & { type: "highlight-item"; itemId: string })
  /** Open a render in the space. */
  | (Scope & { type: "focus-render"; renderId: string })
  /** The list of extensions of the view loaded. */
  | (Scope & { type: "extensions-loaded" });

/** Each event that a listener of onEvent gets: from the server, or from the client itself. */
export type ClientEvent = ServerEvent | LocalEvent;

/** The last tab of each kind of view: for a view that has no tab in the log. */
const lastPane: { thread: Pane; project: Pane } = { thread: "space", project: "overview", ...readLastPane() };

/** The last tab of each project and each thread. */
const paneLog = readPaneLog();

function readLastPane(): Partial<{ thread: Pane; project: Pane }> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem("cograph-last-pane") ?? "{}");
    if (!v || typeof v !== "object") return {};
    const out: Partial<{ thread: Pane; project: Pane }> = {};
    for (const view of ["thread", "project"] as const) {
      const pane: unknown = (v as Record<string, unknown>)[view];
      if (isPane(pane) && hasPane(view === "thread" ? "-" : null, pane)) out[view] = pane;
    }
    return out;
  } catch { return {}; }
}

function readPaneLog(): Map<string, Pane> {
  const log = new Map<string, Pane>();
  try {
    const v: unknown = JSON.parse(localStorage.getItem("cograph-pane-log") ?? "[]");
    if (!Array.isArray(v)) return log;
    for (const e of v) if (Array.isArray(e) && typeof e[0] === "string" && isPane(e[1])) log.set(e[0], e[1]);
  } catch { /* an old or broken log starts empty */ }
  return log;
}

/**
 * The tab to show when a view opens: the tab that the log has for that
 * project or thread, else the last tab of that kind of view. The tab of a
 * panel can be in the log before the list of extensions loads; renderPane
 * checks it when the list is there.
 */
export function paneFor(projectId: string | null, threadId: string | null): Pane {
  const key = viewKeyOf(projectId, threadId);
  const logged = key ? paneLog.get(key) : undefined;
  if (logged) return logged;
  // A panel of an extension can be in one project only, so a view with no tab in the log opens a tab of cograph.
  const last = threadId ? lastPane.thread : lastPane.project;
  return last.startsWith("ext:") ? homePane(threadId) : fitPaneOf(threadId, last, lastPane);
}

/** Keep the tab of the view that shows, so that the view opens on it the next time. */
export function rememberPane(projectId: string | null, threadId: string | null, pane: Pane) {
  if (!hasPane(threadId, pane)) return;
  lastPane[threadId ? "thread" : "project"] = pane;
  localStorage.setItem("cograph-last-pane", JSON.stringify(lastPane));
  const key = viewKeyOf(projectId, threadId);
  if (!key) return;
  logPane(paneLog, key, pane);
  localStorage.setItem("cograph-pane-log", JSON.stringify([...paneLog]));
}

/** The tab to show: the pane when the view has it, else the last tab of the view, else its first tab. */
export function fitPane(threadId: string | null, pane: Pane): Pane {
  return fitPaneOf(threadId, pane, lastPane);
}

export interface State {
  me: Me | null;
  projects: ProjectInfo[];
  projectId: string | null;
  threads: Thread[];
  threadId: string | null;
  items: Item[];
  pane: Pane;
  /** A render to open in the space when it shows. */
  renderId: string | null;
  /** The board that a board view shows. */
  boardId: string | null;
  /** A card to show in the space when the space has loaded. */
  highlightId: string | null;
  connected: boolean;
  /** The key of the machine whose page the fleet page shows, or null for the fleet itself. */
  machine: string | null;
  /** The render target that the main tab shows, or null for the first target. */
  mainTarget: string | null;
}

export const state: State = {
  me: null, projects: [], projectId: null, threads: [], threadId: null, items: [],
  pane: "space", renderId: null, boardId: null, highlightId: null, connected: false, machine: null,
  mainTarget: null,
};

type Listener = (e: ClientEvent) => void;
const listeners = new Set<Listener>();

export function onEvent(f: Listener): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function emitLocal(e: ClientEvent) {
  for (const f of listeners) f(e);
}

let ws: WebSocket | null = null;

/** The event of a message of the WebSocket, or null when the message is not an event that this client knows. */
function readEvent(text: unknown): ServerEvent | null {
  let data: unknown;
  try { data = JSON.parse(String(text)); } catch { return null; }
  const r = checkAnswer(ServerEvent, data);
  if (r.ok) return r.data;
  console.warn(`cograph: the WebSocket sent an event that is not correct: ${r.problem}`);
  return null;
}

export function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(getToken() ?? "")}`);
  ws.onopen = () => { state.connected = true; emitLocal({ type: "connection" }); };
  ws.onclose = () => {
    state.connected = false;
    emitLocal({ type: "connection" });
    setTimeout(connect, 1500);
  };
  ws.onmessage = (m) => {
    const e = readEvent(m.data);
    if (!e) return;
    if (e.type === "item" && e.threadId === state.threadId) {
      const i = state.items.findIndex((x) => x.id === e.item.id);
      if (i >= 0) state.items[i] = e.item;
      else state.items.push(e.item);
    }
    if (e.type === "thread" && (e.projectId === state.projectId || threadsByProject.has(e.projectId))) refreshThreads(e.projectId);
    if (e.type === "project") refreshProjects();
    emitLocal(e);
  };
}

export async function refreshProjects() {
  state.projects = await get("/api/projects", z.array(ProjectInfo));
  emitLocal({ type: "projects" });
}

/** The threads of each project that the sidebar shows. The open project keeps its list in state.threads too. */
export const threadsByProject = new Map<string, Thread[]>();

const threadsTimers = new Map<string, number>();
export function refreshThreads(projectId: string | null = state.projectId) {
  if (!projectId || threadsTimers.has(projectId)) return;
  threadsTimers.set(projectId, window.setTimeout(async () => {
    threadsTimers.delete(projectId);
    const threads = await get(`/api/projects/${projectId}/threads`, z.array(Thread)).catch(() => null);
    if (!threads) return;
    threadsByProject.set(projectId, threads);
    if (projectId === state.projectId) state.threads = threads;
    emitLocal({ type: "threads" });
  }, 100));
}

export function currentThread(): Thread | null {
  return state.threads.find((t) => t.id === state.threadId) ?? null;
}

export function currentProject(): ProjectInfo | null {
  return state.projects.find((p) => p.id === state.projectId) ?? null;
}


/** The address in the location bar: #/<project>/<thread>/<pane>. */
export function writeHash() {
  const parts = [state.projectId ?? "", state.threadId ?? "-", state.pane];
  const h = "#/" + parts.join("/");
  if (location.hash !== h) history.replaceState(null, "", h);
}

export function readHash(): Partial<State> {
  const [p, t, pane] = location.hash.replace(/^#\/?/, "").split("/");
  const out: Partial<State> = {};
  if (p) out.projectId = p;
  if (t && t !== "-") out.threadId = t;
  if (isPane(pane)) out.pane = pane;
  return out;
}
