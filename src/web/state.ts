/**
 * The client state, and the events from the server that change it.
 */
import * as z from "zod/mini";
import { get, getToken } from "./api.js";
import { type Item, type Me as ApiMe, ProjectInfo, type Scope, ServerEvent, Thread } from "../api/types.js";
import { checkAnswer } from "../api/check.js";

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
  | (Scope & { type: "focus-render"; renderId: string });

/** Each event that a listener of onEvent gets: from the server, or from the client itself. */
export type ClientEvent = ServerEvent | LocalEvent;

/** What the right column shows: the space of the open thread, or a view of the project. */
export type Pane = "space" | "main" | "changes" | "assets" | "merge" | "fleet" | "artifacts";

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
}

export const state: State = {
  me: null, projects: [], projectId: null, threads: [], threadId: null, items: [],
  pane: "space", renderId: null, boardId: null, highlightId: null, connected: false,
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

const PANES: Pane[] = ["space", "main", "changes", "assets", "merge", "fleet", "artifacts"];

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
  if (pane && PANES.includes(pane as Pane)) out.pane = pane as Pane;
  return out;
}
