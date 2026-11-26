/**
 * The conversation of a thread: the messages of people and the agent, tool
 * calls, renders, reviews and changes, and the composer.
 */
import * as z from "zod/mini";
import { h, clear, act, toast, namePasted } from "./dom.js";
import { post, fileToBase64 } from "./api.js";
import { state, currentThread } from "./state.js";
import { type Item, Merging, Ok, Thread } from "../api/types.js";
import { makeList, paintList, type ChatList } from "./chat.js";

/** A drawover or a card of the space that waits in the composer, to go with the next message. */
export interface Chip {
  kind: "drawover" | "item";
  id: string;
  label: string;
  thumb?: string;
}

const chips = new Map<string, Chip[]>();
let chipsHost: HTMLElement | null = null;
let composerInput: HTMLTextAreaElement | null = null;
let paintAttachments: (() => void) | null = null;

/** Put a file (for example a snapshot of the canvas) into the composer. */
export function addFileToChat(file: File) {
  pending.push(file);
  paintAttachments?.();
  composerInput?.focus();
}

/** Put a drawover or a card into the composer of a thread. */
export function addToChat(threadId: string, chip: Chip) {
  const list = chips.get(threadId) ?? [];
  if (!list.some((c) => c.kind === chip.kind && c.id === chip.id)) list.push(chip);
  chips.set(threadId, list);
  paintAttachments?.();
  composerInput?.focus();
}

let shownThread: string | null = null;
let list: ChatList | null = null;
let pending: File[] = [];
const drafts = new Map<string, string>();

/** Paint the conversation again from the start, for example when its items arrive. */
export function resetThreadView() {
  shownThread = null;
}

export function renderThread(el: HTMLElement, item?: Item) {
  const t = currentThread();
  if (!t) {
    shownThread = null;
    clear(el, h("div.empty", null,
      h("pre.logo", null, "┌──────────────────────────────┐\n│ cograph                      │\n│ many agents · many people    │\n└──────────────────────────────┘"),
      h("p", null, state.projectId ? "Pick a thread on the left, or start one. A thread is one agent on one branch, for one task." : "Pick or make a project."),
      state.projectId ? h("p.dim", null, "Each thread has a space on the right. The agent puts its work there: renders, images, videos, a board. You draw on it, write notes, drop in files (each one becomes part of the project), and send the feedback back. On the right now: the renders of main.") : null));
    return;
  }
  if (shownThread === t.id && list) {
    // Keep the list and its scroll: paint the rows that changed, and the header when the thread changed.
    if (!item) el.querySelector(".thread-head")?.replaceWith(header(t));
    paintList(list, state.items, t.status === "running");
    return;
  }
  shownThread = t.id;
  list = makeList();
  paintList(list, state.items, t.status === "running");
  clear(el, header(t), list.el, composer(t));
  requestAnimationFrame(() => { if (list) list.el.scrollTop = list.el.scrollHeight; });
}

/** What a person calls the state of a thread. */
export function stateLabel(s: string): string {
  return s === "approved" ? "settling" : s === "merged" ? "settled" : s;
}

function header(t: Thread): HTMLElement {
  const closed = t.state === "merged" || t.state === "archived";
  return h("div.thread-head", null,
    h("div.title-row", null,
      h("div.title", { title: "click to rename", onclick: () => {
        const title = prompt("Rename the thread:", t.title);
        if (title?.trim()) act(() => post(`/api/threads/${t.id}/rename`, Thread, { title }));
      } }, t.kind !== "general" ? [h("span.kind", null, `[${t.kind}]`), " "] : null, t.title),
      !closed && t.behind > 0 ? syncButton(t) : null),
    h("div.meta", null,
      h("span", null, t.branch), " · ", h(`span.state-${t.state}`, null, stateLabel(t.state)), " · ",
      h(`span.st-${t.status}`, null, t.status === "running" ? "working…" : t.status),
      t.target ? [" · ", h("span", null, t.target)] : null),
    h("div.btns", null,
      t.status === "running" ? h("button", { onclick: () => act(() => post(`/api/threads/${t.id}/interrupt`, Ok), "interrupted") }, "■ stop") : null,
      !closed && t.state !== "approved" ? h("button.ok", { title: "you are done with this thread: its branch goes into the merge queue, and the queue merges it into main", onclick: () => { if (confirm(`Settle "${t.title}"? Its branch goes into the merge queue.`)) act(() => post(`/api/threads/${t.id}/settle`, Merging, {}), "settling: the branch is in the merge queue"); } }, "✓ settle") : null,
    ));
}

/** "sync main": merge main into the branch. The header shows it only when main has commits that the branch does not have. */
function syncButton(t: Thread): HTMLElement {
  const changes = t.behind === 1 ? "1 settled change" : `${t.behind} settled changes`;
  return h("button.sync", {
    title: `main has ${changes} that this branch does not have. Click to merge main into this branch.`,
    onclick: () => act(async () => { const r = await post(`/api/threads/${t.id}/sync`, z.object({ ok: z.boolean(), output: z.string() })); toast(r.output || "up to date"); }),
  }, "⇣ sync main");
}

function composer(t: Thread): HTMLElement {
  const ta = h("textarea.input", { rows: 3, placeholder: "Message the agent…" }) as HTMLTextAreaElement;
  ta.value = drafts.get(t.id) ?? "";
  ta.addEventListener("input", () => drafts.set(t.id, ta.value));
  const files = h("div.files");
  chipsHost = files;
  composerInput = ta;
  const showFiles = () => {
    const list = chips.get(t.id) ?? [];
    clear(files,
      list.map((c, i) => h(`span.chip.${c.kind}`, { title: c.label },
        c.thumb ? h("img.chip-thumb", { src: c.thumb }) : null, c.label,
        h("button.x", { onclick: () => { list.splice(i, 1); showFiles(); } }, "×"))),
      pending.map((f, i) => h("span.chip", null, f.name, h("button.x", { onclick: () => { pending.splice(i, 1); showFiles(); } }, "×"))));
  };
  paintAttachments = showFiles;
  showFiles();
  const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
  fileInput.addEventListener("change", () => { pending.push(...Array.from(fileInput.files ?? [])); showFiles(); });
  const send = async () => {
    const text = ta.value.trim();
    const list = chips.get(t.id) ?? [];
    if (!text && pending.length === 0 && list.length === 0) return;
    const payload = await Promise.all(pending.map(async (f) => ({ name: f.name, data: await fileToBase64(f) })));
    const ok = await act(() => post(`/api/threads/${t.id}/messages`, Ok, {
      text, files: payload,
      drawovers: list.filter((c) => c.kind === "drawover").map((c) => c.id),
      items: list.filter((c) => c.kind === "item").map((c) => c.id),
    }));
    if (ok) {
      ta.value = "";
      drafts.delete(t.id);
      pending = [];
      chips.delete(t.id);
      showFiles();
    }
  };
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  // A pasted screenshot goes with the message, and into the space.
  ta.addEventListener("paste", (e) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    pending.push(...namePasted(files));
    showFiles();
  });
  const wrap = h("div.composer", null, files, ta, h("div.btns", null,
    h("button", { onclick: () => fileInput.click() }, "+ file"), fileInput,
    h("button.primary", { onclick: send }, "send ⏎")));
  wrap.addEventListener("dragover", (e) => { e.preventDefault(); wrap.classList.add("drop"); });
  wrap.addEventListener("dragleave", () => wrap.classList.remove("drop"));
  wrap.addEventListener("drop", (e) => {
    e.preventDefault();
    wrap.classList.remove("drop");
    pending.push(...Array.from(e.dataTransfer?.files ?? []));
    showFiles();
  });
  return wrap;
}
