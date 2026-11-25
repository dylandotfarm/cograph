/**
 * The fleet view: an invite for a new machine, the machines that joined, the
 * network settings, and a chat with the fleet agent, which changes the
 * settings when a person asks in words.
 */
import * as z from "zod/mini";
import qrcode from "qrcode-generator";
import { h, clear, act, toast, box, ago, md } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";
import { rename } from "./main.js";
import { errorMessage } from "../node/errors.js";
import { Client, FleetChatLog, FleetInfo, type FleetMessage, Ok, Worker } from "../api/types.js";

const MODES: { id: string; label: string; help: string }[] = [
  { id: "localhost", label: "localhost", help: "Only this machine can connect." },
  { id: "lan", label: "lan", help: "Each machine on the local network can connect." },
  { id: "tailscale", label: "tailscale", help: "Each machine on the tailnet of this machine can connect." },
];

/** The ways to join. The invite box shows one at a time. */
const WAYS: { id: "web" | "terminal" | "worker"; label: string; help: string }[] = [
  { id: "web", label: "browser", help: "Open this link on the other machine, or scan the code with a phone camera." },
  { id: "terminal", label: "terminal", help: "Run this on the other machine to use the cograph command there." },
  { id: "worker", label: "render worker", help: "Run this on the other machine to render the jobs of this server." },
];

/** Copy text. A page on plain http has no clipboard API, so select the text and copy it the old way. */
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h("textarea", { style: { position: "fixed", opacity: "0" } }, text) as HTMLTextAreaElement;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast("copied");
}

function qr(text: string): HTMLElement {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const el = h("div.qr");
  el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  return el;
}

function cmdLine(text: string): HTMLElement {
  return h("div.cmd-line", null, h("code", null, text), h("button.small", { onclick: () => copy(text) }, "copy"));
}

type Way = (typeof WAYS)[number]["id"];

/** The state of the fleet view. */
interface FleetView {
  el: HTMLElement;
  disposed: boolean;
  chatLog: HTMLElement;
  chatEl: HTMLElement;
  messages: FleetMessage[];
  busy: boolean;
  /** The words in the composer. The view paints again on each event, and the words stay. */
  draft: string;
  /** The way to join that the invite box shows. */
  way: Way;
}

export function mountFleet(el: HTMLElement): () => void {
  const v: FleetView = { el, disposed: false, chatLog: h("div.fleet-log"), chatEl: h("div"), messages: [], busy: false, draft: "", way: "web" };
  const off = onEvent((e) => {
    if (e.type === "fleet" || e.type === "clients" || e.type === "rename") load(v).catch(() => {});
    if (e.type === "fleet-chat") { v.messages.push(e.message); paintChat(v); }
    if (e.type === "fleet-chat-busy") { v.busy = e.busy; paintChat(v); paintComposer(v); }
  });
  load(v).then(() => loadChat(v)).catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { v.disposed = true; off(); };
}

function paintChat(v: FleetView) {
  clear(v.chatLog, v.messages.length ? v.messages.map((m) => {
    const d = m.data;
    if (m.kind === "user") return h("div.fmsg.user", null, h("div.who", null, h("span.name", null, m.author), h("span.time", null, ago(m.created))), md(d.text ?? ""));
    if (m.kind === "assistant") return h("div.fmsg", null, h("div.who", null, h("span.name", null, "fleet agent")), md(d.text ?? ""));
    if (m.kind === "tool") return h("div.fmsg.tool.dim", null, `▸ ${d.name} `, h("code", null, d.summary));
    return h("div.fmsg.err", null, d.text);
  }) : null,
  v.busy ? h("div.fmsg.dim", null, h("span.spin", null, "◐"), " working…") : null);
  v.chatLog.scrollTop = v.chatLog.scrollHeight;
}

function paintComposer(v: FleetView) {
  if (!state.me?.server.agents) { clear(v.chatEl, h("div.dim", null, "Agents are off on this server, so the fleet agent cannot run.")); return; }
  const ta = h("textarea.input", { rows: 2, placeholder: "Message the agent…", value: v.draft }) as HTMLTextAreaElement;
  ta.addEventListener("input", () => { v.draft = ta.value; });
  const send = async () => {
    const text = ta.value.trim();
    if (!text) return;
    if (await act(() => post("/api/fleet/chat", Ok, { text }))) { v.draft = ""; ta.value = ""; }
  };
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  clear(v.chatEl, ta, h("div.btns", null,
    v.busy ? h("button", { onclick: () => act(() => post("/api/fleet/chat/interrupt", Ok)) }, "■ stop") : null,
    h("button.primary", { onclick: send }, "send")));
}

async function load(v: FleetView) {
  const [f, clients, workers] = await Promise.all([
    get("/api/fleet", FleetInfo), get("/api/users", z.array(Client)), get("/api/workers", z.array(Worker)).catch((): Worker[] => []),
  ]);
  if (v.disposed) return;
  clear(v.el, h("div.scroll.fleet", null,
    h("div.fleet-grid", null,
      box("invite a machine", invite(v, f)),
      box(`machines · ${clients.length + workers.length}`, machines(clients, workers)),
      box("network", network(v, f)),
    ),
    // The chat with the fleet agent is the last box, at the bottom of the pane.
    box("fleet agent", [v.chatLog, v.chatEl], "fleet-agent"),
  ));
  paintChat(v);
  paintComposer(v);
}

/** The QR code and the command for the way to join that the person picks. */
function invite(v: FleetView, f: FleetInfo): HTMLElement {
  // The QR code holds the browser link, so it shows only next to that command.
  const code = qr(f.join);
  const body = h("div.invite-body");
  const paint = () => {
    const w = WAYS.find((x) => x.id === v.way)!;
    code.hidden = v.way !== "web";
    clear(body,
      h("div.btns.seg", null, WAYS.map((x) => h(`button.small${x.id === v.way ? ".on" : ""}`, { onclick: () => { v.way = x.id; paint(); } }, x.label))),
      cmdLine(f.commands[v.way]),
      h("p.dim", null, w.help));
  };
  paint();
  return h("div.join", null, code, body);
}

function machines(clients: Client[], workers: Worker[]): HTMLElement {
  const me = state.me?.userId;
  return h("table.log", null,
    clients.map((c) => h("tr", null,
      h("td", null, c.id === me ? h("button.link", { title: "Change your name. Your past work shows the new name.", onclick: rename }, c.name) : c.name, c.id === me ? h("span.dim", null, " (you)") : null),
      h("td.dim", null, c.host ?? ""),
      h("td.dim.r", null, `joined ${ago(c.created)} ago`))),
    workers.map((w) => h("tr", null,
      h("td", null, w.name, h("span.dim", null, w.id.startsWith("server:") ? " (server)" : " (render worker)")),
      h("td.dim", null, `${w.info?.cpus ?? "?"} CPUs · ${w.info?.platform ?? "?"}`),
      h("td.dim.r", null, `seen ${ago(w.last_seen)} ago`))));
}

/** The serve mode, the addresses and the join token. */
function network(v: FleetView, f: FleetInfo): HTMLElement[] {
  const tokenInput = h("input.input", { value: f.token, spellcheck: "false" }) as HTMLInputElement;
  const here = location.hostname;
  const onLoopback = here === "localhost" || here === "::1" || here.startsWith("127.");
  const setMode = (mode: string) => {
    if (mode === f.mode) return;
    if (mode === "localhost" && !onLoopback && !confirm("In localhost mode only the server machine can connect. This browser is on another address, so it loses the connection. Change the mode?")) return;
    act(() => post("/api/fleet/mode", FleetInfo, { mode }), `the fleet is served on ${mode} now`).then(() => load(v));
  };
  const mode = MODES.find((m) => m.id === f.mode);
  return [
    h("div.mode-row", null,
      h("div.btns.seg", null, MODES.map((m) => {
        const off = m.id === "tailscale" && !f.tailscale.running;
        return h(`button.small${f.mode === m.id ? ".on" : ""}`, { title: off ? `tailscale is not ready: ${f.tailscale.error ?? "it is not running"}` : m.help, disabled: off, onclick: () => setMode(m.id) }, m.label);
      })),
      h("code", null, f.url)),
    h("p.dim", null, mode?.help ?? `The server listens on ${f.listening.join(", ")}, from the --host flag.`),
    h("details", null,
      h("summary", null, "addresses and join token"),
      h("table.log", null,
        h("tr", null, h("td.dim", null, "listens on"), h("td", null, f.listening.join(", "))),
        h("tr", null, h("td.dim", null, "lan"), h("td", null, f.lan ?? h("span.dim", null, "no local network address"))),
        h("tr", null, h("td.dim", null, "tailscale"), h("td", null, f.tailscale.running ? `${f.tailscale.dnsName ?? ""} ${f.tailscale.ip ?? ""}` : h("span.dim", null, f.tailscale.error ?? "not running")))),
      h("div.form.inline", null, tokenInput,
        h("button.small", { onclick: () => act(() => post("/api/fleet/token", FleetInfo, { token: tokenInput.value.trim() }), "the join token is changed").then(() => load(v)) }, "save"),
        h("button.small", { onclick: () => { if (confirm("Make a new random join token? The old token stops working for new machines.")) act(() => post("/api/fleet/token", FleetInfo, {}), "the fleet has a new join token").then(() => load(v)); } }, "random")),
      h("p.dim", null, "A new token stops new machines that use the old one. The machines that joined before stay in.")),
  ];
}

async function loadChat(v: FleetView) {
  const r = await get("/api/fleet/chat", FleetChatLog);
  if (v.disposed) return;
  v.messages = r.messages;
  v.busy = r.busy;
  paintChat(v);
  paintComposer(v);
}
