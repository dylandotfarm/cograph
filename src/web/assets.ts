/**
 * The asset store tab: the files of the project, quick filters, and a
 * selection to download or to remove.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, box, ago } from "./dom.js";
import { get, post, upload, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { errorMessage } from "../node/errors.js";
import { StoreAsset, Uploaded } from "../api/types.js";
import { filterCounts, isUnused, matches, removable, type Filter } from "../api/assetfilter.js";

/** The state of the asset tab. The filter and the selection stay when the tab paints again. */
interface AssetsView {
  el: HTMLElement;
  disposed: boolean;
  assets: StoreAsset[];
  filter: Filter | null;
  chosen: Set<string>;
}

export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function mountAssets(el: HTMLElement): () => void {
  const v: AssetsView = { el, disposed: false, assets: [], filter: null, chosen: new Set() };
  const off = onEvent((e) => { if (e.type === "assets" && e.projectId === state.projectId) loadAssets(v).catch(() => {}); });
  loadAssets(v).catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { v.disposed = true; off(); };
}

async function loadAssets(v: AssetsView) {
  const assets = await get(`/api/projects/${state.projectId}/assets`, z.array(StoreAsset));
  if (v.disposed) return;
  v.assets = assets;
  const hashes = new Set(assets.map((a) => a.hash));
  for (const hash of v.chosen) if (!hashes.has(hash)) v.chosen.delete(hash);
  if (v.filter && !assets.some((a) => matches(a, v.filter))) v.filter = null;
  paintAssets(v);
}

function shown(v: AssetsView): StoreAsset[] {
  return v.assets.filter((a) => matches(a, v.filter));
}

/** Paint the tab from the view. The scroll position stays. */
function paintAssets(v: AssetsView) {
  const top = v.el.querySelector(".scroll")?.scrollTop ?? 0;
  const total = v.assets.reduce((n, a) => n + a.size, 0);
  const unused = v.assets.filter(isUnused);
  const scroll = h("div.scroll", null,
    box(`project asset store · ${v.assets.length} files · ${size(total)}`, [
      h("div.btns", null, uploadButton(v), downloadButton(v), cleanupButton(v),
        unused.length ? h("span.dim", null, ` ${unused.length} files (${size(unused.reduce((n, a) => n + a.size, 0))}) are not used on main or on a live branch`) : null),
      filterButtons(v),
      v.assets.length ? assetTable(v) : null,
    ]));
  clear(v.el, scroll);
  scroll.scrollTop = top;
}

function uploadButton(v: AssetsView): HTMLElement[] {
  const t = currentThread();
  const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
  fileInput.addEventListener("change", async () => {
    for (const f of Array.from(fileInput.files ?? [])) {
      const r = await act(() => upload(`/api/projects/${state.projectId}/assets?name=${encodeURIComponent(f.name)}`, f, Uploaded));
      if (r && t) {
        const text = prompt(`What should the agent of "${t.title}" do with ${f.name}? (optional)`, "") ?? "";
        await act(() => post(`/api/threads/${t.id}/give-asset`, z.object({ path: z.string() }), { hash: r.hash, name: f.name, text }));
      }
    }
    toast(t ? "uploaded, and the thread agent was told" : "uploaded to the store");
    loadAssets(v).catch(() => {});
  });
  return [h("button", { onclick: () => fileInput.click() }, t ? `+ upload and give to "${t.title}"` : "+ upload to the store"), fileInput];
}

function downloadButton(v: AssetsView): HTMLElement {
  const n = v.chosen.size;
  return h("button", { disabled: n === 0, onclick: () => downloadChosen(v) }, `download ${n} selected`);
}

/** The browser downloads each file in turn. It can ask once if the page may download more than one file. */
function downloadChosen(v: AssetsView) {
  const files = v.assets.filter((a) => v.chosen.has(a.hash));
  files.forEach((a, i) => setTimeout(() => {
    const link = h("a", { href: mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}?download=1`), download: a.name, style: { display: "none" } });
    document.body.append(link);
    link.click();
    link.remove();
  }, i * 250));
}

function cleanupButton(v: AssetsView): HTMLElement {
  const hashes = removable(v.assets, v.chosen);
  const kept = v.chosen.size - hashes.length;
  return h("button.danger", {
    disabled: hashes.length === 0,
    title: kept ? `${kept} selected files are in use, and cleanup keeps them` : null,
    onclick: () => {
      if (!confirm(`Remove ${hashes.length} unused files from the store? This cannot be undone.`)) return;
      act(async () => {
        const r = await post(`/api/projects/${state.projectId}/cleanup`, z.object({ removed: z.array(z.string()) }), { hashes });
        toast(`removed ${r.removed.length} files`);
        for (const hash of r.removed) v.chosen.delete(hash);
        await loadAssets(v);
      });
    },
  }, `cleanup: remove ${hashes.length} unused`);
}

/** One button for each filter that shows a file. A second click on the filter that is on turns it off. */
function filterButtons(v: AssetsView): HTMLElement | null {
  const counts = filterCounts(v.assets);
  if (!counts.length) return null;
  const pick = (f: Filter | null) => {
    v.filter = f;
    // A file that the filter hides leaves the selection, so an action never touches a file that you cannot see.
    const visible = new Set(shown(v).map((a) => a.hash));
    for (const hash of v.chosen) if (!visible.has(hash)) v.chosen.delete(hash);
    paintAssets(v);
  };
  return h("div.btns", null,
    h(`button${v.filter === null ? ".on" : ""}`, { onclick: () => pick(null) }, `all ${v.assets.length}`),
    counts.map(({ filter, count }) =>
      h(`button${v.filter === filter ? ".on" : ""}`, { onclick: () => pick(v.filter === filter ? null : filter) }, `${filter} ${count}`)));
}

function assetTable(v: AssetsView): HTMLElement {
  const rows = shown(v);
  const all = rows.length > 0 && rows.every((a) => v.chosen.has(a.hash));
  const selectAll = h("input", { type: "checkbox", checked: all, title: `select the ${rows.length} files that show`, onchange: () => {
    for (const a of rows) all ? v.chosen.delete(a.hash) : v.chosen.add(a.hash);
    paintAssets(v);
  } });
  return h("table.log", null,
    h("tr", null, h("th", null, selectAll), h("th", null, "name"), h("th", null, "size"), h("th", null, "hash"), h("th", null, "used by"), h("th", null, "from")),
    rows.map((a) => assetRow(v, a)));
}

function assetRow(v: AssetsView, a: StoreAsset): HTMLElement {
  const url = mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}`);
  const toggle = (e: Event) => {
    if ((e.target as HTMLInputElement).checked) v.chosen.add(a.hash);
    else v.chosen.delete(a.hash);
    paintAssets(v);
  };
  return h(`tr${isUnused(a) ? ".unused" : ""}`, null,
    h("td", null, h("input", { type: "checkbox", checked: v.chosen.has(a.hash), onchange: toggle })),
    h("td", null, /\.(png|jpe?g|webp|gif|svg)$/i.test(a.name) ? h("img.thumb", { src: url }) : null, " ", h("a", { href: url, target: "_blank" }, a.name)),
    h("td.dim", null, size(a.size)),
    h("td.dim.mono", null, a.hash.slice(7, 19)),
    h("td", null, a.branches.length ? a.branches.map((b) => h("div", null, `${b.branch}: `, h("span.dim", null, b.path))) : h("span.dim", null, "unused")),
    h("td.dim", null, `${a.supplied_by} · ${ago(a.created)}`));
}
