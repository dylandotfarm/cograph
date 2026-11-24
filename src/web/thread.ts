/**
 * The conversation of a thread: the messages of people and the agent, tool
 * calls, renders, reviews and changes, and the composer.
 */
import { h, clear, act, md, toast } from "./dom.js";
import { post, fileToBase64, mediaUrl } from "./api.js";
import { state, currentThread, emitLocal } from "./state.js";
import { openRender, selectThread } from "./main.js";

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
let listEl: HTMLElement | null = null;
const itemEls = new Map<string, HTMLElement>();
let pending: File[] = [];
const drafts = new Map<string, string>();

/** Paint the conversation again from the start, for example when its items arrive. */
export function resetThreadView() {
  shownThread = null;
}

export function renderThread(el: HTMLElement, item?: any) {
  const t = currentThread();
  if (!t) {
    shownThread = null;
    clear(el, h("div.empty", null,
      h("pre.logo", null, "┌──────────────────────────────┐\n│ cograph                      │\n│ many agents · many people    │\n└──────────────────────────────┘"),
      h("p", null, state.projectId ? "Pick a thread on the left, or start one. A thread is one agent on one branch, for one task." : "Pick or make a project."),
      state.projectId ? h("p.dim", null, "Each thread has a space on the right. The agent puts its work there: renders, images, videos, a board, a live preview. You draw on it, write notes, drop in reference files, and send the feedback back. On the right now: the source of main, live.") : null));
    return;
  }
  if (item && shownThread === t.id && listEl) {
    const atBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 40;
    const node = itemView(item);
    const old = itemEls.get(item.id);
    if (old) old.replaceWith(node);
    else listEl.append(node);
    itemEls.set(item.id, node);
    if (atBottom) listEl.scrollTop = listEl.scrollHeight;
    return;
  }
  if (shownThread === t.id && listEl && !item) {
    // Only the header and the composer change; keep the list and its scroll.
    el.querySelector(".thread-head")?.replaceWith(header(t));
    return;
  }
  shownThread = t.id;
  itemEls.clear();
  listEl = h("div.items");
  for (const it of state.items) {
    const node = itemView(it);
    itemEls.set(it.id, node);
    listEl.append(node);
  }
  clear(el, header(t), listEl, composer(t));
  requestAnimationFrame(() => { if (listEl) listEl.scrollTop = listEl.scrollHeight; });
}

/** What a person calls the state of a thread. */
export function stateLabel(s: string): string {
  return s === "approved" ? "settling" : s === "merged" ? "settled" : s;
}

function header(t: any): HTMLElement {
  const canWork = state.me?.role !== "reviewer";
  const closed = t.state === "merged" || t.state === "archived";
  return h("div.thread-head", null,
    h("div.title", { title: "click to rename", onclick: () => {
      const title = prompt("Rename the thread:", t.title);
      if (title?.trim()) act(() => post(`/api/threads/${t.id}/rename`, { title }));
    } }, t.kind !== "general" ? [h("span.kind", null, `[${t.kind}]`), " "] : null, t.title),
    h("div.meta", null,
      h("span", null, t.branch), " · ", h(`span.state-${t.state}`, null, stateLabel(t.state)), " · ",
      h(`span.st-${t.status}`, null, t.status === "running" ? "working…" : t.status),
      t.target ? [" · ", h("span", null, t.target)] : null),
    h("div.btns", null,
      t.status === "running" ? h("button", { onclick: () => act(() => post(`/api/threads/${t.id}/interrupt`), "interrupted") }, "■ stop") : null,
      !closed && canWork ? h("button", { title: "merge main into this branch", onclick: () => act(async () => { const r = await post(`/api/threads/${t.id}/sync`); toast(r.output || "up to date"); }) }, "⇣ sync main") : null,
      !closed && canWork && t.state !== "approved" ? h("button.ok", { title: "you are done with this thread: its branch goes into the merge queue, and the queue merges it into main", onclick: () => { if (confirm(`Settle "${t.title}"? Its branch goes into the merge queue.`)) act(() => post(`/api/threads/${t.id}/settle`, {}), "settling: the branch is in the merge queue"); } }, "✓ settle") : null,
    ));
}

function composer(t: any): HTMLElement {
  if (state.me?.role === "reviewer") return h("div.composer.dim", null, "A reviewer draws and writes notes in the space; only an artist or an owner writes to the agent.");
  const closed = t.state === "merged" || t.state === "archived";
  const ta = h("textarea.input", { rows: 3, placeholder: closed
    ? `The thread is ${stateLabel(t.state)}. A message revives it: the agent goes on from where it stopped.`
    : `Write to the agent as ${state.me?.name}. Enter sends, shift+enter is a new line. Drop or paste files here. Drawings from the space wait here until you send.` }) as HTMLTextAreaElement;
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
    const ok = await act(() => post(`/api/threads/${t.id}/messages`, {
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
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    pending.push(...files.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `pasted-${stamp}${i ? `-${i}` : ""}.png`, { type: f.type }))));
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

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A drawover, a card or a file that went with a message: a small chip, not the JSON that the agent read. */
function chipView(c: any): HTMLElement {
  if (c.kind === "drawover") {
    const url = mediaUrl(`/api/drawovers/${c.id}/image`);
    return h("a.msg-chip.drawover", { href: url, target: "_blank", title: "open the drawing" }, h("img.chip-thumb", { src: url, loading: "lazy" }), `[ ${c.label} ]`);
  }
  if (c.kind === "item") return h("span.msg-chip.item", { title: "open it in the space", onclick: () => emitLocal({ type: "focus-item", itemId: c.id }) }, `[ ${c.label} ]`);
  return h("span.msg-chip", null, `[ ${c.label} ]`);
}

function itemView(it: any): HTMLElement {
  const d = it.data ?? {};
  switch (it.kind) {
    case "user":
      return h(`div.item.user${d.queued ? ".queued" : ""}`, null,
        h("div.who", null, h("span.name", null, it.author), d.authorKind === "agent" ? h("span.tag", null, "agent") : null, h("span.time", null, time(it.created)), d.queued ? h("span.tag", null, "queued") : null),
        d.text ? md(d.text) : null,
        (d.chips ?? []).length ? h("div.msg-chips", null, d.chips.map((c: any) => chipView(c)))
          : (d.images ?? []).length ? h("div.dim", null, `${d.images.length} image${d.images.length > 1 ? "s" : ""} attached`) : null);
    case "assistant":
      return h("div.item.assistant", null, h("div.who", null, h("span.name", null, "agent"), h("span.time", null, time(it.created))), md(d.text ?? ""));
    case "tool": {
      const out = h("pre.tool-out", { hidden: true }, d.output ?? "");
      return h(`div.item.tool.${d.status}`, { onclick: () => { out.hidden = !out.hidden; } },
        h("span.glyph", null, d.status === "running" ? "◐" : d.status === "error" ? "✕" : "·"),
        h("span.tname", null, d.name), " ", h("span.tsum", null, d.summary ?? ""), out);
    }
    case "render": {
      const pct = Math.round((d.progress ?? 0) * 100);
      const bar = d.status === "rendering" ? h("span.bar", null, "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10)), ` ${pct}%`) : null;
      return h(`div.item.render.${d.status}`, { onclick: () => openRender(d.renderId) },
        h("span.glyph", null, "▶"),
        h("b", null, d.draft ? "draft" : `v${d.version}`), ` ${d.target} · ${d.status}`, bar,
        d.checks ? h(`span.check.${d.checks}`, null, ` checks ${d.checks}`) : null,
        d.review && d.review !== "none" ? h("span.dim", null, ` · review ${d.review}`) : null,
        d.status === "done" ? h("img.thumb", { src: mediaUrl(`/api/renders/${d.renderId}/file/frames/00000.jpg`), loading: "lazy" }) : null,
        d.error ? h("div.err", null, d.error) : null);
    }
    case "review":
      return h(`div.item.review.${d.decision}`, { onclick: () => openRender(d.renderId) },
        h("div.who", null, h("span.name", null, "reviewer"), h("span.tag", null, "agent"), h("span.time", null, time(it.created))),
        h("div", null, h("b", null, d.decision === "approve" ? "✓ approves" : d.decision === "changes" ? "✎ asks for changes" : "? no clear verdict"), d.notes ? ` · ${d.notes} notes` : ""),
        md(d.summary ?? ""));
    case "change":
      return h("div.item.change", null, h("span.glyph", null, "◆"), h("b", null, `${d.kind === "edit" ? "change" : d.kind} `), d.reason,
        h("span.dim", null, ` · ${(d.files ?? []).length} files${d.commit ? ` · ${String(d.commit).slice(0, 8)}` : ""}${(d.notes ?? []).length ? ` · answers ${d.notes.length} note${d.notes.length > 1 ? "s" : ""}` : ""}`));
    case "result":
      return h(`div.item.result${d.ok ? "" : ".bad"}`, null, `── turn ${d.ok ? "done" : `ended: ${d.error ?? "error"}`}${d.durationMs ? ` in ${(d.durationMs / 1000).toFixed(0)} s` : ""}${d.costUsd ? ` · $${Number(d.costUsd).toFixed(2)}` : ""} ──`);
    case "error":
      return h("div.item.error", null, "✕ ", d.text);
    default:
      return h("div.item.event", { onclick: d.renderId ? () => openRender(d.renderId) : undefined }, h("span.glyph", null, "•"), " ", d.text ?? it.kind, h("span.time", null, time(it.created)));
  }
}
