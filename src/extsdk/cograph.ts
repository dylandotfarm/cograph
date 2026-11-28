/**
 * The SDK of extension panels: the script /ext-sdk/cograph.js, which each
 * panel page loads. It sets `window.cograph`.
 *
 * A panel runs in a sandboxed frame with no origin, so it cannot call the
 * API itself. It asks the client through postMessage, and the client calls
 * the API with the login of the person. The client gives only a few
 * primitives (the context, a call of the API, the bytes of a file, an
 * upload, a toast, a tab to open, a log line); this SDK makes the rest from
 * them. cograph serves this file, so each panel gets the SDK of the cograph
 * that runs it. web/ext-sdk/cograph.d.ts is its type file: keep the two the
 * same.
 */
import type { ExtRun } from "../api/extensions.js";
import { API_VERSION } from "../api/extensions.js";

interface PanelContext {
  apiVersion: number;
  me: { name: string; kind: string };
  project: { id: string; name: string } | null;
  thread: { id: string; title: string; branch: string; kind: string } | null;
  extension: { key: string; name: string; title: string; scope: string; base: string };
  panel: { id: string; title: string };
  view: "project" | "thread";
  origin: string;
  token: string;
  tokens: Record<string, string>;
}

/** A message from the client: an answer to a call, an event of the server, the context, or new theme tokens. */
interface HostMessage {
  cograph: 1;
  id?: number;
  ok?: boolean;
  value?: unknown;
  error?: string;
  status?: number;
  context?: PanelContext;
  event?: { type: string };
  tokens?: Record<string, string>;
}

type Listener = (e: { type: string } & Record<string, unknown>) => void;

class CographError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

let ctx: PanelContext | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Map<string, Set<Listener>>();
let resolveReady: (c: PanelContext) => void = () => {};
const ready = new Promise<PanelContext>((r) => { resolveReady = r; });

function call(method: string, args: Record<string, unknown> = {}, transfer: Transferable[] = []): Promise<unknown> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    window.parent.postMessage({ cograph: 1, id, method, args }, "*", transfer);
  });
}

function applyTokens(tokens: Record<string, string>) {
  for (const [k, v] of Object.entries(tokens)) document.documentElement.style.setProperty(k, v);
}

function emit(e: { type: string } & Record<string, unknown>) {
  for (const key of [e.type, "*"]) for (const f of listeners.get(key) ?? []) {
    try { f(e); } catch (err) { report("error", err); }
  }
}

function onMessage(e: MessageEvent) {
  if (e.source !== window.parent) return;
  const m = e.data as HostMessage;
  if (!m || m.cograph !== 1) return;
  if (m.context) {
    ctx = m.context;
    applyTokens(m.context.tokens);
    resolveReady(m.context);
  } else if (m.tokens) {
    applyTokens(m.tokens);
    emit({ type: "theme", tokens: m.tokens });
  } else if (m.event) {
    emit(m.event as { type: string } & Record<string, unknown>);
  } else if (m.id !== undefined) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (!p) return;
    if (m.ok) p.resolve(m.value);
    else p.reject(new CographError(m.error ?? "the call failed", m.status ?? 0));
  }
}

function text(v: unknown): string {
  if (v instanceof Error) return v.stack ?? v.message;
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** Send a line to the log of the extension. The agent reads it with `cograph ext logs`. */
function report(level: "error" | "warn" | "info", ...args: unknown[]) {
  window.parent.postMessage({ cograph: 1, method: "log", args: { level, text: args.map(text).join(" ") } }, "*");
}

function need(): PanelContext {
  if (!ctx) throw new Error("the panel has no context yet: await cograph.ready first");
  return ctx;
}

function projectId(): string {
  const p = need().project;
  if (!p) throw new Error("this view has no project");
  return p.id;
}

function threadId(): string {
  const t = need().thread;
  if (!t) throw new Error("this view has no thread: the panel is in the project view");
  return t.id;
}

const api = {
  request: (method: string, path: string, body?: unknown) => call("api", { method, path, body }),
  get: (path: string) => call("api", { method: "GET", path }),
  post: (path: string, body: unknown = {}) => call("api", { method: "POST", path, body }),
  delete: (path: string) => call("api", { method: "DELETE", path }),
};

/** An absolute address of the API with the login, for the src of an <img>, a <video> or a link. */
function url(path: string): string {
  const c = need();
  return `${c.origin}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(c.token)}`;
}

function q(params: Record<string, string | null | undefined>): string {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return s ? `?${s}` : "";
}

/** The thread of a file call: the thread of the view, unless the call asks for main. */
function sourceThread(from?: "main" | "thread"): string | null {
  return from === "main" ? null : need().thread?.id ?? null;
}

async function runAction(action: string, input: unknown = {}): Promise<ExtRun & { url: (file: string) => string }> {
  const c = need();
  const run = await api.post(`/api/extensions/${c.extension.key}/actions/${action}`, { input, thread: c.thread?.id, project: c.project?.id }) as ExtRun;
  return { ...run, url: (file: string) => url(`${run.base}${file.split("/").map(encodeURIComponent).join("/")}`) };
}

async function addToSpace(file: Blob, name: string, opts: { title?: string; note?: string } = {}) {
  return call("upload", { path: `/api/threads/${threadId()}/space/file${q({ name, title: opts.title, note: opts.note })}`, data: await file.arrayBuffer(), type: file.type || "application/octet-stream" });
}

const cograph = {
  version: API_VERSION,
  ready,
  get context(): PanelContext | null { return ctx; },
  api,
  url,
  bytes: (path: string) => call("bytes", { path }) as Promise<ArrayBuffer>,
  upload: async (path: string, file: Blob) => call("upload", { path, data: await file.arrayBuffer(), type: file.type || "application/octet-stream" }),
  on(type: string, f: Listener) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(f);
    return () => listeners.get(type)?.delete(f);
  },
  toast: (message: string, kind: "info" | "error" = "info") => call("toast", { text: message, kind }),
  open: {
    render: (id: string) => call("open", { kind: "render", id }),
    thread: (id: string) => call("open", { kind: "thread", id }),
    tab: (id: string) => call("open", { kind: "tab", id }),
  },
  log: (...args: unknown[]) => report("info", ...args),
  warn: (...args: unknown[]) => report("warn", ...args),
  error: (...args: unknown[]) => report("error", ...args),
  agent: {
    /** Write to the agent of the thread of the view, or to the project agent. */
    send(message: string, opts: { to?: "thread" | "project" } = {}) {
      const to = opts.to ?? (need().thread ? "thread" : "project");
      return to === "thread" ? api.post(`/api/threads/${threadId()}/messages`, { text: message }) : api.post(`/api/projects/${projectId()}/agent`, { text: message });
    },
  },
  action: runAction,
  data: {
    get: async () => ((await api.get(`/api/extensions/${need().extension.key}/data`)) as { value: unknown }).value,
    set: (value: unknown) => api.post(`/api/extensions/${need().extension.key}/data`, { value }),
  },
  files: {
    list: async (opts: { from?: "main" | "thread" } = {}) => ((await api.get(`/api/projects/${projectId()}/files${q({ thread: sourceThread(opts.from) })}`)) as { files: string[] }).files,
    read: async (path: string, opts: { from?: "main" | "thread" } = {}) => ((await api.get(`/api/projects/${projectId()}/files${q({ path, thread: sourceThread(opts.from) })}`)) as { text: string }).text,
    readJson: async (path: string, opts: { from?: "main" | "thread" } = {}): Promise<unknown> => JSON.parse(await cograph.files.read(path, opts)),
    write: (path: string, content: string, opts: { message?: string } = {}) => api.post(`/api/threads/${threadId()}/files`, { path, text: content, message: opts.message }),
  },
  project: {
    source: (opts: { from?: "main" | "thread" } = {}) => api.get(`/api/projects/${projectId()}/source${q({ thread: sourceThread(opts.from) })}`),
  },
  renders: {
    list: (opts: { thread?: string | null; target?: string; drafts?: boolean } = {}) =>
      api.get(`/api/projects/${projectId()}/renders${q({ thread: opts.thread === undefined ? need().thread?.id : opts.thread, target: opts.target, drafts: opts.drafts ? "1" : undefined })}`),
    videoUrl: (renderId: string) => url(`/api/renders/${renderId}/file/video.mp4`),
    frameUrl: (renderId: string, frame: number) => url(`/api/renders/${renderId}/file/frames/${String(frame).padStart(5, "0")}.jpg`),
    contactUrl: (renderId: string) => url(`/api/renders/${renderId}/file/contact.png`),
  },
  space: {
    add: addToSpace,
    list: () => api.get(`/api/threads/${threadId()}/space`),
  },
};

window.addEventListener("message", onMessage);
window.addEventListener("error", (e) => report("error", e.error ?? e.message, e.filename ? `at ${e.filename}:${e.lineno}` : ""));
window.addEventListener("unhandledrejection", (e) => report("error", "unhandled rejection:", e.reason));
Object.defineProperty(window, "cograph", { value: cograph });
window.parent.postMessage({ cograph: 1, method: "hello", args: {} }, "*");
