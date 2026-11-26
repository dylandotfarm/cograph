/**
 * The data of a space: load its cards, notes and source, and add cards from
 * text and files. A card that a person adds goes to the chat composer.
 */
import * as z from "zod/mini";
import { Note, ProjectSource, Render, SpaceCard, SpaceItem } from "../../api/types.js";
import { get, mediaUrl, post, upload } from "../api.js";
import { act, namePasted } from "../dom.js";
import { loadProjectFonts } from "../fonts.js";
import { currentThread, state } from "../state.js";
import { addToChat } from "../thread.js";
import { paintCards } from "./cards.js";
import { closeFocus, openFocus, paintBar } from "./focus.js";
import { cardOfRender } from "./match.js";
import { drawThumb } from "./posters.js";
import { center, type SpaceView } from "./view.js";

export async function load(sv: SpaceView) {
  const th = currentThread();
  if (!th) return;
  const [its, ns, src] = await Promise.all([
    get(`/api/threads/${th.id}/space`, z.array(SpaceCard)),
    get(`/api/projects/${state.projectId}/notes?thread=${th.id}`, z.array(Note)),
    get(`/api/projects/${state.projectId}/source?thread=${th.id}`, ProjectSource).catch(() => null),
  ]);
  if (sv.disposed) return;
  sv.items = its;
  sv.notes = ns;
  sv.source = src?.project ?? null;
  // Board cards draw text: load the fonts of the project first, then draw them again.
  loadProjectFonts(sv.source, state.projectId!, th.id).then(() => {
    if (sv.disposed) return;
    for (const it of sv.items) if (it.kind === "board") {
      const c = sv.cardEls.get(it.id)?.querySelector("canvas.card-canvas") as HTMLCanvasElement | null;
      if (c) drawThumb(sv, it, c);
    }
  });
  for (const path of Object.keys(sv.source?.assets.assets ?? {})) {
    if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(path) || sv.images.has(path)) continue;
    const img = new Image();
    img.src = mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(path)}&thread=${th.id}`);
    sv.images.set(path, img);
  }
  paintBar(sv);
  paintCards(sv);
  if (sv.focus) {
    const id = sv.focus.item.id;
    const fresh = sv.items.find((x) => x.id === id);
    if (!fresh) closeFocus(sv);
  }
}

/** Load the space again soon. Many events in a short time make one load. */
export function reload(sv: SpaceView) {
  if (sv.reloadTimer) return;
  sv.reloadTimer = window.setTimeout(() => { sv.reloadTimer = null; if (!sv.disposed) load(sv); }, 150);
}

/** Open the card of a render, on that render: an older version or a draft opens in the card of its target. */
export async function focusRender(sv: SpaceView, renderId: string) {
  const known = sv.items.find((x) => x.render?.id === renderId);
  const render = known?.render ?? await get(`/api/renders/${renderId}`, Render).catch(() => null);
  const it = render ? cardOfRender(sv.items, render) : null;
  if (!it || sv.disposed) return;
  state.renderId = null;
  openFocus(sv, it, renderId);
}

/** Put a card into the chat composer, to go with the next message. */
export function toChat(it: SpaceCard) {
  const th = currentThread();
  if (!th) return;
  const render = it.render;
  const thumb = it.kind === "media" && it.meta?.class === "image" ? mediaUrl(`/api/space/${it.id}/thumb`)
    : render?.status === "done" ? mediaUrl(`/api/renders/${render.id}/file/frames/00000.jpg`) : undefined;
  addToChat(th.id, { kind: "item", id: it.id, label: it.title, thumb });
}

export async function addText(sv: SpaceView) {
  const th = currentThread();
  if (!th) return;
  const text = prompt("Text for the card:");
  if (!text?.trim()) return;
  const c = center(sv);
  const it = await act(() => post(`/api/threads/${th.id}/space`, SpaceItem, { kind: "text", title: text.slice(0, 40), meta: { text }, x: c[0], y: c[1], w: 320 }));
  if (it) toChat(it);
}

export async function uploadFiles(sv: SpaceView, files: File[], at?: [number, number]) {
  const th = currentThread();
  if (!th) return;
  let i = 0;
  for (const f of files) {
    const p = at ?? center(sv);
    const q = new URLSearchParams({ name: f.name, x: String(Math.round(p[0] + i * 30)), y: String(Math.round(p[1] + i * 30)) });
    i++;
    const it = await act(() => upload(`/api/threads/${th.id}/space/file?${q}`, f, SpaceItem));
    // What a person adds goes to the agent with the next message.
    if (it) toChat(it);
  }
}

/** Add the files of the file input, and the files that a person pastes. Returns the function that stops the paste listener. */
export function bindFiles(sv: SpaceView): () => void {
  const { fileInput } = sv;
  fileInput.addEventListener("change", () => { uploadFiles(sv, Array.from(fileInput.files ?? [])); fileInput.value = ""; });
  // Paste a screenshot (or any file) from the clipboard into the space.
  const onPaste = (e: ClipboardEvent) => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (sv.focus || tag === "INPUT" || tag === "TEXTAREA") return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    uploadFiles(sv, namePasted(files));
  };
  document.addEventListener("paste", onPaste);
  return () => document.removeEventListener("paste", onPaste);
}
