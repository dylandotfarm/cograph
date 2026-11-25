/**
 * The fleet view: how a machine joins the server, how the server is served,
 * the clients that joined, and a chat with the fleet agent, which changes the
 * settings when a person asks in words.
 */
import qrcode from "qrcode-generator";
import { h, clear, act, toast, box, ago, md } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";

const MODES: { id: string; label: string; help: string }[] = [
  { id: "localhost", label: "localhost", help: "only this machine can connect" },
  { id: "lan", label: "lan", help: "each machine on the local network can connect" },
  { id: "tailscale", label: "tailscale", help: "each machine on the tailnet of this machine can connect" },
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

function command(label: string, help: string, text: string): HTMLElement {
  return h("div.cmd", null,
    h("div.cmd-label", null, h("b", null, label), " ", h("span.dim", null, help)),
    h("div.cmd-line", null, h("code", null, text), h("button.small", { onclick: () => copy(text) }, "copy")));
}

export function mountFleet(el: HTMLElement): () => void {
  let disposed = false;
  const chatLog = h("div.fleet-log");
  const chatEl = h("div");
  let messages: any[] = [];
  let busy = false;
  /** The words in the composer. The view paints again on each event, and the words stay. */
  let draft = "";

  const paintChat = () => {
    clear(chatLog, messages.length ? messages.map((m) => {
      const d = m.data;
      if (m.kind === "user") return h("div.fmsg.user", null, h("div.who", null, h("span.name", null, m.author), h("span.time", null, ago(m.created))), md(d.text));
      if (m.kind === "assistant") return h("div.fmsg", null, h("div.who", null, h("span.name", null, "fleet agent")), md(d.text));
      if (m.kind === "tool") return h("div.fmsg.tool.dim", null, `▸ ${d.name} `, h("code", null, d.summary));
      return h("div.fmsg.err", null, d.text);
    }) : h("div.dim", null, "Ask the fleet agent to change the setup, for example: \"serve this on tailscale\" or \"give the fleet a new join token\"."),
    busy ? h("div.fmsg.dim", null, h("span.spin", null, "◐"), " working…") : null);
    chatLog.scrollTop = chatLog.scrollHeight;
  };

  const paintComposer = () => {
    if (!state.me?.server.agents) { clear(chatEl, h("div.dim", null, "Agents are off on this server, so the fleet agent cannot run.")); return; }
    const ta = h("textarea.input", { rows: 2, placeholder: "Write to the fleet agent. Enter sends, shift+enter is a new line.", value: draft }) as HTMLTextAreaElement;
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
    clear(el, h("div.scroll.fleet", null,
      box("join the fleet", h("div.join", null,
        qr(f.join),
        h("div.join-text", null,
          h("p", null, "Scan to join from a phone. The cograph mobile app is not ready yet; a phone camera opens the web client with this code."),
          h("p.dim", null, "Each machine that joins with the join token can work in every project. The server names a machine by its host name. Click your name at the bottom left to change it."),
          h("p.dim", null, `This client: ${state.me?.name}${state.me?.host ? ` (host ${state.me.host})` : ""}.`)))),
      box("commands", [
        command("web client", "open in a browser", f.commands.web),
        command("render worker", "render the jobs of this server on another machine", f.commands.worker),
        command("terminal client", "use the cograph command on another machine", f.commands.terminal),
      ]),
      box("how the server is served", [
        h("div.btns.modes", null, MODES.map((m) => {
          const off = m.id === "tailscale" && !f.tailscale.running;
          return h(`button${f.mode === m.id ? ".on" : ""}`, { title: off ? `tailscale is not ready: ${f.tailscale.error ?? "it is not running"}` : m.help, disabled: off, onclick: () => setMode(m.id) }, m.label);
        })),
        h("p.dim", null, MODES.find((m) => m.id === f.mode)?.help ?? `the server listens on ${f.listening.join(", ")}, from the --host flag`),
        h("table.log", null,
          h("tr", null, h("td.dim", null, "address"), h("td", null, h("code", null, f.url))),
          h("tr", null, h("td.dim", null, "listens on"), h("td", null, f.listening.join(", "))),
          h("tr", null, h("td.dim", null, "lan"), h("td", null, f.lan ?? h("span.dim", null, "no local network address"))),
          h("tr", null, h("td.dim", null, "tailscale"), h("td", null, f.tailscale.running ? `${f.tailscale.dnsName ?? ""} ${f.tailscale.ip ?? ""}` : h("span.dim", null, f.tailscale.error ?? "not running")))),
      ]),
      box("join token", [
        h("div.form.inline", null, tokenInput,
          h("button.primary", { onclick: () => act(() => post("/api/fleet/token", { token: tokenInput.value.trim() }), "the join token is changed").then(() => load()) }, "save"),
          h("button", { onclick: () => { if (confirm("Make a new random join token? The old token stops working for new machines.")) act(() => post("/api/fleet/token", {}), "the fleet has a new join token").then(() => load()); } }, "random")),
        h("p.dim", null, "A machine joins with this token. When you change it, the old token stops working for new machines. The machines that joined before keep their logins."),
      ]),
      box("fleet agent", [chatLog, chatEl]),
      box(`clients · ${clients.length}`, h("table.log", null,
        h("tr", null, h("th", null, "name"), h("th", null, "host"), h("th", null, "joined")),
        clients.map((c: any) => h("tr", null, h("td", null, c.name, c.id === state.me?.userId ? h("span.dim", null, " (you)") : null), h("td.dim", null, c.host ?? ""), h("td.dim", null, ago(c.created)))),
        workers.map((w: any) => h("tr", null, h("td", null, w.name), h("td.dim", null, `${w.info?.cpus ?? "?"} CPUs · ${w.info?.platform ?? "?"}`), h("td.dim", null, `seen ${ago(w.last_seen)} ago`))))),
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
