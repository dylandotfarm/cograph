/** The panels around the player: the head, the transport, the alerts, the chat button and the approval. */
import { h, clear, act, toast } from "../dom.js";
import { post, mediaUrl } from "../api.js";
import { state, currentThread } from "../state.js";
import { addToChat } from "../thread.js";
import { mountImage } from "../image.js";
import { timecode } from "../../format/animate.js";
import type { Note, Render, RenderApproved } from "../../api/types.js";
import { open, setCompare } from "./data.js";
import { stop, seek, toggle } from "./player.js";
import { clearLoop } from "./input.js";
import { paintBottom } from "./details.js";
import { isDone, onItem, renderName, total, type Compare, type ReviewView } from "./view.js";

export function paintAll(v: ReviewView) {
  paintHead(v); paintTransport(v); paintTools(v); paintNoteForm(v); paintNotes(v); paintActions(v); paintBottom(v); paintAlerts(v);
  v.dirty = true;
}

export function paintAlerts(v: ReviewView) {
  const bad = (v.render?.checks?.checks ?? []).filter((x) => x.status === "warn" || x.status === "fail");
  if (bad.length === 0) { v.alertsOpen = false; clear(v.alerts); return; }
  const fail = bad.some((x) => x.status === "fail");
  clear(v.alerts,
    v.alertsOpen ? h("div.alerts-list", null, bad.map((x) => h(`div.${x.status === "fail" ? "err" : "warn"}`, null, h("b", null, `${x.title}: `), x.detail))) : null,
    h(`button.alerts-btn${fail ? ".bad" : ""}`, {
      title: `${bad.length} check${bad.length > 1 ? "s" : ""} of this render did not pass: click to ${v.alertsOpen ? "close" : "read"}`,
      onclick: (e: Event) => { e.stopPropagation(); v.alertsOpen = !v.alertsOpen; paintAlerts(v); },
    }, "⚠", bad.length > 1 ? h("span.n", null, String(bad.length)) : null));
}

function renderOption(r: Render, render: Render): HTMLElement {
  const when = new Date(r.created).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return h("option", { value: r.id, selected: r.id === render.id }, `${r.draft ? "draft" : `v${r.version}`} ${r.target} · ${r.status}${r.review !== "none" ? ` · ${r.review}` : ""} · ${when}`);
}

function compareOption(v: ReviewView, r: Render): HTMLElement {
  return h("option", { value: r.id, selected: v.cmpRender?.id === r.id }, String(r.target).startsWith("file:") ? `file ${r.target.slice(5)}` : `${r.draft ? "draft" : `v${r.version}`} ${r.target}${r.review === "approved" ? " ✓ approved" : ""}`);
}

export function paintHead(v: ReviewView) {
  const render = v.render;
  if (!render) return;
  const sel = h("select.input", { onchange: (e: Event) => { state.renderId = (e.target as HTMLSelectElement).value; open(v, state.renderId!); } },
    v.renders.map((r) => renderOption(r, render)));
  // Any other render or file of the thread can be the other side: an earlier version, or a reference video.
  const others = v.renders.filter((r) => r.id !== render.id && r.status === "done").sort((a, b) => (a.target === render.target ? -1 : 0) - (b.target === render.target ? -1 : 0));
  const cmpSel = h("select.input", { onchange: (e: Event) => setCompare(v, (e.target as HTMLSelectElement).value || null).then(() => paintHead(v)) },
    h("option", { value: "" }, "compare with…"),
    others.map((r) => compareOption(v, r)));
  const modes = v.cmpRender ? (["side", "wipe", "diff"] as Compare[]).map((m) => h(`button.small${v.compare === m ? ".on" : ""}`, { onclick: () => { v.compare = m; v.dirty = true; paintHead(v); } }, m)) : null;
  if (v.opts.fileItem) {
    clear(v.head, h("span.rtitle", null, h("b", null, render.target.slice(5))), h("span.dim", null, ` ${render.info?.width ?? ""}×${render.info?.height ?? ""} · ${render.info?.frames ?? "?"} frames`), h("span.spacer"), h("span", null, cmpSel), modes);
    return;
  }
  clear(v.head,
    h("span.rtitle", null, render.draft ? "draft" : `v${render.version}`, " ", h("b", null, render.target)),
    h("span", null, sel),
    render.commit_sha ? h("span.dim", null, ` ${render.commit_sha.slice(0, 8)}`) : null,
    h(`span.review-state.${render.review}`, null, render.review === "none" ? "" : render.review),
    h("span.spacer"),
    h("span", null, cmpSel), modes);
}

export function paintFrameLabel(v: ReviewView) {
  if (v.frameLabel && v.render?.info) v.frameLabel.textContent = `${String(v.frame).padStart(4, " ")} / ${total(v) - 1}  ${timecode(v.frame, v.render.info.rate)}`;
}

export function paintTransport(v: ReviewView) {
  if (!isDone(v)) { clear(v.transport); return; }
  const render = v.render;
  const frameLabel = v.frameLabel = h("span.frame-label");
  const loop = () => { v.dirty = true; paintTransport(v); };
  clear(v.transport,
    h("button.small", { onclick: () => seek(v, v.loopIn ?? 0), title: "start (home)" }, "|◀"),
    h("button.small", { onclick: () => seek(v, v.frame - 1), title: "back one frame (←)" }, "◀"),
    h("button.small.play", { onclick: () => toggle(v), title: "play (space)" }, v.playing ? "❚❚" : "▶"),
    h("button.small", { onclick: () => seek(v, v.frame + 1), title: "next frame (→)" }, "▶"),
    h("button.small", { onclick: () => seek(v, v.loopOut ?? total(v) - 1), title: "end (end)" }, "▶|"),
    frameLabel,
    h("span.loop", null, "loop ",
      h("button.small", { onclick: () => { v.loopIn = v.frame; loop(); }, title: "loop in (i)" }, `in ${v.loopIn ?? "–"}`),
      h("button.small", { onclick: () => { v.loopOut = v.frame; loop(); }, title: "loop out (o)" }, `out ${v.loopOut ?? "–"}`),
      v.loopIn !== null || v.loopOut !== null ? h("button.small", { onclick: () => clearLoop(v), title: "clear (x)" }, "×") : null),
    render.info?.hasAudio ? h("button.small", { onclick: () => { v.muted = !v.muted; if (v.audio) v.audio.gain.gain.value = v.muted ? 0 : 1; paintTransport(v); } }, v.muted ? "♪ muted" : "♪ sound") : h("span.dim", null, "no sound"),
    h("span.spacer"),
    h("a.small", { href: mediaUrl(`/api/renders/${render.id}/file/video.mp4?download=1`) }, "⇩ mp4"),
    h("button.small", { title: "open the contact sheet to draw on it", onclick: () => openSheet(v) }, "contact sheet"));
  paintFrameLabel(v);
}

function paintTools(v: ReviewView) {
  if (!isDone(v)) { clear(v.tools); return; }
  clear(v.tools, v.ink.bar);
}

/** Open the contact sheet in the drawing view, in place of the player. */
function openSheet(v: ReviewView) {
  const render = v.render;
  if (!render || v.sheet) return;
  stop(v);
  const host = h("div.sheet-host");
  v.el.append(host);
  v.root.hidden = true;
  const close = () => { v.sheet?.unmount(); host.remove(); v.sheet = null; v.root.hidden = false; v.dirty = true; };
  v.sheet = { host, unmount: mountImage(host, {
    url: mediaUrl(`/api/renders/${render.id}/file/contact.png`),
    label: `${renderName(render)} · contact sheet`,
    base: { renderId: render.id, surface: "contact", ...(onItem(v, render) ?? {}) },
    downloadUrl: mediaUrl(`/api/renders/${render.id}/file/contact.png?download=1`),
    back: { label: "player", go: close },
  }) };
}

/**
 * Put the drawing in progress (or the plain frame) into the chat composer.
 * The person writes the words there, and the agent gets the image of the
 * drawing with the JSON of its shapes.
 */
function paintNoteForm(v: ReviewView) {
  if (!isDone(v)) { clear(v.noteForm); return; }
  const t = currentThread();
  clear(v.noteForm, h("div.add-chat", null,
    h(`button${v.showDetails ? ".on" : ""}`, { title: "the automated checks, the changes and the history of this render", onclick: () => { v.showDetails = !v.showDetails; localStorage.setItem("cograph-review-details", v.showDetails ? "1" : "0"); paintBottom(v); paintNoteForm(v); } }, "details"),
    t ? h("button.primary", { onclick: () => addDrawover(v, t.id), title: "put this frame, with the drawing, into the chat; write your words there" }, "→ add to chat") : null,
    h("span.spacer"),
    v.actions));
}

/** Save the drawing as a drawover, and put its chip into the composer of the thread. */
async function addDrawover(v: ReviewView, threadId: string) {
  const ink = v.ink;
  const [fin, fout] = noteRange(v);
  const n = await act(() => {
    const render = v.render!;
    return post<Note>(`/api/projects/${state.projectId}/drawovers`, { ...(onItem(v, render) ?? { renderId: render.id }), threadId, frameIn: fin, frameOut: fout, shapes: ink.draft });
  });
  if (!n) return;
  const what = renderName(v.render!);
  addToChat(threadId, { kind: "drawover", id: n.id, label: `${what} · frame ${fin}${fout !== fin ? `-${fout}` : ""}${ink.draft.length ? ` · ${ink.draft.length} shape${ink.draft.length > 1 ? "s" : ""}` : ""}`, thumb: mediaUrl(`/api/drawovers/${n.id}/image`) });
  ink.clear();
}

/** The frames of a new note: the loop range if one is set, or the frame on screen. */
function noteRange(v: ReviewView): [number, number] {
  const fin = v.loopIn ?? v.frame;
  return [fin, v.loopIn !== null || v.loopOut !== null ? (v.loopOut ?? total(v) - 1) : v.frame];
}

/** The drawovers live in the chat; the player shows them only as marks on the timeline. */
export function paintNotes(v: ReviewView) {
  v.dirty = true;
}

export function paintActions(v: ReviewView) {
  if (!isDone(v)) { clear(v.actions); return; }
  if (v.render.draft) { clear(v.actions); return; }
  const approved = v.render.review === "approved";
  clear(v.actions,
    approved ? h("span.approved-tag", null, "✓ approved") : h("button.ok.small", { onclick: () => approve(v) }, "✓ approve version"));
}

/** Ask for a comment, and approve the open render. The branch goes into the merge queue. */
function approve(v: ReviewView) {
  const render = v.render!;
  const body = prompt(`Approve v${render.version} of ${render.target}? The branch goes into the merge queue.\nA comment (optional):`, "");
  if (body !== null) act(async () => {
    await post<RenderApproved>(`/api/renders/${v.render!.id}/approve`, { body: body || undefined });
    toast("approved: the branch is in the merge queue");
    v.render!.review = "approved";
    paintHead(v);
    paintActions(v);
  });
}
