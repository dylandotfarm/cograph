/**
 * The extensions tab of the project view: the extensions that a person sees,
 * what each one adds, who has it, its log, and the theme of the person. The
 * extensions of other people on the server are at the end, so a person can
 * add one to their own list.
 */
import * as z from "zod/mini";
import { h, clear, act, toast } from "./dom.js";
import { get, post } from "./api.js";
import { state, onEvent } from "./state.js";
import { exts, loadExtensions } from "./extensions.js";
import { selectPane } from "./main.js";
import { extPaneId } from "./panes.js";
import { errorMessage } from "../node/errors.js";
import { ExtCatalog, ExtInfo, ExtLogLine } from "../api/extensions.js";
import { Ok } from "../api/types.js";

interface ManagerView {
  el: HTMLElement;
  disposed: boolean;
  others: ExtInfo[];
  /** The key of the extension whose log shows. */
  logOf: string | null;
  log: ExtLogLine[];
}

const SCOPE_TITLE = { project: "this project", user: "yours and shared with you", fleet: "the fleet" } as const;

function what(e: ExtInfo): string {
  const m = e.manifest;
  const parts: string[] = [];
  const panels = m?.panels?.length ?? 0, actions = Object.keys(m?.actions ?? {}).length;
  if (panels) parts.push(`${panels} panel${panels === 1 ? "" : "s"}`);
  if (actions) parts.push(`${actions} action${actions === 1 ? "" : "s"}`);
  if (m?.skills) parts.push("skills");
  if (m?.theme) parts.push("theme");
  return parts.join(" · ");
}

function themeButton(e: ExtInfo): HTMLElement | null {
  if (!e.manifest?.theme || !e.ok) return null;
  const on = exts.theme === e.key;
  return h(`button.small${on ? ".on" : ""}`, {
    title: on ? "go back to the colors of cograph" : "use the colors of this extension",
    onclick: () => act(async () => { await post("/api/me/theme", Ok, { key: on ? null : e.key }); await loadExtensions(); }),
  }, on ? "theme on" : "use theme");
}

async function openLog(v: ManagerView, key: string) {
  if (v.logOf === key) { v.logOf = null; paint(v); return; }
  v.log = await get(`/api/extensions/${key}/log?last=40`, z.array(ExtLogLine));
  v.logOf = key;
  paint(v);
}

function row(v: ManagerView, e: ExtInfo): HTMLElement {
  const people = e.scope === "user" ? [e.owner, ...e.users].filter(Boolean).join(", ") : e.scope === "fleet" ? `by ${e.owner}` : "";
  const firstPanel = e.manifest?.panels?.[0];
  return h("div.ext-row", null,
    h("div.ext-top", null,
      h(`span.glyph${e.ok ? "" : ".err"}`, null, e.ok ? "◆" : "✕"),
      firstPanel && e.ok ? h("button.link.name", { onclick: () => selectPane(extPaneId(e.scope, e.name, firstPanel.id)) }, e.title) : h("span.name", null, e.title),
      h("span.dim", null, what(e)),
      h("span.spacer"),
      people ? h("span.dim", null, people) : null,
      themeButton(e),
      h("button.small.link", { onclick: () => act(() => openLog(v, e.key)) }, v.logOf === e.key ? "hide log" : "log")),
    e.description ? h("div.ext-desc.dim", null, e.description) : null,
    ...e.problems.map((p) => h(`div.${p.level === "error" ? "err" : "warn"}`, null, `${p.file}: ${p.message}`)),
    v.logOf === e.key ? logView(v.log) : null);
}

function logView(lines: ExtLogLine[]): HTMLElement | null {
  if (!lines.length) return null;
  return h("pre.ext-log", null, lines.map((l) => h(`div.${l.level === "error" ? "err" : l.level === "warn" ? "warn" : "dim"}`, null, `${l.at.slice(11, 19)} ${l.from} ${l.by}: ${l.text}`)));
}

function otherRow(e: ExtInfo): HTMLElement {
  const me = state.me?.name ?? "";
  return h("div.ext-row", null,
    h("div.ext-top", null,
      h("span.glyph.dim", null, "◇"),
      h("span.name", null, e.title),
      h("span.dim", null, what(e)),
      h("span.spacer"),
      h("span.dim", null, `${e.owner ?? ""}`),
      e.scope === "user" ? h("button.small", {
        onclick: () => act(async () => { await post(`/api/extensions/${e.key}/share`, ExtInfo, { user: me }); await loadExtensions(); toast(`${e.title} is in your list now`); }),
      }, "add to mine") : null),
    e.description ? h("div.ext-desc.dim", null, e.description) : null);
}

function paint(v: ManagerView) {
  if (v.disposed) return;
  const groups = (["project", "user", "fleet"] as const).map((s) => ({ s, list: exts.list.filter((e) => e.scope === s) })).filter((g) => g.list.length);
  const seen = new Set(exts.list.map((e) => e.key));
  const others = v.others.filter((e) => !seen.has(e.key) && e.scope === "user");
  clear(v.el, h("div.scroll.extensions", null,
    groups.map((g) => [h("div.ov-title", null, SCOPE_TITLE[g.s]), g.list.map((e) => row(v, e))]),
    exts.theme ? h("div.ext-row", null, h("button.small.link", { onclick: () => act(async () => { await post("/api/me/theme", Ok, { key: null }); await loadExtensions(); }) }, "use the colors of cograph")) : null,
    others.length ? [h("div.ov-title", null, "other people on the server"), others.map(otherRow)] : null));
}

async function loadOthers(v: ManagerView) {
  const all = await get("/api/extensions/all", ExtCatalog);
  if (v.disposed) return;
  v.others = all.extensions;
  paint(v);
}

export function mountExtensions(el: HTMLElement): () => void {
  const v: ManagerView = { el, disposed: false, others: [], logOf: null, log: [] };
  paint(v);
  loadOthers(v).catch((e: unknown) => toast(errorMessage(e), "error"));
  const off = onEvent((e) => {
    if (e.type === "extensions-loaded") { paint(v); loadOthers(v).catch(() => {}); }
  });
  return () => { v.disposed = true; off(); };
}
