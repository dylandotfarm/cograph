/**
 * The @ menu of the composer. A person types `@`, and the menu shows the
 * built-in references, the approved renders of the project, the renders of
 * the thread, the assets of the project and the items of extensions. A pick puts the reference into
 * the text. When the message goes, the composer asks for the references
 * that the text uses.
 */
import * as z from "zod/mini";
import { h, clear, toast } from "./dom.js";
import { get, mediaUrl } from "./api.js";
import { state, onEvent } from "./state.js";
import { playerState } from "./playerstate.js";
import { Render, StoreAsset } from "../api/types.js";
import { ExtItem } from "../api/extensions.js";
import { BUILTIN_HELP, BUILTIN_REFS, assetMenuNames, builtinRef, builtinsIn, hasToken, mentionQuery, refToken, renderLabel, renderRefName, uniqueRefNames, matchRank, refsInText, unknownBracketTokens, type Ref } from "../api/refs.js";

interface Candidate {
  /** What the menu shows: `@start (asset)`. */
  shown: string;
  /** What goes into the text: `@[start (asset)]`. */
  token: string;
  detail: string;
  /** The reference of a render or an asset. A built-in reference reads the player when the message goes. */
  ref: Ref | null;
  /** A small picture: an image, a frame of a video or of a render. Null for the other kinds. */
  thumb?: string | null;
  /** A sign for a file with no picture: a font, a sound, another file. */
  glyph?: string;
}

/** The small picture of an asset in the store, for the menu. */
function assetThumb(hash: string): string {
  return mediaUrl(`/api/assets/${encodeURIComponent(hash)}/thumb`);
}

/** The picture or the sign of an asset, by its type. */
function assetLook(a: { hash: string; mime: string | null }): { thumb: string | null; glyph?: string } {
  const mime = a.mime ?? "";
  if (mime.startsWith("image/") || mime.startsWith("video/")) return { thumb: assetThumb(a.hash) };
  if (mime.startsWith("font/") || /\.(ttf|otf|woff2?)$/i.test(mime)) return { thumb: null, glyph: "Aa" };
  if (mime.startsWith("audio/")) return { thumb: null, glyph: "♪" };
  return { thumb: null, glyph: "▤" };
}

/** The middle frame of a render, for the menu. */
function renderThumb(r: Render): string | null {
  if (!r.info) return null;
  return mediaUrl(`/api/renders/${r.id}/file/frames/${String(Math.floor(r.info.frames / 2)).padStart(5, "0")}.jpg`);
}

/** The state of the menu of one composer. Each handler of the menu gets this object. */
interface Menu {
  ta: HTMLTextAreaElement;
  el: HTMLElement;
  threadId: string;
  /** The renders and the assets, and the time they came. */
  loaded: { at: number; list: Candidate[] } | null;
  shown: Candidate[];
  index: number;
  at: number;
  /** The references that a person picked, by token. They stay while the draft stays. */
  picked: Map<string, Ref>;
}

/** The picked references of each thread. A new composer of the thread finds them here, as it finds its draft. */
const pickedByThread = new Map<string, Map<string, Ref>>();

/** The time that the items of extensions last changed. A list loaded before it loads again. */
let itemsChanged = 0;
onEvent((e) => { if (e.type === "ext-items" && e.projectId === state.projectId) itemsChanged = Date.now(); });

const builtins: Candidate[] = BUILTIN_REFS.map((n) => ({ shown: `@${n}`, token: `@${n}`, detail: BUILTIN_HELP[n], ref: null }));

async function loadCandidates(m: Menu): Promise<Candidate[]> {
  if (m.loaded && Date.now() - m.loaded.at < 30_000 && m.loaded.at > itemsChanged) return m.loaded.list;
  const pid = state.projectId;
  const [renders, assets, items] = await Promise.all([
    get(`/api/projects/${pid}/renders?drafts=1`, z.array(Render)).catch(() => []),
    get(`/api/projects/${pid}/assets`, z.array(StoreAsset)).catch(() => []),
    get(`/api/projects/${pid}/ext-items?thread=${m.threadId}`, z.array(ExtItem)).catch(() => []),
  ]);
  const shown = renders.filter((r) => r.status === "done" && (r.review === "approved" || r.thread_id === m.threadId));
  // An asset that only an item of an extension uses (a thumbnail of a board) is in the menu by its item.
  const menuAssets = assets.filter((a) => a.present && !(a.branches.length && a.branches.every((b) => b.branch === "extensions")));
  const assetNames = assetMenuNames(menuAssets);
  const entries = [
    ...menuAssets.map((a, i) => {
      // The name of the file in the project, when it has one: an agent imports a generation as assets/images/mainCharacter.png, and a person writes @mainCharacter.
      const name = assetNames[i];
      const path = a.branches.find((b) => b.branch !== "extensions")?.path;
      return { name, kind: "asset" as const, detail: `asset${path ? ` ${path}` : ""}`, ref: { kind: "asset" as const, hash: a.hash, name }, ...assetLook(a) };
    }),
    ...shown.map((r) => ({ name: renderRefName(r), kind: "render" as const, detail: renderLabel(r), ref: { kind: "render" as const, renderId: r.id }, thumb: renderThumb(r), glyph: undefined })),
    // The items that extensions give: a frame of a board, a document.
    ...items.map((i) => ({ name: i.label, kind: "item" as const, detail: `${i.extName}${i.detail ? `: ${i.detail}` : ""}`, ref: { kind: "ext" as const, ext: i.ext, id: i.id }, thumb: i.image ? assetThumb(i.image) : null, glyph: i.image ? undefined : "◇" })),
  ];
  const names = uniqueRefNames(entries);
  const list = entries.map((e, i): Candidate => {
    const token = refToken(names[i]);
    return { shown: `@${names[i]}`, token, detail: e.detail, ref: { ...e.ref, token }, thumb: e.thumb, glyph: e.glyph };
  });
  m.loaded = { at: Date.now(), list };
  return list;
}

/** Show the menu for the text before the caret, or close it. */
async function update(m: Menu) {
  const q = mentionQuery(m.ta.value.slice(0, m.ta.selectionStart));
  if (!q) { close(m); return; }
  const words = q.query.toLowerCase();
  const all = [...builtins, ...(await loadCandidates(m))];
  // The text can lose the focus while the list loads. Then the menu stays closed.
  if (document.activeElement !== m.ta) { close(m); return; }
  m.at = q.at;
  m.shown = all.map((c) => ({ c, rank: matchRank(c.shown.slice(1), words) })).filter((x) => x.rank < 2)
    // For a tie, the shorter name first: a name that a person gave goes before a frame in a folder.
    .sort((x, y) => x.rank - y.rank || x.c.shown.length - y.c.shown.length).map((x) => x.c).slice(0, 10);
  m.index = Math.min(m.index, Math.max(0, m.shown.length - 1));
  paint(m);
}

function paint(m: Menu) {
  m.el.hidden = m.shown.length === 0;
  clear(m.el, m.shown.map((c, i) => h(`div.mention${i === m.index ? ".on" : ""}`, {
    // A press on the menu must not take the focus from the text.
    onmousedown: (e: Event) => { e.preventDefault(); pick(m, c); },
  },
  c.thumb ? h("img.mention-thumb", { src: c.thumb, loading: "lazy", alt: "" }) : c.glyph ? h("span.mention-thumb.glyph", null, c.glyph) : null,
  h("b", null, c.shown), h("span.dim", null, ` ${c.detail}`))));
}

function close(m: Menu) {
  m.shown = [];
  m.index = 0;
  paint(m);
}

/** Put the token of the candidate in place of the words after the `@`. */
function pick(m: Menu, c: Candidate) {
  const { ta } = m;
  const end = ta.selectionStart;
  ta.value = `${ta.value.slice(0, m.at)}${c.token} ${ta.value.slice(end)}`;
  const caret = m.at + c.token.length + 1;
  ta.setSelectionRange(caret, caret);
  if (c.ref) m.picked.set(c.token, c.ref);
  close(m);
  ta.dispatchEvent(new Event("input"));
}

/** The keys of the open menu. They go before the keys of the composer, so Enter picks and does not send. */
function onKey(m: Menu, e: KeyboardEvent) {
  if (!m.shown.length) return;
  const k = e.key;
  if (k === "ArrowDown" || k === "ArrowUp") m.index = (m.index + (k === "ArrowDown" ? 1 : m.shown.length - 1)) % m.shown.length;
  else if (k === "Enter" || k === "Tab") pick(m, m.shown[m.index]);
  else if (k === "Escape") close(m);
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
  paint(m);
}

/**
 * The references that the text uses: the picks, then each token of the list
 * of the menu, so a token that a person typed or pasted also counts. A
 * toast names a built-in reference with no render open, and a bracket token
 * that names nothing.
 */
async function refsOf(m: Menu, text: string): Promise<Ref[]> {
  const listed = text.includes("@") ? await loadCandidates(m).catch((): Candidate[] => []) : [];
  const refs = refsInText(text, [...m.picked.values(), ...listed.flatMap((c) => (c.ref ? [c.ref] : []))]);
  const unknown = unknownBracketTokens(text, refs);
  if (unknown.length) toast(`${unknown.join(", ")}: no render or asset has this name`, "error");
  const used = builtinsIn(text);
  if (!used.length) return refs;
  const p = playerState();
  if (!p) { toast(`${used.map((n) => `@${n}`).join(", ")}: open a render in the review tab to send the frames`, "error"); return refs; }
  return [...refs, ...used.map((n) => builtinRef(n, p))];
}

/**
 * Give the textarea an @ menu. Call this before the composer adds its own
 * key handler. The element goes into the composer; `refs` gives the
 * references of the text when the message goes, and `sent` forgets the picks.
 */
export function attachMentions(ta: HTMLTextAreaElement, threadId: string): { el: HTMLElement; refs: (text: string) => Promise<Ref[]>; sent: () => void } {
  const picked = pickedByThread.get(threadId) ?? new Map<string, Ref>();
  pickedByThread.set(threadId, picked);
  const m: Menu = { ta, el: h("div.mention-menu"), threadId, loaded: null, shown: [], index: 0, at: 0, picked };
  m.el.hidden = true;
  ta.addEventListener("keydown", (e) => onKey(m, e));
  ta.addEventListener("input", () => { update(m).catch(() => close(m)); });
  ta.addEventListener("blur", () => close(m));
  return { el: m.el, refs: (text) => refsOf(m, text), sent: () => { picked.clear(); } };
}
