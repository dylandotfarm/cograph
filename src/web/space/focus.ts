/**
 * The bar of a space, and the focus view: one card, open to play it, draw on
 * it and write notes.
 */
import type { SpaceCard } from "../../api/types.js";
import { mediaUrl } from "../api.js";
import { mountBoard } from "../board.js";
import { clear, h } from "../dom.js";
import { itemSource, mountImage } from "../image.js";
import { mountReview } from "../review.js";
import { currentThread, state } from "../state.js";
import { addText, load } from "./data.js";
import { inkToChat } from "./ink.js";
import { kindLabel, OLD_PREVIEW, size } from "./posters.js";
import { fit, type SpaceView } from "./view.js";

export function paintBar(sv: SpaceView) {
  const th = currentThread();
  if (!th) return;
  const { focus, ink } = sv;
  const closed = th.state === "merged" || th.state === "archived";
  // A settled space has no tools, so it shows no bar until a card is open.
  sv.bar.hidden = !focus && closed;
  clear(sv.bar,
    focus ? [h("button.small", { onclick: () => closeFocus(sv), title: "back to the space (esc)" }, "◀ space"), h("span.ftitle", null, ` ${focus.item.title} `), h("span.dim", null, kindLabel(focus.item)), h("span.spacer")] : null,
    !focus && !closed ? [
      ink.bar,
      ink.draft.length ? h("button.primary.small", { title: "a drawing on one card becomes a drawover on that card; a drawing across the canvas goes as a snapshot", onclick: () => inkToChat(sv) }, "→ add to chat") : null,
      h("button.small", { onclick: () => sv.fileInput.click(), title: "add an image, a video, a sound or any file" }, "+ file"),
      h("button.small", { onclick: () => addText(sv) }, "+ text"),
      h("button.small", { onclick: () => fit(sv) }, "fit"),
    ] : null,
    null);
}

/** Mount the view of the kind of the card in body, on renderId when it is given. Returns the function that unmounts it. */
function mountCard(sv: SpaceView, it: SpaceCard, body: HTMLElement, renderId?: string): () => void {
  if (it.kind === "render" || (it.kind === "media" && it.render)) {
    return mountReview(body, { renderId: renderId ?? it.render?.id ?? it.ref ?? undefined, itemId: it.id, fileItem: it.kind === "media" });
  }
  if (it.kind === "media" && it.meta.class === "image") {
    return mountImage(body, itemSource(it, sv.items.filter((x) => x.kind === "media" && x.meta.class === "image" && x.id !== it.id)));
  }
  if (it.kind === "board") {
    state.boardId = it.ref;
    return mountBoard(body, { itemId: it.id });
  }
  if (it.kind === "preview") body.append(h("div.focus-text", null, OLD_PREVIEW));
  else if (it.kind === "text") body.append(h("div.focus-text", null, it.meta.text));
  else {
    body.append(h("div.focus-file", null, h("div.big", null, "▤"), h("h3", null, it.meta.name), h("div.dim", null, `${it.meta.mime} · ${size(it.meta.size ?? 0)}`),
      h("a.button", { href: mediaUrl(`/api/space/${it.id}/file?download=1`) }, "⇩ download")));
  }
  return () => {};
}

export function openFocus(sv: SpaceView, it: SpaceCard, renderId?: string) {
  closeFocus(sv);
  sv.savedView.set("v", { ...sv.view });
  clear(sv.focusEl);
  const body = h("div.focus-body");
  sv.focusEl.append(body);
  const unmount = mountCard(sv, it, body, renderId);
  sv.focus = { item: it, unmount };
  sv.stage.hidden = true;
  sv.focusEl.hidden = false;
  paintBar(sv);
}

export function closeFocus(sv: SpaceView) {
  if (!sv.focus) return;
  sv.focus.unmount();
  sv.focus = null;
  sv.focusEl.replaceChildren();
  sv.focusEl.hidden = true;
  sv.stage.hidden = false;
  paintBar(sv);
  load(sv);
}

/** Esc closes the open card. The drawing keys work on the canvas when no card is open. Returns the function that stops the listener. */
export function bindKeys(sv: SpaceView): () => void {
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Escape" && sv.focus) { closeFocus(sv); return; }
    if (!sv.focus && sv.ink.key(e)) e.preventDefault();
  };
  document.addEventListener("keydown", onKey);
  return () => document.removeEventListener("keydown", onKey);
}
