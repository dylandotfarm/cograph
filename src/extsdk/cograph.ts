/**
 * The SDK of extension panels: the script /ext-sdk/cograph.js, which each
 * panel page loads. It sets `window.cograph`.
 *
 * A panel runs in a sandboxed frame with no origin, so it cannot call the
 * API itself. It asks the client through postMessage, and the client calls
 * the API with the login of the person. The client gives only a few
 * primitives (the context, a call of the API, the bytes of a file, an
 * upload, a toast, a tab to open, a log line, the composer, and the frames
 * of a room); this SDK makes the rest from them. cograph serves this file, so each panel gets the SDK of the cograph
 * that runs it. web/ext-sdk/cograph.d.ts is its type file: keep the two the
 * same.
 */
import type { ExtRun } from "../api/extensions.js";
import { API_VERSION } from "../api/extversion.js";
import { call, contextNow, listeners, need, onMessage, projectId, ready, report, threadId, type Listener, type PanelContext } from "./core.js";
import { joinRoom, sharedDoc } from "./rooms.js";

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
  get context(): PanelContext | null { return contextNow(); },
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
  room: joinRoom,
  sharedDoc,
  rooms: {
    list: () => api.get(`/api/extensions/${need().extension.key}/rooms${q({ project: need().project?.id })}`),
    remove: (name: string) => api.delete(`/api/extensions/${need().extension.key}/rooms/${encodeURIComponent(name)}${q({ project: need().project?.id })}`),
  },
  chat: {
    /** Put a file (a region of a board as a PNG, a document) into the composer of the thread. */
    attach: async (file: Blob, name: string) => call("chat", { data: await file.arrayBuffer(), name, type: file.type || "application/octet-stream" }),
    /** Put words into the composer: a reference, a quote. */
    insert: (text: string) => call("chat", { text }),
  },
  mentions: {
    /** Give items to the @ menu of the chat. An item with the id of an item that is there takes its place. */
    set: (items: unknown[], opts: { replace?: boolean } = {}) => api.post(`/api/extensions/${need().extension.key}/items`, { project: projectId(), items, replace: opts.replace === true }),
    remove: (id: string) => api.delete(`/api/extensions/${need().extension.key}/items/${encodeURIComponent(id)}${q({ project: projectId() })}`),
  },
  assets: {
    /** Put a file into the asset store of the project. The answer has its hash, for the image of an item. */
    upload: async (file: Blob, name: string) => call("upload", { path: `/api/projects/${projectId()}/assets${q({ name })}`, data: await file.arrayBuffer(), type: file.type || "application/octet-stream" }),
  },
  artifacts: {
    list: () => api.get(`/api/projects/${projectId()}/artifacts`),
    fileUrl: (id: string) => url(`/api/artifacts/${id}/file`),
    /** A zip artifact as a website: the address of its index.html, for a frame. */
    site: async (id: string) => {
      const s = await api.get(`/api/artifacts/${id}/site`) as { url: string; entry: string | null };
      return { url: `${need().origin}${s.url}${s.entry ?? ""}`, base: `${need().origin}${s.url}`, entry: s.entry };
    },
  },
};

window.addEventListener("message", onMessage);
window.addEventListener("error", (e) => report("error", e.error ?? e.message, e.filename ? `at ${e.filename}:${e.lineno}` : ""));
window.addEventListener("unhandledrejection", (e) => report("error", "unhandled rejection:", e.reason));
Object.defineProperty(window, "cograph", { value: cograph });
window.parent.postMessage({ cograph: 1, method: "hello", args: {} }, "*");
