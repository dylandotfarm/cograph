/**
 * The page of one machine of the fleet: what it does (server, client,
 * worker), its capacity, and the software that its last probe found. A click
 * on a machine in the sidebar opens it in the fleet tab.
 */
import * as z from "zod/mini";
import { h, clear, toast, box, ago } from "./dom.js";
import { get } from "./api.js";
import { onEvent } from "./state.js";
import { selectPane } from "./main.js";
import { gigabytes } from "./chipstatus.js";
import { errorMessage } from "../node/errors.js";
import { Machine } from "../api/inventory.js";

const ROLE_HELP: Record<Machine["roles"][number]["role"], string> = {
  server: "runs the agents, keeps the projects, and renders when no worker does",
  client: "a browser or a terminal that joined the fleet",
  worker: "renders the jobs of the server",
};

export function mountMachine(el: HTMLElement, key: string): () => void {
  let disposed = false;
  const load = () => get("/api/machines", z.array(Machine)).then((list) => {
    if (!disposed) paint(el, key, list.find((m) => m.key === key) ?? null);
  });
  const off = onEvent((e) => { if (e.type === "clients" || e.type === "rename") load().catch(() => {}); });
  load().catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { disposed = true; off(); };
}

function paint(el: HTMLElement, key: string, m: Machine | null) {
  const back = h("button.link", { onclick: () => selectPane("fleet") }, "← fleet");
  if (!m) {
    clear(el, h("div.scroll.fleet", null, back, h("p.dim", null, `The fleet has no machine ${key}.`)));
    return;
  }
  clear(el, h("div.scroll.fleet.machine-page", null,
    back,
    h("div.fleet-grid", null,
      box(m.name, roles(m), "", h(`span.${m.online ? "ok" : "dim"}`, null, m.online ? "● online" : "○ offline")),
      box("capacity", capacity(m)),
    ),
    box(`software · ${m.apps.length}`, software(m)),
  ));
}

function roles(m: Machine): HTMLElement {
  return h("table.log", null, m.roles.map((r) => h("tr", null,
    h("td", null, r.role),
    h("td.dim", null, r.online ? "online" : r.seen ? `seen ${ago(r.seen)} ago` : "offline"),
    h("td.dim", null, r.names.length ? r.names.join(", ") : ROLE_HELP[r.role]))));
}

function capacity(m: Machine): HTMLElement {
  const c = m.capacity;
  if (!c) return h("p.dim", null, "No probe yet. The server and each render worker probe their machine; a client does not.");
  const row = (label: string, value: string) => h("tr", null, h("td.dim", null, label), h("td", null, value));
  return h("table.log", null,
    row("platform", m.platform ?? "?"),
    row("cpu", `${c.cpus} × ${c.cpuModel}`),
    row("memory", `${gigabytes(c.memory)} · ${gigabytes(c.freeMemory)} free`),
    row("gpu", c.gpus.length ? c.gpus.join(", ") : "none"),
    m.probed ? row("probed", `${ago(m.probed)} ago`) : null);
}

function software(m: Machine): HTMLElement {
  if (!m.apps.length) return h("p.dim", null, m.capacity ? "The probe found no apps." : "No probe yet.");
  const max = m.capacity?.instances ?? {};
  return h("table.log", null,
    h("tr", null, h("th", null, "app"), h("th", null, "version"), h("th", null, "control"), h("th", null, "plug-ins")),
    m.apps.map((a) => h("tr", { title: a.path ?? "" },
      h("td", null, a.name),
      h("td.dim", null, [a.version ?? "?", a.edition].filter(Boolean).join(" ")),
      h("td.dim", null, [...a.routes, max[a.id] !== undefined ? `${max[a.id]} instances` : ""].filter(Boolean).join(", ") || "files"),
      h("td.dim", null, a.plugins.join(", ")))));
}
