/**
 * The sidebar: a tree of the projects and their threads, and the machines
 * that serve and render them.
 */
import * as z from "zod/mini";
import { h, clear, box, act, ago } from "./dom.js";
import { get, post } from "./api.js";
import { state, refreshProjects, refreshThreads, threadsByProject } from "./state.js";
import { selectProject, selectThread, rerender } from "./main.js";
import { ProjectInfo, Thread, Worker } from "../api/types.js";

const GLYPH: Record<string, string> = { running: "◐", idle: "○", error: "✕", starting: "◌" };
const STATE_GLYPH: Record<string, string> = { approved: "✓", merged: "⇢", archived: "·", active: "" };

let showNewProject = false;

/** The rows that are open, kept for the next visit: a project id, "settled:<project id>", or "archived". */
const open = new Set<string>(JSON.parse(localStorage.getItem("cograph-sidebar-open") ?? "[]"));
function toggle(key: string, to = !open.has(key)) {
  if (to) open.add(key); else open.delete(key);
  localStorage.setItem("cograph-sidebar-open", JSON.stringify([...open]));
}

/** Open the row of a project, so that its threads show. */
export function openProject(id: string) {
  toggle(id, true);
}

export function renderSidebar(el: HTMLElement) {
  const live = state.projects.filter((p) => !p.archived);
  const archived = state.projects.filter((p) => p.archived);
  const caret = (key: string) => h("span.glyph.caret", { onclick: (e: Event) => { e.stopPropagation(); toggle(key); rerender(); } }, open.has(key) ? "▾" : "▸");

  const tree = live.map((p) => {
    const unfolded = open.has(p.id);
    if (unfolded && !threadsByProject.has(p.id) && p.id !== state.projectId) refreshThreads(p.id);
    const threads = p.id === state.projectId ? state.threads : threadsByProject.get(p.id) ?? [];
    const active = threads.filter((t) => t.state === "active" || t.state === "approved");
    const settled = threads.filter((t) => t.state === "merged" || t.state === "archived");
    const skey = `settled:${p.id}`;
    return [
      h(`div.row.project${p.id === state.projectId && !state.threadId ? ".on" : ""}`, { onclick: () => { toggle(p.id, true); selectProject(p.id); rerender(); } },
        caret(p.id), h("span.name", null, p.name),
        h("button.add", { title: "new thread", onclick: (e: Event) => { e.stopPropagation(); newThread(p.id); } }, "+")),
      unfolded ? [
        active.map((t) => threadRow(p.id, t)),
        active.length === 0 && settled.length === 0 ? h("div.row.sub.dim", null, "no threads") : null,
        settled.length ? h("div.row.sub.group", { onclick: () => { toggle(skey); rerender(); } }, caret(skey), h("span.name", null, "settled"), h("span.meta", null, String(settled.length))) : null,
        settled.length && open.has(skey) ? settled.map((t) => threadRow(p.id, t, true)) : null,
      ] : null,
    ];
  });

  const archivedGroup = archived.length ? [
    h("div.row.group", { onclick: () => { toggle("archived"); rerender(); } }, caret("archived"), h("span.name", null, "archived"), h("span.meta", null, String(archived.length))),
    open.has("archived") ? archived.map((p) => h(`div.row.sub.project${p.id === state.projectId ? ".on" : ""}`, { onclick: () => selectProject(p.id) },
      h("span.glyph", null, " "), h("span.name", null, p.name))) : null,
  ] : null;

  const projects = box("projects", [
    tree,
    state.projects.length === 0 ? h("div.dim", null, "no projects yet") : null,
    archivedGroup,
    showNewProject ? newProjectForm() : h("button.link", { onclick: () => { showNewProject = true; rerender(); } }, "+ new project"),
  ], "projects");

  clear(el, h("div.sidebar-tree", null, projects), machinesBox());
}

function threadRow(projectId: string, t: Thread, deep = false): HTMLElement {
  return h(`div.row.thread.sub${deep ? ".deep" : ""}${t.id === state.threadId ? ".on" : ""}.st-${t.status}`, {
    onclick: async () => { if (projectId !== state.projectId) selectProject(projectId); await selectThread(t.id); },
    title: `${t.branch} · ${t.state}`,
  },
    h("span.glyph", null, t.status === "running" ? h("span.spin", null, "◐") : GLYPH[t.status] ?? "○"),
    h("span.name", null, t.title),
    h("span.meta", null, `${STATE_GLYPH[t.state] ?? ""}${t.kind === "general" ? "" : `${t.kind} `}${ago(t.updated)}`));
}

// ------------------------------------------------------------ machines

/** The remote render workers, read again each half minute. The server itself is always the first machine. */
let workers: Worker[] = [];
let workersAt = 0;
const machinesEl = h("div");

function machinesBox(): HTMLElement {
  if (Date.now() - workersAt > 30_000) {
    workersAt = Date.now();
    get("/api/workers", z.array(Worker)).then((w) => { workers = w; paintMachines(); }).catch(() => {});
  }
  paintMachines();
  return box("machines", machinesEl, "machines");
}

function paintMachines() {
  const row = (name: string, status: string, ok: boolean, title = "") =>
    h("div.row.machine", { title }, h(`span.glyph.${ok ? "ok" : "off"}`, null, ok ? "●" : "○"), h("span.name", null, name), h("span.meta", null, status));
  clear(machinesEl,
    row(state.me?.server.host ?? "server", state.connected ? "server · online" : "server · offline", state.connected, "the server: it runs the agents, and renders when no worker does"),
    workers.map((w) => {
      // An idle worker asks for a job every 3 seconds, so a worker not seen for a minute is gone or busy with a long render.
      const fresh = Date.now() - new Date(w.last_seen).getTime() < 60_000;
      return row(w.name.replace(/^worker:/, ""), fresh ? "worker · online" : `worker · seen ${ago(w.last_seen)} ago`, fresh,
        `${w.info?.cpus ?? "?"} CPUs · ${w.info?.platform ?? "?"}`);
    }));
}

setInterval(() => { if (state.me) { workersAt = 0; machinesBox(); } }, 30_000);

// ------------------------------------------------------------ new things

function newProjectForm(): HTMLElement {
  const name = h("input.input", { placeholder: "project name" }) as HTMLInputElement;
  const tpl = h("select.input", null, h("option", { value: "empty" }, "empty project"), h("option", { value: "demo" }, "demo: a sting with a board")) as HTMLSelectElement;
  const go = async () => {
    if (!name.value.trim()) return;
    const p = await act(() => post("/api/projects", ProjectInfo, { name: name.value.trim(), template: tpl.value }));
    if (!p) return;
    showNewProject = false;
    await refreshProjects();
    toggle(p.id, true);
    selectProject(p.id);
  };
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  setTimeout(() => name.focus());
  return h("div.form", null, name, tpl, h("div.btns", null, h("button.primary", { onclick: go }, "make"), h("button", { onclick: () => { showNewProject = false; rerender(); } }, "cancel")));
}

/** A new thread starts empty, as in covey. The first message names it. */
async function newThread(projectId: string) {
  const t = await act(() => post(`/api/projects/${projectId}/threads`, Thread, { kind: "general" }));
  if (!t) return;
  toggle(projectId, true);
  if (projectId !== state.projectId) selectProject(projectId);
  state.threads.push(t);
  await selectThread(t.id);
  (document.querySelector(".composer textarea") as HTMLTextAreaElement | null)?.focus();
}
