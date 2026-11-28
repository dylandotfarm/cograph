/**
 * The tab of an extension panel: the frame of the panel, its bridge to the
 * client, and a bar for its last error.
 *
 * The frame loads again when a file of the extension changes, so a person
 * sees the work of the agent at once. An error of the panel goes to the log
 * of the extension, and the bar shows it with a button that gives it to the
 * agent of the view.
 */
import { h, clear, toast, act } from "./dom.js";
import { getToken, post } from "./api.js";
import { state, onEvent, currentProject, currentThread, type Pane } from "./state.js";
import { isPane } from "./panes.js";
import { connectPanel, roomUrl, type Bridge, type BridgeHost } from "./extbridge.js";
import { currentTokens, panelOf } from "./extensions.js";
import { openRender, selectPane, selectThread } from "./main.js";
import { addFileToChat, insertIntoComposer } from "./thread.js";
import { insertIntoProjectChat } from "./projectchat.js";
import { API_VERSION, type ExtInfo, type PanelSpec } from "../api/extensions.js";
import { Ok } from "../api/types.js";

/** The events that the client makes for itself. A panel gets only the events of the server. */
const LOCAL = new Set(["connection", "projects", "threads", "focus-item", "highlight-item", "focus-render", "extensions-loaded"]);

/** The state of one panel tab. */
interface PanelView {
  pane: Pane;
  frame: HTMLIFrameElement | null;
  bridge: Bridge | null;
  version: string;
  tokens: string;
  errBar: HTMLElement;
  body: HTMLElement;
  logs: { level: string; from: string; text: string }[];
  timer: ReturnType<typeof setTimeout> | null;
}

function context(ext: ExtInfo, panel: PanelSpec): Record<string, unknown> {
  const p = currentProject();
  const t = currentThread();
  return {
    apiVersion: API_VERSION,
    me: { name: state.me?.name ?? "", kind: "person" },
    project: p ? { id: p.id, name: p.name } : null,
    thread: t ? { id: t.id, title: t.title, branch: t.branch, kind: t.kind } : null,
    extension: { key: ext.key, name: ext.name, title: ext.title, scope: ext.scope, base: ext.base },
    panel: { id: panel.id, title: panel.title },
    view: t ? "thread" : "project",
    origin: location.origin,
    token: getToken() ?? "",
    tokens: currentTokens(),
  };
}

/** Send the lines of the log to the server, at most once a second. */
function flushLogs(v: PanelView, ext: ExtInfo) {
  if (v.timer) return;
  v.timer = setTimeout(() => {
    v.timer = null;
    const lines = v.logs.splice(0);
    if (lines.length) post(`/api/extensions/${ext.key}/log`, Ok, { lines }).catch(() => {});
  }, 1000);
}

/** Give the error of a panel to the agent of the view: the agent of the thread, or the project agent. */
function sendError(ext: ExtInfo, panel: PanelSpec, text: string) {
  const msg = `The panel "${panel.title}" of the extension "${ext.name}" (${ext.scope}) has an error:\n\n${text.slice(0, 2000)}\n\nRead the log of the extension, and fix it.`;
  const t = state.threadId;
  act(async () => {
    if (t) await post(`/api/threads/${t}/messages`, Ok, { text: msg });
    else await post(`/api/projects/${state.projectId}/agent`, Ok, { text: msg });
  }, "the error went to the agent");
}

function showError(v: PanelView, ext: ExtInfo, panel: PanelSpec, text: string) {
  v.errBar.hidden = false;
  clear(v.errBar,
    h("span.err", null, `✕ ${text.split("\n")[0].slice(0, 200)}`),
    h("span.spacer"),
    h("button.small", { onclick: () => sendError(ext, panel, text), title: "give the error to the agent of this view" }, "→ agent"),
    h("button.small.link", { onclick: () => { v.errBar.hidden = true; } }, "×"));
}

function host(v: PanelView, ext: ExtInfo, panel: PanelSpec): BridgeHost {
  return {
    token: getToken() ?? "",
    context: () => context(ext, panel),
    toast: (text, kind) => toast(text, kind),
    open: (kind, id) => {
      if (kind === "render") openRender(id);
      else if (kind === "thread") void selectThread(id);
      else if (isPane(id)) selectPane(id);
    },
    log: (level, text) => {
      v.logs.push({ level, from: `panel:${panel.id}`, text });
      flushLogs(v, ext);
      if (level === "error") showError(v, ext, panel, text);
    },
    roomUrl: (name) => roomUrl(ext.key, state.projectId, name, getToken() ?? ""),
    chat: ({ file, text }) => {
      if (state.threadId) {
        if (file) addFileToChat(file);
        if (text) insertIntoComposer(text);
      } else {
        if (file) toast("open a thread to put a file into its chat", "error");
        if (text) insertIntoProjectChat(text);
      }
    },
  };
}

/** Make the frame of the panel, and connect it. A frame that is there goes first. */
function load(v: PanelView, ext: ExtInfo, panel: PanelSpec) {
  v.bridge?.dispose();
  v.errBar.hidden = true;
  const frame = h("iframe.ext-frame", { sandbox: "allow-scripts allow-forms allow-modals allow-popups allow-downloads", title: panel.title }) as HTMLIFrameElement;
  v.bridge = connectPanel(frame, host(v, ext, panel));
  frame.src = `${ext.base}${panel.entry}?v=${ext.version}`;
  v.frame = frame;
  v.version = ext.version;
  v.tokens = JSON.stringify(currentTokens());
  clear(v.body, frame);
}

function problemsView(ext: ExtInfo): HTMLElement {
  return h("div.scroll.ext-problems", null,
    h("div.ov-title", null, `${ext.title} does not load`),
    ext.problems.map((p) => h(`div.${p.level === "error" ? "err" : "warn"}`, null, `${p.file}: ${p.message}`)));
}

/** Load the frame again when the files of the extension change, and give it the new theme. */
function refresh(v: PanelView) {
  const found = panelOf(v.pane);
  if (!found) { v.bridge?.dispose(); v.bridge = null; clear(v.body, h("div.empty", null, "The panel is gone.")); return; }
  const { ext, panel } = found;
  if (!ext.ok) { v.bridge?.dispose(); v.bridge = null; v.frame = null; v.version = ext.version; clear(v.body, problemsView(ext)); return; }
  if (ext.version !== v.version || !v.frame) { load(v, ext, panel); return; }
  const tokens = currentTokens();
  if (JSON.stringify(tokens) !== v.tokens) { v.tokens = JSON.stringify(tokens); v.bridge?.tokens(tokens); }
}

export function mountExtPanel(el: HTMLElement, pane: Pane): () => void {
  const v: PanelView = { pane, frame: null, bridge: null, version: "", tokens: "", errBar: h("div.ext-err"), body: h("div.ext-body"), logs: [], timer: null };
  v.errBar.hidden = true;
  clear(el, h("div.ext-panel", null, v.errBar, v.body));
  refresh(v);
  const off = onEvent((e) => {
    if (e.type === "extensions-loaded") { refresh(v); return; }
    if (LOCAL.has(e.type)) return;
    if (e.projectId && e.projectId !== state.projectId) return;
    v.bridge?.event(e);
  });
  return () => { off(); v.bridge?.dispose(); if (v.timer) clearTimeout(v.timer); };
}
