/**
 * The sidebar: a tree of the projects and their threads, and the machines
 * that serve and render them.
 */
import * as z from "zod/mini";
import { h, clear, box, act, ago } from "./dom.js";
import { get, post } from "./api.js";
import { state, refreshProjects, refreshThreads, threadsByProject, onEvent } from "./state.js";
import { selectProject, selectThread, rerender, openMachine } from "./main.js";
import { Merging, ProjectInfo, Thread } from "../api/types.js";
import { Machine } from "../api/inventory.js";
import { CORNER_MARK, canSettle, chipLine, cornerOf, projectSummary, rolesLine } from "./chipstatus.js";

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
    // A folded project shows a summary of its threads, so the sidebar reads the threads of each project.
    if (!threadsByProject.has(p.id) && p.id !== state.projectId) refreshThreads(p.id);
    const threads = p.id === state.projectId ? state.threads : threadsByProject.get(p.id) ?? [];
    const active = threads.filter((t) => t.state === "active" || t.state === "approved");
    const settled = threads.filter((t) => t.state === "merged" || t.state === "archived");
    const skey = `settled:${p.id}`;
    return h(`div.project-group${unfolded ? ".open" : ""}`, null,
      h(`div.row.project${p.id === state.projectId && !state.threadId ? ".on" : ""}`, { onclick: () => { toggle(p.id, true); selectProject(p.id); rerender(); } },
        caret(p.id), h("span.name", null, p.name),
        unfolded ? null : h("span.meta", null, projectSummary(threads)),
        h("button.add", { title: "new thread", onclick: (e: Event) => { e.stopPropagation(); newThread(p.id); } }, "+")),
      unfolded ? [
        active.map((t) => threadChip(p.id, t)),
        active.length === 0 && settled.length === 0 ? h("div.row.sub.dim", null, "no threads") : null,
        settled.length ? h("div.row.sub.group", { onclick: () => { toggle(skey); rerender(); } }, caret(skey), h("span.name", null, "settled"), h("span.meta", null, String(settled.length))) : null,
        settled.length && open.has(skey) ? settled.map((t) => threadChip(p.id, t, true)) : null,
      ] : null);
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

/** A thread: the title, the target or the kind and the age, and the status corner. On hover the corner is a settle button. */
function threadChip(projectId: string, t: Thread, deep = false): HTMLElement {
  const corner = cornerOf(t);
  return h(`div.chip-thread${deep ? ".deep" : ""}${t.id === state.threadId ? ".on" : ""}${canSettle(t) ? ".settleable" : ""}`, {
    onclick: async () => { if (projectId !== state.projectId) selectProject(projectId); await selectThread(t.id); },
    title: `${t.branch} · ${t.state}`,
  },
    h("div.chip-top", null,
      h("span.name", null, t.title),
      h(`span.corner.c-${corner}`, null, corner === "working" ? h("span.spin", null, CORNER_MARK.working) : CORNER_MARK[corner], ` ${corner}`),
      canSettle(t) ? h("button.settle", { title: "you are done with this thread: its branch goes into the merge queue, and the queue merges it into main", onclick: (e: Event) => { e.stopPropagation(); settle(t); } }, "✓ settle") : null),
    h("div.chip-line", null, chipLine(t, ago(t.updated))));
}

function settle(t: Thread) {
  act(() => post(`/api/threads/${t.id}/settle`, Merging, {}), "settling: the branch is in the merge queue");
}

// ------------------------------------------------------------ machines

/** The machines of the fleet, read again each half minute and when a client comes or goes. */
let machines: Machine[] = [];
let machinesAt = 0;
const machinesEl = h("div");

function loadMachines() {
  machinesAt = Date.now();
  get("/api/machines", z.array(Machine)).then((m) => { machines = m; paintMachines(); }).catch(() => {});
}

function machinesBox(): HTMLElement {
  if (Date.now() - machinesAt > 30_000) loadMachines();
  paintMachines();
  const on = state.pane === "fleet" && !state.machine && !state.threadId;
  return box(h(`span.box-link${on ? ".on" : ""}`, { title: "open the fleet", onclick: () => openMachine(null) }, "machines"), machinesEl, "machines");
}

/** A row for each machine: the status and the name. A click opens the page of the machine. */
function paintMachines() {
  // The server answers this page, so it is online while the page is connected, also before the first answer.
  const list = machines.length ? machines : [{ key: "", name: state.me?.server.host ?? "server", online: true, roles: [{ role: "server" as const, online: true, seen: null, names: [] }] }];
  clear(machinesEl, list.map((m) => {
    const ok = m.online && (state.connected || !m.roles.some((r) => r.role === "server"));
    const on = state.machine === m.key && state.pane === "fleet" && !state.threadId;
    return h(`div.row.machine${on ? ".on" : ""}`, { title: rolesLine(m), onclick: () => { if (m.key) openMachine(m.key); } },
      h(`span.glyph.${ok ? "ok" : "off"}`, null, ok ? "●" : "○"), h("span.name", null, m.name));
  }));
}

setInterval(() => { if (state.me) loadMachines(); }, 30_000);
onEvent((e) => { if (e.type === "clients" || e.type === "rename") loadMachines(); });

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
