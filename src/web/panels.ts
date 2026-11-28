/**
 * The smaller tabs: the asset store and artifacts.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, box, ago } from "./dom.js";
import { api, get, post, upload, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { errorMessage } from "../node/errors.js";
import { Approved, Artifact, Ok, StoreAsset, type Thread, Uploaded } from "../api/types.js";

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ------------------------------------------------------------ assets

export function mountAssets(el: HTMLElement): () => void {
  let disposed = false;
  const chosen = new Set<string>();
  const load = async () => {
    const assets = await get(`/api/projects/${state.projectId}/assets`, z.array(StoreAsset));
    if (disposed) return;
    const unused = assets.filter((a) => a.branches.length === 0);
    const total = assets.reduce((n, a) => n + a.size, 0);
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
      load();
    });
    clear(el, h("div.scroll", null,
      box(`project asset store · ${assets.length} files · ${size(total)}`, [
        h("div.btns", null,
          h("button", { onclick: () => fileInput.click() }, t ? `+ upload and give to "${t.title}"` : "+ upload to the store"), fileInput,
          h("button.danger", { disabled: chosen.size === 0, onclick: () => {
            if (!confirm(`Remove ${chosen.size} unused files from the store? This cannot be undone.`)) return;
            act(async () => { const r = await post(`/api/projects/${state.projectId}/cleanup`, z.object({ removed: z.array(z.string()) }), { hashes: [...chosen] }); toast(`removed ${r.removed.length} files`); chosen.clear(); load(); });
          } }, `cleanup: remove ${chosen.size} selected`),
          unused.length ? h("span.dim", null, ` ${unused.length} files (${size(unused.reduce((n, a) => n + a.size, 0))}) are not used on main or on a live branch`) : null),
        assets.length ? h("table.log", null,
          h("tr", null, h("th", null, ""), h("th", null, "name"), h("th", null, "size"), h("th", null, "hash"), h("th", null, "used by"), h("th", null, "from")),
          assets.map((a) => h(`tr${a.branches.length ? "" : ".unused"}`, null,
            h("td", null, a.branches.length === 0 ? h("input", { type: "checkbox", checked: chosen.has(a.hash), onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? chosen.add(a.hash) : chosen.delete(a.hash); load(); } }) : null),
            h("td", null, /\.(png|jpe?g|webp|gif|svg)$/i.test(a.name) ? h("img.thumb", { src: mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}`) }) : null, " ", h("a", { href: mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}`), target: "_blank" }, a.name)),
            h("td.dim", null, size(a.size)),
            h("td.dim.mono", null, a.hash.slice(7, 19)),
            h("td", null, a.branches.length ? a.branches.map((b) => h("div", null, `${b.branch}: `, h("span.dim", null, b.path))) : h("span.dim", null, "unused")),
            h("td.dim", null, `${a.supplied_by} · ${ago(a.created)}`)))) : null,
      ])));
  };
  const off = onEvent((e) => { if (e.type === "assets" && e.projectId === state.projectId) load(); });
  load().catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { disposed = true; off(); };
}

// ------------------------------------------------------------ artifacts

/** The state of the artifacts tab. The words of the request stay when the tab paints again. */
interface ArtifactsView {
  el: HTMLElement;
  disposed: boolean;
  draft: string;
  /** The approved item that the request is of. */
  draftOf: string;
}

/** What the artifacts tab shows. */
interface ArtifactsData {
  t: Thread | null;
  artifacts: Artifact[];
  approved: Approved[];
}

/**
 * The artifacts tab: the files that the threads deliver, in any format that a
 * person asks for, and the approved items that an artifact can deliver.
 */
export function mountArtifacts(el: HTMLElement): () => void {
  const v: ArtifactsView = { el, disposed: false, draft: "", draftOf: "" };
  const off = onEvent((e) => { if (["artifacts", "thread", "merge"].includes(e.type) && e.projectId === state.projectId) loadArtifacts(v).catch(() => {}); });
  loadArtifacts(v).catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { v.disposed = true; off(); };
}

async function loadArtifacts(v: ArtifactsView) {
  const t = currentThread();
  const q = t ? `?thread=${t.id}` : "";
  const [artifacts, approved] = await Promise.all([
    get(`/api/projects/${state.projectId}/artifacts${q}`, z.array(Artifact)),
    get(`/api/projects/${state.projectId}/approved${q}`, z.array(Approved)),
  ]);
  if (v.disposed) return;
  const d: ArtifactsData = { t, artifacts, approved };
  clear(v.el, h("div.scroll", null,
    box(t ? `artifacts of the thread "${t.title}"` : "artifacts of the project", artifactTable(d)),
    t ? askBox(v, t, approved) : null,
    box("approved", approvedTable(v, d)),
  ));
}

function openThread(id: string): HTMLElement {
  const title = state.threads.find((x) => x.id === id)?.title ?? id.slice(0, 8);
  return h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); selectThread(id); } }, title);
}

/** The request goes to the agent of the open thread as a message from the person. */
function askBox(v: ArtifactsView, t: Thread, approved: Approved[]): HTMLElement {
  const ta = h("textarea.input", { rows: 3, placeholder: "What do you want as the artifact? For example: a layered PSD of the approved frame, an After Effects collect as a zip, the shot as p5.js code, the script as a text file.", value: v.draft, oninput: (e: Event) => { v.draft = (e.target as HTMLTextAreaElement).value; } }) as HTMLTextAreaElement;
  const of = h("select", { onchange: (e: Event) => { v.draftOf = (e.target as HTMLSelectElement).value; } },
    h("option", { value: "" }, "of no approved item"),
    approved.filter((a) => a.of).map((a) => h("option", { value: a.of, selected: a.of === v.draftOf }, `of ${a.label}`))) as HTMLSelectElement;
  const send = () => {
    const want = ta.value.trim();
    if (!want) return toast("write what you want as the artifact", "error");
    const label = approved.find((a) => a.of === of.value)?.label;
    const text = [
      `Make an artifact: ${want}`,
      label ? `It delivers ${label}, which a person approved.` : "",
      `Make it in the format that this asks for, with any tool you have. Then deliver it with \`cograph artifact <file>${of.value ? ` --of ${of.value}` : ""} --request "<this request in a few words>"\`. Put a directory into one file first, for example a zip.`,
    ].filter(Boolean).join("\n");
    act(async () => { await post(`/api/threads/${t.id}/messages`, Ok, { text }); v.draft = ""; ta.value = ""; }, `asked the agent of "${t.title}"`);
  };
  return box(`ask "${t.title}" for an artifact`, [
    ta, h("div.btns", null, of, h("button", { onclick: send }, "ask the agent")),
  ]);
}

function artifactTable({ t, artifacts }: ArtifactsData): HTMLElement | null {
  if (!artifacts.length) return null;
  return h("table.log", null,
    h("tr", null, h("th", null, "file"), h("th", null, "of"), h("th", null, "asked for"), t ? null : h("th", null, "thread"), h("th", null, "by"), h("th", null, "")),
    artifacts.map((a) => h("tr", null,
      h("td", null, /^image\//.test(a.mime ?? "") && a.mime !== "image/svg+xml" ? [h("img.thumb", { src: mediaUrl(`/api/artifacts/${a.id}/file`) }), " "] : null,
        h("a", { href: mediaUrl(`/api/artifacts/${a.id}/file`) }, `⇩ ${a.name}`), h("div.dim", null, size(a.size)), a.note ? h("div.dim", null, a.note) : null),
      h("td", null, a.ofLabel ?? h("span.dim", null, "-")),
      h("td", null, a.request ?? h("span.dim", null, "-")),
      t ? null : h("td", null, a.thread_id ? openThread(a.thread_id) : null),
      h("td.dim", null, `${a.author} · ${ago(a.created)}`),
      h("td", null, h("button.small", { title: "remove the artifact from this list; the file stays in the asset store", onclick: () => {
        if (confirm(`Remove the artifact ${a.name}?`)) act(() => api("DELETE", `/api/artifacts/${a.id}`, Ok), "removed");
      } }, "remove")))));
}

function approvedTable(v: ArtifactsView, { t, artifacts, approved }: ArtifactsData): HTMLElement {
  if (!approved.length) return h("div.dim", null, "Nothing is approved yet.");
  const forOf = (of: string | null) => artifacts.filter((a) => a.of === of);
  return h("table.log", null,
    h("tr", null, h("th", null, "item"), t ? null : h("th", null, "thread"), h("th", null, "approved by"), h("th", null, "artifacts"), h("th", null, "")),
    approved.map((a) => {
      const of = a.of;
      return h("tr", null,
        h("td", null, h("b", null, a.label ?? "-"), a.body ? h("div.dim", null, a.body) : null),
        t ? null : h("td", null, a.thread_id ? openThread(a.thread_id) : null),
        h("td.dim", null, `${a.author} · ${ago(a.created)}`),
        h("td", null, forOf(of).length ? forOf(of).map((x) => h("div", null, h("a", { href: mediaUrl(`/api/artifacts/${x.id}/file`) }, `⇩ ${x.name}`))) : h("span.dim", null, "none")),
        h("td", null, t && a.thread_id === t.id && of ? h("button.small", { onclick: () => { v.draftOf = of; loadArtifacts(v); } }, "ask for an artifact") : null));
    }));
}
