/**
 * The page of one machine of the fleet: what it does (server, client,
 * worker), its capacity, and the software that its last probe found. A click
 * on a machine in the sidebar or in the fleet page opens it.
 */
import * as z from "zod/mini";
import { h, clear, toast, box, ago, act } from "./dom.js";
import { get, post } from "./api.js";
import { onEvent } from "./state.js";
import { selectPane } from "./main.js";
import { gigabytes } from "./chipstatus.js";
import { errorMessage } from "../node/errors.js";
import { Machine } from "../api/inventory.js";
import { updateMachineButton, updateState } from "./machineupdate.js";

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
      box(title(el, m), [roles(m), cograph(m)], "", h(`span.${m.online ? "ok" : "dim"}`, null, m.online ? "● online" : "○ offline")),
      box("capacity", capacity(m)),
    ),
    box(`software · ${m.apps.length}`, software(m)),
  ));
}

/** The name of the machine, and a button that turns the name into a text box to rename the machine. */
function title(el: HTMLElement, m: Machine): HTMLElement {
  const t = h("span.machine-name", null, m.name);
  const edit = () => {
    const input = h("input.input.small", { value: m.name, spellcheck: "false", "aria-label": "machine name" }) as HTMLInputElement;
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (!save || name === m.name) { clear(t, m.name, pencil); return; }
      act(() => post(`/api/machines/${encodeURIComponent(m.key)}/name`, Machine, { name }), name ? `the machine is ${name} now` : "the machine has the name of its host again")
        .then((n) => { if (n) paint(el, m.key, n); else clear(t, m.name, pencil); });
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    clear(t, input);
    input.focus();
    input.select();
  };
  const pencil = h("button.icon", { title: "Rename the machine. An empty name gives it the name of its host.", "aria-label": "rename", onclick: edit }, "✎");
  t.append(pencil);
  return t;
}

/** The cograph of the machine: its commit, its last update, and the update button. */
function cograph(m: Machine): HTMLElement | null {
  const button = updateMachineButton(m);
  // A worker of a cograph from before the fleet updates says no commit.
  const old = !button && m.roles.some((r) => r.role === "worker")
    ? h("span.dim", null, "This worker cannot update itself. Update it by hand once: git pull, npm run build, and start the worker again.")
    : null;
  if (!button && !old && !m.commit && !m.update) return null;
  return h("div.machine-update", null, h("span.dim", null, "cograph"), updateState(m), button, old);
}

function roles(m: Machine): HTMLElement {
  return h("table.log", null, m.roles.map((r) => h("tr", null, h("td", null, r.role))));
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
  return h("table.log", null,
    h("tr", null, h("th", null, "app"), h("th", null, "version"), h("th", null, "plug-ins")),
    m.apps.flatMap(appRows));
}

/** The row of an app. When the app has plug-ins, a twirl left of the name shows or hides a row with the list. */
function appRows(a: Machine["apps"][number]): HTMLElement[] {
  const list = h("tr.plugins", { hidden: true }, h("td", { colspan: "3" },
    h("ul", null, a.plugins.map((p) => h("li", null, p)))));
  const twirl = h("button.icon.twirl", { "aria-label": "plug-ins", "aria-expanded": "false" }, "▶");
  twirl.onclick = () => {
    list.hidden = !list.hidden;
    twirl.textContent = list.hidden ? "▶" : "▼";
    twirl.setAttribute("aria-expanded", String(!list.hidden));
  };
  const row = h("tr", { title: a.path ?? "" },
    h("td", null, a.plugins.length ? twirl : h("span.twirl"), a.name),
    h("td.dim", null, [a.version ?? "?", a.edition].filter(Boolean).join(" ")),
    h("td.dim", null, a.plugins.length ? String(a.plugins.length) : ""));
  return a.plugins.length ? [row, list] : [row];
}
