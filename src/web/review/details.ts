/** The details under the player: the checks, the changes since the last approved version, and the history. */
import { h, clear, md } from "../dom.js";
import { get } from "../api.js";
import type { Render, RenderChanges } from "../../api/types.js";
import { open } from "./data.js";
import type { ReviewView } from "./view.js";

export async function paintBottom(v: ReviewView) {
  v.bottom.hidden = !v.showDetails;
  if (!v.render || !v.showDetails) { clear(v.bottom); return; }
  if (v.opts.fileItem) v.bottomTab = "checks";
  const names = v.opts.fileItem ? (["checks"] as const) : (["checks", "changes", "history"] as const);
  const tabs = h("div.subtabs", null, names.map((t) => h(`button.tab${v.bottomTab === t ? ".on" : ""}`, { onclick: () => { v.bottomTab = t; paintBottom(v); } }, t)));
  let body: HTMLElement;
  if (v.bottomTab === "checks") body = checksBody(v.render);
  else {
    if (!v.changesData && !v.render.draft) v.changesData = await get<RenderChanges>(`/api/renders/${v.render.id}/changes`).catch(() => null);
    const d = v.changesData;
    if (v.render.draft) body = h("div.dim", null, "A draft renders the worktree as it is; it has no commit.");
    else if (!d) body = h("div.dim", null, "loading…");
    else if (v.bottomTab === "changes") body = changesBody(d);
    else body = historyBody(v, d);
  }
  clear(v.bottom, tabs, h("div.subbody", null, body));
}

function checksBody(render: Render): HTMLElement {
  const c = render.checks;
  return c ? h("table.checks", null, c.checks.map((x) => h("tr", null, h(`td.st.${x.status}`, null, x.status), h("td", null, x.title), h("td.dim", null, x.detail))))
    : h("div.dim", null, render.status === "done" ? "no checks" : `the render is ${render.status}`);
}

function changesBody(d: RenderChanges): HTMLElement {
  const patch = h("pre.diff", { hidden: true }, colorDiff(d.patch));
  const s = d.since;
  return h("div", null,
    h("div.dim", null, "renderId" in s && s.renderId ? `since the approved v${s.version} (${String(s.commit).slice(0, 8)})` : `since the thread started (${String(s.commit ?? "").slice(0, 8)})`),
    d.changes.length ? h("ul.changes", null, d.changes.map((c) => h("li", null, h("b", null, c.author), ` ${c.reason}`, c.note_id ? h("span.dim", null, ` · answers ${c.note_id.split(",").length} note(s)`) : null, c.script ? h("div.dim", null, `script: ${c.script}`) : null, h("div.dim", null, c.files.map((f) => f.path).join(", "))))) : h("div.dim", null, "no change records"),
    d.assets.length ? h("div", null, h("b", null, "assets: "), d.assets.map((a) => `${a.path} ${a.before ? a.before.slice(7, 15) : "new"} → ${a.after ? a.after.slice(7, 15) : "removed"}`).join(" · ")) : null,
    h("pre.stat", null, d.stat || "no diff"),
    d.patch ? h("button.small", { onclick: () => { patch.hidden = !patch.hidden; } }, "show the diff") : null, patch);
}

function historyBody(v: ReviewView, d: RenderChanges): HTMLElement {
  return h("div", null,
    h("b", null, "approvals and verdicts"),
    d.approvals.length ? h("ul", null, d.approvals.map((a) => h("li", null, h("b", null, a.author), a.author_kind === "agent" ? " ◇" : "", ` ${a.decision}`, a.body ? [": ", md(a.body)] : null))) : h("div.dim", null, "none yet"),
    h("b", null, "versions of this target"),
    h("ul", null, d.versions.map((x) => h("li", null, h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); open(v, x.id); } }, `v${x.version}`), ` ${x.status} · ${x.review}`))));
}

export function colorDiff(patch: string): HTMLElement[] {
  return patch.split("\n").map((l) => h(`span.dl${l.startsWith("+") && !l.startsWith("+++") ? ".add" : l.startsWith("-") && !l.startsWith("---") ? ".del" : l.startsWith("@@") ? ".hunk" : l.startsWith("diff ") ? ".file" : ""}`, null, l + "\n"));
}
