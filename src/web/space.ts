/**
 * The space of a thread: a free canvas of cards. The agent puts there what a
 * person should review (renders, draft renders, files, a board, a text), and
 * a person adds references by dropping files on it. Each card opens into a
 * focus view to play it, draw on it and write notes. One button sends all of
 * the feedback to the agent.
 *
 * The modules in src/web/space/ hold the parts. Each part gets one SpaceView
 * object with the state of the space.
 */
import { h, clear, toast } from "./dom.js";
import { state, onEvent, currentThread, type ClientEvent } from "./state.js";
import { Drawing } from "./draw.js";
import { errorMessage } from "../node/errors.js";
import { paintCards } from "./space/cards.js";
import { bindFiles, focusRender, load, reload } from "./space/data.js";
import { bindKeys, closeFocus, openFocus, paintBar } from "./space/focus.js";
import { bindInk } from "./space/ink.js";
import { applyView, bindStage, fit, highlight, paintInk, savedCamera, type SpaceView } from "./space/view.js";

/** Make the elements and the state of a space in el. */
function makeView(el: HTMLElement): SpaceView {
  const bar = h("div.space-bar");
  const world = h("div.space-world");
  // Drawing on the canvas itself: an overlay in screen pixels, with shapes in
  // units of 1000 canvas pixels, so the shared tools work here too.
  const inkCanvas = h("canvas.space-ink") as HTMLCanvasElement;
  const gridCanvas = h("canvas.space-grid") as HTMLCanvasElement;
  const stage = h("div.space-stage", null, gridCanvas, world, inkCanvas);
  const focusEl = h("div.space-focus");
  const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
  clear(el, h("div.space", null, bar, stage, focusEl, fileInput));
  focusEl.hidden = true;
  const viewKey = `cograph-space-view:${currentThread()?.id ?? ""}`;
  const sv: SpaceView = {
    disposed: false, items: [], notes: [], source: null, images: new Map(),
    view: savedCamera(viewKey) ?? { x: 30, y: 30, k: 0.8 },
    focus: null, savedView: new Map(), cardEls: new Map(),
    bar, world, inkCanvas, gridCanvas, stage, focusEl, fileInput,
    ink: new Drawing(() => { paintInk(sv); paintBar(sv); }, "none", (t) => { stage.classList.toggle("drawing", t !== "none"); paintBar(sv); }),
    inking: false, pan: null, viewKey, saveTimer: null, reloadTimer: null, frame: null, idleTimer: null,
  };
  return sv;
}

/** Show the card that the chat asked for, when the space has it. A space that still loads shows it after the load. */
function showPending(sv: SpaceView, loaded = false) {
  const id = state.highlightId;
  if (!id || (!loaded && !sv.items.length)) return;
  state.highlightId = null;
  if (!highlight(sv, id, () => closeFocus(sv))) toast("the card is no longer in the space");
}

/** Change the space for an event of the server or of the client. */
function onSpaceEvent(sv: SpaceView, e: ClientEvent) {
  if (e.type === "focus-render") { focusRender(sv, e.renderId); return; }
  if (e.type === "focus-item") { const it = sv.items.find((x) => x.id === e.itemId); if (it) openFocus(sv, it); return; }
  if (e.type === "highlight-item") { showPending(sv); return; }
  if (e.threadId !== state.threadId) return;
  if (e.type === "space" || e.type === "note" || e.type === "change") { if (!sv.focus) reload(sv); else load(sv); }
  if (e.type === "render") {
    const it = sv.items.find((x) => x.render?.id === e.render?.id);
    if (it) { it.render = e.render; if (!sv.focus) paintCards(sv); }
  }
}

export function mountSpace(el: HTMLElement): () => void {
  const sv = makeView(el);
  const hadView = !!localStorage.getItem(sv.viewKey);
  const stopPaste = bindFiles(sv);
  bindInk(sv);
  bindStage(sv);
  const stopKeys = bindKeys(sv);
  const ro = new ResizeObserver(() => applyView(sv));
  ro.observe(sv.stage);
  const off = onEvent((e) => onSpaceEvent(sv, e));
  applyView(sv);
  load(sv).then(() => { if (sv.items.length && !hadView) fit(sv); if (state.renderId) focusRender(sv, state.renderId); showPending(sv, true); }).catch((e) => toast(errorMessage(e), "error"));
  return () => {
    sv.disposed = true;
    if (sv.reloadTimer) clearTimeout(sv.reloadTimer);
    if (sv.idleTimer) clearTimeout(sv.idleTimer);
    if (sv.frame !== null) cancelAnimationFrame(sv.frame);
    // Save the view now, because the timer would save it after the space is gone.
    if (sv.saveTimer) { clearTimeout(sv.saveTimer); localStorage.setItem(sv.viewKey, JSON.stringify(sv.view)); }
    ro.disconnect(); sv.focus?.unmount(); off(); stopKeys(); stopPaste();
  };
}
