/**
 * The core of the SDK of panels: the context, the calls to the client and
 * their answers, the events, the frames of rooms, and the log.
 */

export interface PanelContext {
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
  /** A frame of a room that the panel joined, and the id of the room. */
  room?: number;
  frame?: unknown;
}

export type Listener = (e: { type: string } & Record<string, unknown>) => void;

export class CographError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

let ctx: PanelContext | null = null;
/** The handlers of the frames of each room, by the id of the room. */
export const roomFrames = new Map<number, (frame: unknown) => void>();

/** The context after hello, or null. */
export function contextNow(): PanelContext | null {
  return ctx;
}
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
export const listeners = new Map<string, Set<Listener>>();
let resolveReady: (c: PanelContext) => void = () => {};
export const ready = new Promise<PanelContext>((r) => { resolveReady = r; });

export function call(method: string, args: Record<string, unknown> = {}, transfer: Transferable[] = []): Promise<unknown> {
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

export function onMessage(e: MessageEvent) {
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
  } else if (m.room !== undefined) {
    roomFrames.get(m.room)?.(m.frame);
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
export function report(level: "error" | "warn" | "info", ...args: unknown[]) {
  window.parent.postMessage({ cograph: 1, method: "log", args: { level, text: args.map(text).join(" ") } }, "*");
}

export function need(): PanelContext {
  if (!ctx) throw new Error("the panel has no context yet: await cograph.ready first");
  return ctx;
}

export function projectId(): string {
  const p = need().project;
  if (!p) throw new Error("this view has no project");
  return p.id;
}

export function threadId(): string {
  const t = need().thread;
  if (!t) throw new Error("this view has no thread: the panel is in the project view");
  return t.id;
}

