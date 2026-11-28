/**
 * The chat of the project agent: the middle column of the project view. The
 * project agent works on the threads, the merge queue, the
 * assets, the artifacts and the fleet, when a person asks it in words.
 */
import { h, clear, act, toast, ago, md } from "./dom.js";
import { get, post } from "./api.js";
import { state, currentProject, type ClientEvent } from "./state.js";
import { errorMessage } from "../node/errors.js";
import { Ok, ProjectChatLog, type ProjectMessage } from "../api/types.js";

/** The chat that shows. The view paints again on each event, and keeps its elements. */
interface ProjectChatView {
  projectId: string;
  root: HTMLElement;
  log: HTMLElement;
  composer: HTMLElement;
  messages: ProjectMessage[];
  busy: boolean;
}

let view: ProjectChatView | null = null;
/** The words in the composer of each project. */
const drafts = new Map<string, string>();

/** Show the chat of the open project in `el`. A chat that shows already stays, with its scroll. */
export function renderProjectChat(el: HTMLElement) {
  const p = currentProject();
  if (!p) { view = null; clear(el, h("div.empty", null, "Pick or make a project.")); return; }
  if (view && view.projectId === p.id && el.contains(view.root)) return;
  const v: ProjectChatView = { projectId: p.id, root: h("div.project-chat"), log: h("div.items.project-log"), composer: h("div.composer"), messages: [], busy: false };
  view = v;
  clear(v.root, h("div.thread-head", null, h("div.title-row", null, h("div.title", null, p.name))), v.log, v.composer);
  clear(el, v.root);
  paint(v);
  load(v).catch((e: unknown) => toast(errorMessage(e), "error"));
}

/** An event of the server for the chat of a project. */
export function projectChatEvent(e: ClientEvent) {
  const v = view;
  if (!v || !("projectId" in e) || e.projectId !== v.projectId) return;
  if (e.type === "project-chat") {
    if (!v.messages.some((m) => m.seq === e.message.seq)) v.messages.push(e.message);
    paintLog(v);
  } else if (e.type === "project-chat-busy") {
    v.busy = e.busy;
    paint(v);
  }
}

async function load(v: ProjectChatView) {
  const r = await get(`/api/projects/${v.projectId}/agent`, ProjectChatLog);
  if (view !== v) return;
  v.messages = r.messages;
  v.busy = r.busy;
  paint(v);
}

function paint(v: ProjectChatView) {
  paintLog(v);
  paintComposer(v);
}

function message(m: ProjectMessage): HTMLElement {
  const d = m.data;
  if (m.kind === "user") return h("div.fmsg.user", null, h("div.who", null, h("span.name", null, m.author), h("span.time", null, ago(m.created))), md(d.text ?? ""));
  if (m.kind === "assistant") return h("div.fmsg", null, h("div.who", null, h("span.name", null, "project agent")), md(d.text ?? ""));
  if (m.kind === "tool") return h("div.fmsg.tool.dim", null, `▸ ${d.name} `, h("code", null, d.summary));
  return h("div.fmsg.err", null, d.text);
}

function paintLog(v: ProjectChatView) {
  const atBottom = v.log.scrollHeight - v.log.scrollTop - v.log.clientHeight < 40;
  clear(v.log,
    v.messages.map(message),
    v.busy ? h("div.fmsg.dim", null, h("span.spin", null, "◐"), " working…") : null);
  if (atBottom) v.log.scrollTop = v.log.scrollHeight;
}

/** The text box of the project chat that shows, for words that a panel gives. */
let projectInput: HTMLTextAreaElement | null = null;

/** Put words at the end of the text of the project chat. */
export function insertIntoProjectChat(text: string) {
  const ta = projectInput;
  if (!ta || !ta.isConnected) return;
  ta.value = ta.value && !/\s$/.test(ta.value) ? `${ta.value} ${text}` : `${ta.value}${text}`;
  ta.dispatchEvent(new Event("input"));
  ta.focus();
}

function paintComposer(v: ProjectChatView) {
  if (!state.me?.server.agents) { clear(v.composer, h("div.dim", null, "Agents are off on this server, so the project agent cannot run.")); return; }
  const ta = h("textarea.input", { rows: 3, placeholder: "Message the project agent…" }) as HTMLTextAreaElement;
  ta.value = drafts.get(v.projectId) ?? "";
  ta.addEventListener("input", () => drafts.set(v.projectId, ta.value));
  projectInput = ta;
  const send = async () => {
    const text = ta.value.trim();
    if (!text) return;
    if (await act(() => post(`/api/projects/${v.projectId}/agent`, Ok, { text }))) { drafts.delete(v.projectId); ta.value = ""; }
  };
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  const focused = document.activeElement?.closest(".composer") === v.composer;
  clear(v.composer, h("div.composer-row", null, ta,
    v.busy ? h("div.btns", null, h("button", { onclick: () => act(() => post(`/api/projects/${v.projectId}/agent/interrupt`, Ok)) }, "■ stop")) : null));
  if (focused) ta.focus();
}
