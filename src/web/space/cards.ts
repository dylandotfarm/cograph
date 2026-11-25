/**
 * The cards on the canvas of a space: their head, and the drag to move or
 * resize them.
 */
import { Ok, type SpaceCard, SpaceItem } from "../../api/types.js";
import { api } from "../api.js";
import { act, h } from "../dom.js";
import { toChat } from "./data.js";
import { openFocus } from "./focus.js";
import { kindLabel, poster } from "./posters.js";
import { applyView, canChange, type SpaceView } from "./view.js";

export function paintCards(sv: SpaceView) {
  sv.world.replaceChildren();
  sv.cardEls.clear();
  for (const it of sv.items) {
    const el = card(sv, it);
    sv.cardEls.set(it.id, el);
    sv.world.append(el);
  }
  applyView(sv);
}

/** The number of open notes on a card: on the card, on its render, or on its board. */
function openNotes(sv: SpaceView, it: SpaceCard): number {
  const itemNotes = sv.notes.filter((n) => !n.parent_id && (n.item_id === it.id || (it.render && n.render_id === it.render.id) || (it.kind === "board" && n.board === it.ref)));
  return itemNotes.filter((n) => n.status === "open" || n.status === "sent").length;
}

function card(sv: SpaceView, it: SpaceCard): HTMLElement {
  const open = openNotes(sv, it);
  const changes = canChange();
  const el = h(`div.card.k-${it.kind}${it.author_kind === "person" ? ".by-person" : ""}`, { style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px` } },
    h("div.card-head", null,
      h("span.ckind", null, kindLabel(it)),
      h("span.ctitle", { title: it.title }, it.title),
      open ? h("span.cnotes", null, `✎${open}`) : null,
      h("span.cby", null, it.created_by),
      h("button.x", { title: "put it in the chat, to go with your next message", onclick: (e: Event) => { e.stopPropagation(); toChat(it); } }, "→"),
      h("button.x", { title: "open (double-click)", onclick: (e: Event) => { e.stopPropagation(); openFocus(sv, it); } }, "⤢"),
      changes ? h("button.x", { title: "remove from the space", onclick: (e: Event) => {
        e.stopPropagation();
        if (confirm(`Remove "${it.title}" from the space?`)) act(() => api("DELETE", `/api/space/${it.id}`, Ok));
      } }, "×") : null),
    poster(sv, it),
    it.meta?.note ? h("div.card-note", null, it.meta.note) : null,
    h("div.card-resize", { title: "drag to resize" }));
  el.addEventListener("dblclick", () => openFocus(sv, it));
  // Drag the head to move the card; drag the corner to resize it.
  bindDrag(sv, it, el, el.querySelector(".card-head") as HTMLElement, "move", changes);
  bindDrag(sv, it, el, el.querySelector(".card-resize") as HTMLElement, "size", changes);
  return el;
}

function bindDrag(sv: SpaceView, it: SpaceCard, el: HTMLElement, handle: HTMLElement, mode: "move" | "size", changes: boolean) {
  let start: { x: number; y: number; ix: number; iy: number; iw: number } | null = null;
  handle.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).tagName === "BUTTON" || !changes) return;
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w };
  });
  handle.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dx = (e.clientX - start.x) / sv.view.k, dy = (e.clientY - start.y) / sv.view.k;
    if (mode === "move") { it.x = start.ix + dx; it.y = start.iy + dy; el.style.left = `${it.x}px`; el.style.top = `${it.y}px`; }
    else { it.w = Math.max(160, start.iw + dx); el.style.width = `${it.w}px`; }
  });
  handle.addEventListener("pointerup", () => {
    if (!start) return;
    const moved = it.x !== start.ix || it.y !== start.iy || it.w !== start.iw;
    start = null;
    if (moved) act(() => api("PATCH", `/api/space/${it.id}`, SpaceItem, { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w) }));
  });
}
