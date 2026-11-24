/**
 * The sidebar: the projects, and the threads of the open project.
 */
import { h, clear, box, act, ago } from "./dom.js";
import { post } from "./api.js";
import { state, refreshProjects, currentProject } from "./state.js";
import { selectProject, selectThread, selectPane, rerender, PROJECT_PANES } from "./main.js";

const GLYPH: Record<string, string> = { running: "◐", idle: "○", error: "✕", starting: "◌" };
const STATE_GLYPH: Record<string, string> = { approved: "✓", merged: "⇢", archived: "·", active: "" };

let showNewProject = false;
let showClosed = false;

export function renderSidebar(el: HTMLElement) {
  const canWork = state.me?.role !== "reviewer";
  const projects = box("projects", [
    state.projects.map((p) => h(`div.row.project${p.id === state.projectId ? ".on" : ""}`, { onclick: () => selectProject(p.id) },
      h("span.glyph", null, p.id === state.projectId ? "▸" : " "), h("span.name", null, p.name))),
    state.projects.length === 0 ? h("div.dim", null, "no projects yet") : null,
    canWork ? (showNewProject ? newProjectForm() : h("button.link", { onclick: () => { showNewProject = true; rerender(); } }, "+ new project")) : null,
  ], "projects");

  const p = currentProject();
  const projectViews = p ? h("div.pviews", null, PROJECT_PANES.map((v) => h(`button.link${state.pane === v.id ? ".on" : ""}`, { onclick: () => selectPane(v.id) }, v.label))) : null;
  const open = state.threads.filter((t) => t.state === "active" || t.state === "approved");
  const closed = state.threads.filter((t) => t.state === "merged" || t.state === "archived");
  const row = (t: any) => h(`div.row.thread${t.id === state.threadId ? ".on" : ""}.st-${t.status}`, { onclick: () => selectThread(t.id), title: `${t.branch} · ${t.state}` },
    h("span.glyph", null, t.status === "running" ? h("span.spin", null, "◐") : GLYPH[t.status] ?? "○"),
    h("span.name", null, t.title),
    h("span.meta", null, `${STATE_GLYPH[t.state] ?? ""}${t.kind === "general" ? "" : `${t.kind} `}${ago(t.updated)}`));
  const threads = p ? box("threads", [
    open.map(row),
    open.length === 0 ? h("div.dim", null, "no open threads") : null,
    closed.length ? h("button.link", { onclick: () => { showClosed = !showClosed; rerender(); } }, `${showClosed ? "▾" : "▸"} ${closed.length} settled`) : null,
    showClosed ? closed.map(row) : null,
    canWork ? h("button.link", { onclick: newThread }, "+ new thread") : null,
  ], "threads") : null;
  const views = p ? box(`project · ${p.name}`, projectViews, "views") : null;
  clear(el, projects, views, threads);
}

function newProjectForm(): HTMLElement {
  const name = h("input.input", { placeholder: "project name" }) as HTMLInputElement;
  const tpl = h("select.input", null, h("option", { value: "empty" }, "empty project"), h("option", { value: "demo" }, "demo: a sting with a board")) as HTMLSelectElement;
  const go = async () => {
    if (!name.value.trim()) return;
    const p = await act(() => post("/api/projects", { name: name.value.trim(), template: tpl.value }));
    if (!p) return;
    showNewProject = false;
    await refreshProjects();
    selectProject(p.id);
  };
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  setTimeout(() => name.focus());
  return h("div.form", null, name, tpl, h("div.btns", null, h("button.primary", { onclick: go }, "make"), h("button", { onclick: () => { showNewProject = false; rerender(); } }, "cancel")));
}

/** A new thread starts empty, as in covey. The first message names it. */
async function newThread() {
  const t = await act(() => post(`/api/projects/${state.projectId}/threads`, { kind: "general" }));
  if (!t) return;
  state.threads.push(t);
  await selectThread(t.id);
  (document.querySelector(".composer textarea") as HTMLTextAreaElement | null)?.focus();
}
