/**
 * The artifacts tab.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, box, ago } from "./dom.js";
import { api, get, post, mediaUrl } from "./api.js";
import { size } from "../api/assetfilter.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { errorMessage } from "../node/errors.js";
import { Approved, Artifact, Ok, type Thread } from "../api/types.js";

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
