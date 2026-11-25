/**
 * The fleet view: an invite for a new machine, the machines that joined, the
 * network settings, and a chat with the fleet agent, which changes the
 * settings when a person asks in words.
 */
import qrcode from "qrcode-generator";
import { h, clear, act, toast, box, ago, md } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";
import { rename } from "./main.js";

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

export function mountFleet(el: HTMLElement): () => void {
  let disposed = false;
  const chatLog = h("div.fleet-log");
  const chatEl = h("div");
  let messages: any[] = [];
  let busy = false;
  /** The words in the composer. The view paints again on each event, and the words stay. */
  let draft = "";
  /** The way to join that the invite box shows. */
  let way: (typeof WAYS)[number]["id"] = "web";

  const paintChat = () => {
    clear(chatLog, messages.length ? messages.map((m) => {
      const d = m.data;
      if (m.kind === "user") return h("div.fmsg.user", null, h("div.who", null, h("span.name", null, m.author), h("span.time", null, ago(m.created))), md(d.text));
      if (m.kind === "assistant") return h("div.fmsg", null, h("div.who", null, h("span.name", null, "fleet agent")), md(d.text));
      if (m.kind === "tool") return h("div.fmsg.tool.dim", null, `▸ ${d.name} `, h("code", null, d.summary));
      return h("div.fmsg.err", null, d.text);
    }) : null,
    busy ? h("div.fmsg.dim", null, h("span.spin", null, "◐"), " working…") : null);
    chatLog.scrollTop = chatLog.scrollHeight;
  };

  const paintComposer = () => {
    if (!state.me?.server.agents) { clear(chatEl, h("div.dim", null, "Agents are off on this server, so the fleet agent cannot run.")); return; }
    const ta = h("textarea.input", { rows: 2, placeholder: "For example: serve this on tailscale. Enter sends, shift+enter is a new line.", value: draft }) as HTMLTextAreaElement;
    ta.addEventListener("input", () => { draft = ta.value; });
    const send = async () => {
      const text = ta.value.trim();
      if (!text) return;
      if (await act(() => post("/api/fleet/chat", { text }))) { draft = ""; ta.value = ""; }
    };
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
    clear(chatEl, ta, h("div.btns", null,
      busy ? h("button", { onclick: () => act(() => post("/api/fleet/chat/interrupt")) }, "■ stop") : null,
      h("button.primary", { onclick: send }, "send")));
  };

  const load = async () => {
    const [f, clients, workers] = await Promise.all([get("/api/fleet"), get("/api/users"), get("/api/workers").catch(() => [])]);
    if (disposed) return;
    const tokenInput = h("input.input", { value: f.token, spellcheck: "false" }) as HTMLInputElement;
    const here = location.hostname;
    const onLoopback = here === "localhost" || here === "::1" || here.startsWith("127.");
    const setMode = (mode: string) => {
      if (mode === f.mode) return;
      if (mode === "localhost" && !onLoopback && !confirm("In localhost mode only the server machine can connect. This browser is on another address, so it loses the connection. Change the mode?")) return;
      act(() => post("/api/fleet/mode", { mode }), `the fleet is served on ${mode} now`).then(() => load());
    };
    // The QR code holds the browser link, so it shows only next to that command.
    const code = qr(f.join);
    const invite = h("div.invite-body");
    const paintInvite = () => {
      const w = WAYS.find((x) => x.id === way)!;
      code.hidden = way !== "web";
      clear(invite,
        h("div.btns.seg", null, WAYS.map((x) => h(`button.small${x.id === way ? ".on" : ""}`, { onclick: () => { way = x.id; paintInvite(); } }, x.label))),
        cmdLine(f.commands[way]),
        h("p.dim", null, w.help));
    };
    paintInvite();
    const mode = MODES.find((m) => m.id === f.mode);
    const me = state.me?.userId;
    clear(el, h("div.scroll.fleet", null,
      h("div.fleet-grid", null,
        box("invite a machine", h("div.join", null, code, invite)),
        box(`machines · ${clients.length + workers.length}`, h("table.log", null,
          clients.map((c: any) => h("tr", null,
            h("td", null, c.id === me ? h("button.link", { title: "Change your name. Your past work shows the new name.", onclick: rename }, c.name) : c.name, c.id === me ? h("span.dim", null, " (you)") : null),
            h("td.dim", null, c.host ?? ""),
            h("td.dim.r", null, `joined ${ago(c.created)} ago`))),
          workers.map((w: any) => h("tr", null,
            h("td", null, w.name, h("span.dim", null, " (render worker)")),
            h("td.dim", null, `${w.info?.cpus ?? "?"} CPUs · ${w.info?.platform ?? "?"}`),
            h("td.dim.r", null, `seen ${ago(w.last_seen)} ago`))))),
        box("network", [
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
              h("button.small", { onclick: () => act(() => post("/api/fleet/token", { token: tokenInput.value.trim() }), "the join token is changed").then(() => load()) }, "save"),
              h("button.small", { onclick: () => { if (confirm("Make a new random join token? The old token stops working for new machines.")) act(() => post("/api/fleet/token", {}), "the fleet has a new join token").then(() => load()); } }, "random")),
            h("p.dim", null, "A new token stops new machines that use the old one. The machines that joined before stay in."))
        ]),
      ),
      // The chat with the fleet agent is the last box, at the bottom of the pane.
      box("fleet agent", [chatLog, chatEl], "fleet-agent", state.me?.server.agents ? h("span.dim", null, "changes these settings when you ask") : null),
    ));
    paintChat();
    paintComposer();
  };

  const loadChat = async () => {
    const r = await get("/api/fleet/chat");
    if (disposed) return;
    messages = r.messages;
    busy = r.busy;
    paintChat();
    paintComposer();
  };

  const off = onEvent((e) => {
    if (e.type === "fleet" || e.type === "clients" || e.type === "rename") load().catch(() => {});
    if (e.type === "fleet-chat") { messages.push(e.message); paintChat(); }
    if (e.type === "fleet-chat-busy") { busy = e.busy; paintChat(); paintComposer(); }
  });
  load().then(loadChat).catch((e) => toast(e.message, "error"));
  return () => { disposed = true; off(); };
}
