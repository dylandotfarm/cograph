/**
 * The bridge between the client and the frame of an extension panel.
 *
 * The frame has no origin, so it cannot call the API. It posts a call to the
 * client; the client checks the call, does it with the login of the person,
 * and posts the answer back. The SDK in the frame (src/extsdk/cograph.ts)
 * makes its whole API from these few calls:
 *
 *   hello    the context: the person, the project, the thread, the extension, the theme
 *   api      a call of the JSON API, a path under /api/
 *   bytes    the bytes of a file of the API
 *   upload   a POST of a file
 *   toast    a short message in the client
 *   open     open a render, a thread or a tab
 *   log      a line for the log of the extension
 *
 * The page of the client and the host page of `cograph ext shot` both use
 * this module, so it reads nothing from the state of the client.
 */

/** What the bridge needs from the page that holds the frame. */
export interface BridgeHost {
  token: string;
  /** The context that the panel gets at hello. */
  context(): Record<string, unknown>;
  toast(text: string, kind: "info" | "error"): void;
  open(kind: "render" | "thread" | "tab", id: string): void;
  log(level: "error" | "warn" | "info", text: string): void;
}

interface Call {
  cograph: 1;
  id?: number;
  method: string;
  args?: Record<string, unknown>;
}

function isCall(v: unknown): v is Call {
  return typeof v === "object" && v !== null && (v as { cograph?: unknown }).cograph === 1 && typeof (v as { method?: unknown }).method === "string";
}

class CallError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function apiPath(v: unknown): string {
  const p = String(v ?? "");
  if (!p.startsWith("/api/")) throw new CallError("a panel calls only paths under /api/", 400);
  return p;
}

async function answerOf(res: Response): Promise<unknown> {
  const t = await res.text();
  let data: unknown = t;
  try { data = JSON.parse(t); } catch { /* the answer is text */ }
  if (!res.ok) {
    const err = typeof data === "object" && data !== null && "error" in data ? String((data as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new CallError(err, res.status);
  }
  return data;
}

async function apiCall(host: BridgeHost, a: Record<string, unknown>): Promise<unknown> {
  const method = String(a.method ?? "GET").toUpperCase();
  const body = a.body === undefined ? undefined : JSON.stringify(a.body);
  const res = await fetch(apiPath(a.path), { method, headers: { authorization: `Bearer ${host.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body });
  return answerOf(res);
}

async function bytesCall(host: BridgeHost, a: Record<string, unknown>): Promise<ArrayBuffer> {
  const res = await fetch(apiPath(a.path), { headers: { authorization: `Bearer ${host.token}` } });
  if (!res.ok) throw new CallError(`HTTP ${res.status}`, res.status);
  return res.arrayBuffer();
}

async function uploadCall(host: BridgeHost, a: Record<string, unknown>): Promise<unknown> {
  if (!(a.data instanceof ArrayBuffer)) throw new CallError("give the file as an ArrayBuffer", 400);
  const res = await fetch(apiPath(a.path), { method: "POST", headers: { authorization: `Bearer ${host.token}`, "content-type": String(a.type ?? "application/octet-stream") }, body: a.data });
  return answerOf(res);
}

/** Do one call of the panel. Hello and log have no answer. */
async function handle(host: BridgeHost, frame: HTMLIFrameElement, m: Call): Promise<unknown> {
  const a = m.args ?? {};
  switch (m.method) {
    case "hello": frame.contentWindow?.postMessage({ cograph: 1, context: host.context() }, "*"); return undefined;
    case "log": host.log(a.level === "error" || a.level === "warn" ? a.level : "info", String(a.text ?? "")); return undefined;
    case "api": return apiCall(host, a);
    case "bytes": return bytesCall(host, a);
    case "upload": return uploadCall(host, a);
    case "toast": host.toast(String(a.text ?? ""), a.kind === "error" ? "error" : "info"); return true;
    case "open": {
      const kind = a.kind;
      if (kind !== "render" && kind !== "thread" && kind !== "tab") throw new CallError("open a render, a thread or a tab", 400);
      host.open(kind, String(a.id ?? ""));
      return true;
    }
    default: throw new CallError(`the client has no call "${m.method}"`, 400);
  }
}

export interface Bridge {
  /** Send an event of the server to the panel. */
  event(e: unknown): void;
  /** Send new theme tokens to the panel. */
  tokens(t: Record<string, string>): void;
  dispose(): void;
}

/** Connect a frame to the client. Call it before the frame loads, so the hello of the panel finds it. */
export function connectPanel(frame: HTMLIFrameElement, host: BridgeHost): Bridge {
  const onMessage = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || !isCall(e.data)) return;
    const m = e.data;
    handle(host, frame, m).then((value) => {
      if (m.id === undefined) return;
      const transfer = value instanceof ArrayBuffer ? [value] : [];
      frame.contentWindow?.postMessage({ cograph: 1, id: m.id, ok: true, value }, "*", transfer);
    }, (err: unknown) => {
      if (m.id === undefined) return;
      const status = err instanceof CallError ? err.status : 0;
      frame.contentWindow?.postMessage({ cograph: 1, id: m.id, ok: false, error: err instanceof Error ? err.message : String(err), status }, "*");
    });
  };
  window.addEventListener("message", onMessage);
  return {
    event: (e) => frame.contentWindow?.postMessage({ cograph: 1, event: e }, "*"),
    tokens: (t) => frame.contentWindow?.postMessage({ cograph: 1, tokens: t }, "*"),
    dispose: () => window.removeEventListener("message", onMessage),
  };
}
