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
import { projectReply, projectTurns, type ProjectTurn } from "../api/projectturns.js";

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
  if (m.kind === "assistant") return h("div.fmsg.assistant", null, h("div.who", null, h("span.name", null, "project agent")), md(d.text ?? ""));
  if (m.kind === "tool") return h("div.fmsg.tool.dim", null, `▸ ${d.name} `, h("code", null, d.summary));
  if (m.kind === "result") return h(`div.item.result${d.ok ? "" : ".bad"}`, null, `── turn ${d.ok ? "done" : d.text ?? "ended"}${d.durationMs ? ` in ${Math.round(d.durationMs / 1000)} s` : ""} ──`);
  return h("div.fmsg.err", null, d.text);
}

/** The keys of the turns that a person opened. They stay open when the chat paints again. */
const opened = new Set<string>();

/** One turn: the message, one line for the work, and the reply. A click on the line shows each step. */
function turnView(v: ProjectChatView, t: ProjectTurn, live: boolean): HTMLElement {
  const el = h("div.turn", null, t.start ? message(t.start) : null);
  if (!t.body.length && !live && !t.end) {
    // The server stopped before this turn, and the message left the queue. Say so, so that the person sends it again.
    if (t.done && t.start) el.append(h("div.item.result.bad", null, "── no answer: send the message again ──"));
    return el;
  }
  const open = opened.has(t.key);
  const tools = t.body.filter((m) => m.kind === "tool");
  const failed = t.end?.kind === "error" || (t.end?.kind === "result" && !t.end.data.ok);
  const last = tools[tools.length - 1];
  const label = live ? `working…${last ? ` ${last.data.name} ${last.data.summary ?? ""}` : ""}`
    : failed ? `ended: ${t.end?.data.text ?? "error"}` : `${tools.length} step${tools.length === 1 ? "" : "s"}`;
  const secs = t.end?.kind === "result" && t.end.data.durationMs ? `${Math.round(t.end.data.durationMs / 1000)} s` : "";
  el.append(h(`div.fold-head${open ? ".open" : ""}`, {
    title: open ? "close" : "open: each step",
    onclick: () => { if (opened.has(t.key)) opened.delete(t.key); else opened.add(t.key); paintLog(v); },
  }, h("span.caret", null, open ? "▾" : "▸"),
  h(`span.glyph${live ? ".live" : failed ? ".bad" : ""}`, null, live ? "◐" : failed ? "✕" : "◆"),
  h("span.label", { title: label }, label), h("span.stats", null, secs)));
  if (open) { el.append(h("div.fold-body", null, t.body.map(message))); return el; }
  const reply = projectReply(t);
  if (reply) el.append(message(reply));
  return el;
}

function paintLog(v: ProjectChatView) {
  const atBottom = v.log.scrollHeight - v.log.scrollTop - v.log.clientHeight < 40;
  const turns = projectTurns(v.messages);
  // Only the first turn that did not end runs. The turns after it wait.
  const live = v.busy ? turns.find((t) => !t.done) ?? null : null;
  clear(v.log, turns.map((t) => turnView(v, t, t === live)));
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
    const raw = ta.value;
    const text = raw.trim();
    if (!text) return;
    // The box is empty at once. The words come back only when the message does not go.
    drafts.delete(v.projectId);
    ta.value = "";
    if (await act(() => post(`/api/projects/${v.projectId}/agent`, Ok, { text }))) return;
    const box = projectInput && projectInput.isConnected ? projectInput : ta;
    if (!box.value) { box.value = raw; drafts.set(v.projectId, raw); }
  };
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  const focused = document.activeElement?.closest(".composer") === v.composer;
  clear(v.composer, h("div.composer-row", null, ta,
    v.busy ? h("div.btns", null, h("button", { onclick: () => act(() => post(`/api/projects/${v.projectId}/agent/interrupt`, Ok)) }, "■ stop")) : null));
  if (focused) ta.focus();
}
