/**
 * The smaller tabs: the changes of a thread, the asset store, the merge queue,
 * and artifacts.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, box, ago } from "./dom.js";
import { api, get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { colorDiff } from "./review.js";
import { listTargets } from "../format/timeline.js";
import { targetLabel } from "../format/types.js";
import { errorMessage } from "../node/errors.js";
import { type ApiErrorBody, Approved, Artifact, Change, Merge, Ok, ProjectSource, StoreAsset, type Thread, ThreadDiff, type Uploaded } from "../api/types.js";

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ------------------------------------------------------------ changes

export function mountChanges(el: HTMLElement): () => void {
  let disposed = false;
  const load = async () => {
    const t = currentThread();
    const changes = await get(`/api/projects/${state.projectId}/changes${t ? `?thread=${t.id}` : ""}`, z.array(Change));
    const diff = t ? await get(`/api/threads/${t.id}/diff`, ThreadDiff).catch(() => null) : null;
    if (disposed) return;
    const patch = h("pre.diff", { hidden: true }, diff ? colorDiff(diff.patch) : []);
    clear(el, h("div.scroll", null,
      t ? box(`branch ${t.branch} against its base`, diff ? [
        diff.log ? h("pre.stat", null, diff.log) : h("div.dim", null, "no commits yet"),
        diff.dirty ? h("div", null, h("b", null, "not committed: "), h("pre.stat", null, diff.dirty)) : null,
        h("pre.stat", null, diff.stat || "no diff"),
        diff.patch ? h("button.small", { onclick: () => { patch.hidden = !patch.hidden; } }, "show the diff") : null, patch,
      ] : h("div.dim", null, "the worktree is gone")) : null,
      box(t ? "change log of this thread" : "change log of the project", changes.length ? h("table.log", null,
        h("tr", null, h("th", null, "when"), h("th", null, "who"), h("th", null, "kind"), h("th", null, "why"), h("th", null, "files")),
        changes.map((c) => h("tr", null,
          h("td.dim", null, ago(c.created)), h("td", null, c.author), h("td", null, c.kind),
          h("td", null, c.reason, c.note_id ? h("div.dim", null, `answers ${c.note_id.split(",").map((x) => x.slice(0, 8)).join(", ")}`) : null, c.script ? h("div.dim", null, `script: ${c.script}`) : null),
          h("td.dim", null, c.files.map((f) => f.path).join(", "))))) : h("div.dim", null, "no change records yet"))));
  };
  const off = onEvent((e) => { if (e.type === "change" && e.projectId === state.projectId) load(); });
  load().catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { disposed = true; off(); };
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
        const r = await act(async () => {
          const res = await fetch(`/api/projects/${state.projectId}/assets?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f, headers: { "content-type": "application/octet-stream" } });
          const j = (await res.json()) as Uploaded & Partial<ApiErrorBody>;
          if (!res.ok) throw new Error(j.error);
          return j;
        });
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
        h("p.dim", null, "The store keeps one copy of each binary file by its SHA-256. Git holds only assets.json. cograph never removes a file by itself."),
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
            h("td.dim", null, `${a.supplied_by} · ${ago(a.created)}`)))) : h("div.dim", null, "no assets yet"),
      ])));
  };
  const off = onEvent((e) => { if (e.type === "assets" && e.projectId === state.projectId) load(); });
  load().catch((e: unknown) => toast(errorMessage(e), "error"));
  return () => { disposed = true; off(); };
}

// ------------------------------------------------------------ the merge queue

export function mountMerge(el: HTMLElement): () => void {
  let disposed = false;
  const load = async () => {
    const merges = await get(`/api/projects/${state.projectId}/merges`, z.array(Merge));
    if (disposed) return;
    const title = (id: string) => state.threads.find((t) => t.id === id)?.title ?? id.slice(0, 8);
    clear(el, h("div.scroll", null, box("merge queue", [
      h("p.dim", null, "An approval puts a branch here. The queue merges one branch at a time, in the order of approval. A branch that conflicts gets a merge thread that combines the intent of both sides; a person approves its result."),
      merges.length ? h("table.log", null,
        h("tr", null, h("th", null, "when"), h("th", null, "thread"), h("th", null, "status"), h("th", null, "approved by"), h("th", null, "")),
        merges.map((m) => h("tr", null,
          h("td.dim", null, ago(m.created)),
          h("td", null, h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); selectThread(m.thread_id); } }, title(m.thread_id))),
          h(`td.mstatus.${m.status}`, null, m.status, m.commit_sha ? h("span.dim", null, ` ${m.commit_sha.slice(0, 8)}`) : null, m.message ? h("div.dim", null, m.message) : null),
          h("td", null, m.approved_by),
          h("td", null,
            m.merge_thread_id ? h("button.small", { onclick: () => selectThread(m.merge_thread_id) }, "open merge thread") : null,
            ["failed", "conflict"].includes(m.status) ? h("button.small", { onclick: () => act(() => post(`/api/merges/${m.id}/retry`, Ok), "queued again") }, "retry") : null)))) : h("div.dim", null, "The queue is empty."),
    ])));
  };
  const off = onEvent((e) => { if ((e.type === "merge" || e.type === "thread") && e.projectId === state.projectId) load(); });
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
  const [artifacts, approved, src] = await Promise.all([
    get(`/api/projects/${state.projectId}/artifacts${q}`, z.array(Artifact)),
    get(`/api/projects/${state.projectId}/approved${q}`, z.array(Approved)),
    get(`/api/projects/${state.projectId}/source${q}`, ProjectSource),
  ]);
  if (v.disposed) return;
  const d: ArtifactsData = { t, artifacts, approved };
  clear(v.el, h("div.scroll", null,
    box(t ? `artifacts of the thread "${t.title}"` : "artifacts of the project", [
      h("p.dim", null, "An artifact is a file in any format that you ask an agent for: a PSD, an SVG, a zip of an After Effects collect, p5.js code, a script as text. It can deliver an approved item in another form: you approve a PNG, and the artifact is a layered PSD."),
      artifactTable(d),
    ]),
    t ? askBox(v, t, approved) : null,
    box("approved", approvedTable(v, d)),
    box("built-in converters", [
      h("p.dim", null, "The agent can use these converters to make an artifact, and so can you. Lottie plays a shot on the web and in apps. OpenTimelineIO (OTIO) opens a sequence or the edit in an editor. Review notes export from the review tab, as OTIO markers."),
      converters(t, src),
    ]),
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

function artifactTable({ t, artifacts }: ArtifactsData): HTMLElement {
  if (!artifacts.length) return h("div.dim", null, t ? "This thread has no artifacts yet. Ask its agent for one below." : "No artifacts yet. Open a thread to ask its agent for one.");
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

function converters(t: Thread | null, src: ProjectSource): HTMLElement {
  const link = (kind: string, target: string, label: string) => h("a.button.small", { href: mediaUrl(`/api/projects/${state.projectId}/export?kind=${kind}&target=${encodeURIComponent(target)}${t ? `&thread=${t.id}` : ""}`) }, label);
  return h("table.log", null, listTargets(src.project).map((x) => {
    const l = targetLabel(x);
    return h("tr", null, h("td", null, l), h("td", null,
      x.kind === "shot" ? link("lottie", l, "⇩ Lottie") : [link("otio", l, "⇩ OTIO"), " ", link("edl", l, "⇩ EDL")]));
  }));
}
