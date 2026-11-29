/**
 * The update buttons of the fleet page and of the page of a machine, and the
 * state of the last update. See src/server/update.ts.
 */
import { h, act, ago } from "./dom.js";
import { post } from "./api.js";
import { Machine, MachineUpdate } from "../api/inventory.js";

/** The server stops the agent turns and the local renders when it starts again. */
const SERVER_WARNING = "The server pulls cograph from GitHub, builds it, and starts again. The agent turns that run now stop. The renders that run now start again.";

/** The commit of a machine and the state of its last update, for a row or a box. */
export function updateState(m: Machine): HTMLElement {
  const u = m.update;
  const busy = u && (u.state === "waiting" || u.state === "updating" || u.state === "restarting");
  return h("span.update-state", null,
    m.commit ? h("code.dim", { title: "the commit of cograph that the machine runs" }, m.commit) : null,
    u && (busy || recent(u)) ? h(`span.${u.state === "failed" ? "err" : busy ? "busy" : "dim"}`, { title: `${u.state} ${ago(u.at)} ago` }, `${u.state}: ${u.message}`) : null);
}

/** A finished update shows for a day; a failure shows until the next update. */
function recent(u: MachineUpdate): boolean {
  return u.state === "failed" || Date.now() - new Date(u.at).getTime() < 86_400_000;
}

/** The button that updates the server and each online render worker. */
export function updateFleetButton(): HTMLElement {
  const go = () => {
    if (!confirm(`Update cograph on the server and on each online render worker?\n\n${SERVER_WARNING} Each worker updates when it has no render.`)) return;
    act(() => post("/api/fleet/update", MachineUpdate, {}), "the fleet updates");
  };
  return h("button.small", { title: "Pull cograph from GitHub on the server and each online render worker, build it, and start it again.", onclick: go }, "update fleet");
}

/** The button that updates one machine, or null when the machine runs no cograph process that can update itself. */
export function updateMachineButton(m: Machine): HTMLElement | null {
  if (!m.canUpdate) return null;
  const isServer = m.roles.some((r) => r.role === "server");
  const go = () => {
    const what = isServer ? SERVER_WARNING : "The worker pulls cograph from GitHub, builds it, and starts again when it has no render.";
    if (!confirm(`Update cograph on ${m.name}?\n\n${what}`)) return;
    act(() => post(`/api/machines/${encodeURIComponent(m.key)}/update`, MachineUpdate, {}), `${m.name} updates`);
  };
  const busy = m.update?.state === "updating" || m.update?.state === "restarting";
  return h("button.small", { title: "Pull cograph from GitHub, build it, and start it again.", disabled: busy, onclick: go }, "update");
}
