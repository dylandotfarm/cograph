/**
 * The client state, and the events from the server that change it.
 */
import { get, getToken } from "./api.js";

export interface Me {
  kind: "person";
  name: string;
  role: "owner" | "artist" | "reviewer";
  server: { agents: boolean; autoReview: boolean; version: string };
}

export type Tab = "review" | "board" | "preview" | "changes" | "assets" | "merge" | "team" | "export";

export interface State {
  me: Me | null;
  projects: any[];
  projectId: string | null;
  threads: any[];
  threadId: string | null;
  items: any[];
  tab: Tab;
  /** The render open in the review tab. */
  renderId: string | null;
  /** The board open in the board tab. */
  boardId: string | null;
  connected: boolean;
}

export const state: State = {
  me: null, projects: [], projectId: null, threads: [], threadId: null, items: [],
  tab: "review", renderId: null, boardId: null, connected: false,
};

type Listener = (e: any) => void;
const listeners = new Set<Listener>();

export function onEvent(f: Listener): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function emitLocal(e: any) {
  for (const f of listeners) f(e);
}

let ws: WebSocket | null = null;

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
    let e: any;
    try { e = JSON.parse(m.data); } catch { return; }
    if (e.type === "item" && e.threadId === state.threadId) {
      const i = state.items.findIndex((x) => x.id === e.item.id);
      if (i >= 0) state.items[i] = e.item;
      else state.items.push(e.item);
    }
    if (e.type === "thread" && e.projectId === state.projectId) refreshThreads();
    if (e.type === "project") refreshProjects();
    emitLocal(e);
  };
}

export async function refreshProjects() {
  state.projects = await get("/api/projects");
  emitLocal({ type: "projects" });
}

let threadsTimer: number | null = null;
export function refreshThreads() {
  if (threadsTimer) return;
  threadsTimer = window.setTimeout(async () => {
    threadsTimer = null;
    if (!state.projectId) return;
    state.threads = await get(`/api/projects/${state.projectId}/threads`);
    emitLocal({ type: "threads" });
  }, 100);
}

export function currentThread(): any | null {
  return state.threads.find((t) => t.id === state.threadId) ?? null;
}

export function currentProject(): any | null {
  return state.projects.find((p) => p.id === state.projectId) ?? null;
}

/** The address in the location bar: #/<project>/<thread>/<tab>/<item>. */
export function writeHash() {
  const parts = [state.projectId ?? "", state.threadId ?? "-", state.tab, state.tab === "review" ? state.renderId ?? "" : state.tab === "board" ? state.boardId ?? "" : ""];
  const h = "#/" + parts.join("/").replace(/\/+$/, "");
  if (location.hash !== h) history.replaceState(null, "", h);
}

export function readHash(): Partial<State> {
  const [p, t, tab, item] = location.hash.replace(/^#\/?/, "").split("/");
  const out: Partial<State> = {};
  if (p) out.projectId = p;
  if (t && t !== "-") out.threadId = t;
  if (tab) out.tab = tab as Tab;
  if (item && tab === "review") out.renderId = item;
  if (item && tab === "board") out.boardId = item;
  return out;
}
