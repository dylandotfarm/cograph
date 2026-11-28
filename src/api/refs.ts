/**
 * The @ references of a message. A person writes `@playhead`, `@workarea` or
 * `@[v3 shot:intro]` in the composer, and the agent reads a line for each one
 * that says which render, which frames, and whether the loop is on.
 *
 * The client resolves each reference when it sends the message, because only
 * the client knows the playhead and the work area. The server checks the ids
 * and writes the lines.
 */
import * as z from "zod/mini";
import { timecode } from "../format/animate.js";
import type { Render } from "./types.js";

/** The references that each message can use. Each one reads the player of the review tab. */
export const BUILTIN_REFS = ["playhead", "workarea", "workstart", "workend", "start", "end"] as const;
export type BuiltinRef = (typeof BUILTIN_REFS)[number];

export const BUILTIN_HELP: Record<BuiltinRef, string> = {
  playhead: "the frame on screen",
  workarea: "the frames from the in handle to the out handle, and the loop",
  workstart: "the frame of the in handle",
  workend: "the frame of the out handle",
  start: "the first frame",
  end: "the last frame",
};

const frameRef = z.object({ token: z.string(), kind: z.literal("frame"), renderId: z.string(), frame: z.number() });
const rangeRef = z.object({ token: z.string(), kind: z.literal("range"), renderId: z.string(), frameIn: z.number(), frameOut: z.number(), loop: z.boolean() });
const renderRef = z.object({ token: z.string(), kind: z.literal("render"), renderId: z.string() });
const assetRef = z.object({ token: z.string(), kind: z.literal("asset"), hash: z.string(), name: z.string() });
/** An item that an extension gives to the menu: a frame of a board, a document. */
const extRef = z.object({ token: z.string(), kind: z.literal("ext"), ext: z.string(), id: z.string() });

export const Ref = z.discriminatedUnion("kind", [frameRef, rangeRef, renderRef, assetRef, extRef]);
export type Ref = z.infer<typeof Ref>;

/** The state of the player that the built-in references read. */
export interface PlayerState {
  renderId: string;
  frame: number;
  workIn: number;
  workOut: number;
  /** The count of frames of the render. */
  frames: number;
  loop: boolean;
}

/** The text of a reference: `@name`, or `@[name]` when the name has a space or a bracket. */
export function refToken(name: string): string {
  return /^[\w.:/-]+$/.test(name) ? `@${name}` : `@[${name.replace(/]/g, "")}]`;
}

/**
 * True when the text holds the token as a full word. `@start` is not in
 * `@startle`, `@start.png` or `me@start`, but it is in `@start.` at the end
 * of a sentence.
 */
export function hasToken(text: string, token: string): boolean {
  let i = text.indexOf(token);
  while (i >= 0) {
    const rest = text.slice(i + token.length);
    const start = i === 0 || /\s/.test(text[i - 1]);
    if (start && (token.endsWith("]") || !/^([\w-]|[.:/][\w-])/.test(rest))) return true;
    i = text.indexOf(token, i + 1);
  }
  return false;
}

/** The reference of one built-in name, from the state of the player. */
export function builtinRef(name: BuiltinRef, p: PlayerState): Ref {
  const token = `@${name}`;
  const frame = (f: number): Ref => ({ token, kind: "frame", renderId: p.renderId, frame: f });
  switch (name) {
    case "playhead": return frame(p.frame);
    case "workstart": return frame(p.workIn);
    case "workend": return frame(p.workOut);
    case "start": return frame(0);
    case "end": return frame(Math.max(0, p.frames - 1));
    case "workarea": return { token, kind: "range", renderId: p.renderId, frameIn: p.workIn, frameOut: p.workOut, loop: p.loop };
  }
}

/** The built-in references that the text uses. */
export function builtinsIn(text: string): BuiltinRef[] {
  return BUILTIN_REFS.filter((n) => hasToken(text, `@${n}`));
}

type RenderFacts = Pick<Render, "id" | "target" | "version" | "draft" | "review" | "info">;

/** The name of a render for the agent: `v3 shot:intro (render 1a2b3c4d, approved)`. */
export function renderLabel(r: RenderFacts): string {
  const name = r.target.startsWith("file:") ? `the file ${r.target.slice(5)}` : `${r.draft ? "draft" : `v${r.version}`} ${r.target}`;
  return `${name} (render ${r.id.slice(0, 8)}${r.review === "approved" ? ", approved" : ""})`;
}

function at(r: RenderFacts, f: number): string {
  return r.info ? `frame ${f} (${timecode(f, r.info.rate)})` : `frame ${f}`;
}

/** The line that the agent reads for a reference to a render. */
export function renderRefLine(ref: Exclude<Ref, { kind: "asset" | "ext" }>, r: RenderFacts): string {
  const of = renderLabel(r);
  if (ref.kind === "render") return `${ref.token}: ${of}, ${r.info?.frames ?? "?"} frames.`;
  if (ref.kind === "frame") return `${ref.token}: ${at(r, ref.frame)} of ${of}. \`cograph frame ${r.id.slice(0, 8)} ${ref.frame}\` writes the image.`;
  const n = ref.frameOut - ref.frameIn + 1;
  return `${ref.token}: frames ${ref.frameIn} to ${ref.frameOut} of ${of}, ${n} frame${n === 1 ? "" : "s"} from ${at(r, ref.frameIn)} to ${at(r, ref.frameOut)}. The loop is ${ref.loop ? "on: the player plays these frames again and again" : "off: the player plays these frames once"}.`;
}

/** The name of a render in the @ menu. A draft has no version, so a part of its id names it. */
export function renderRefName(r: Pick<Render, "id" | "target" | "version" | "draft">): string {
  if (r.target.startsWith("file:")) return r.target.slice(5);
  return `${r.draft ? `draft-${r.id.slice(0, 4)}` : `v${r.version}`} ${r.target}`;
}

/**
 * The @ reference that the caret is in, from the text before the caret: the
 * index of its `@` and the words after it. Null when the caret is not in one.
 */
export function mentionQuery(before: string): { at: number; query: string } | null {
  const m = /(?:^|\s)@(\[[^\]\n]*|[\w.:/-]*)$/.exec(before);
  if (!m) return null;
  const at = before.length - m[1].length - 1;
  return { at, query: m[1].replace(/^\[/, "") };
}

export type RefKind = "render" | "asset" | "item";

/**
 * The names of the renders and the assets in the @ menu, with no two the
 * same. A name that a built-in reference or another entry also has gets its
 * kind after it: `start (asset)`, `logo (render)`. When two entries of one
 * kind have the same name, a number follows: `logo.png (asset 2)`.
 */
export function uniqueRefNames(entries: { name: string; kind: RefKind }[]): string[] {
  const builtin = new Set<string>(BUILTIN_REFS);
  const count = (f: (e: { name: string; kind: RefKind }) => boolean) => entries.filter(f).length;
  const seen = new Map<string, number>();
  return entries.map(({ name, kind }) => {
    if (!builtin.has(name) && count((e) => e.name === name) === 1) return name;
    if (count((e) => e.name === name && e.kind === kind) === 1) return `${name} (${kind})`;
    const key = `${kind}\n${name}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return `${name} (${kind} ${n})`;
  });
}

/**
 * How well the words match the name: 0 when the name starts with them, 1
 * when a word of the name starts with them, 2 for no match. The list gets
 * shorter with each letter.
 */
export function matchRank(name: string, words: string): number {
  const n = name.toLowerCase();
  if (n.startsWith(words)) return 0;
  // A word starts after each character that is not a letter or a digit, and the words can go past the next one: `shot:lo`.
  return [...n].some((ch, i) => i > 0 && !/[a-z0-9]/.test(n[i - 1]) && n.startsWith(words, i)) ? 1 : 2;
}

/**
 * The references of `known` that the text uses, one for each token. The
 * first reference with a token wins, so a person's pick goes before the list
 * of the menu.
 */
export function refsInText(text: string, known: Ref[]): Ref[] {
  const out = new Map<string, Ref>();
  for (const r of known) if (!out.has(r.token) && hasToken(text, r.token)) out.set(r.token, r);
  return [...out.values()];
}

/** The bracket tokens of the text, `@[v1 shot:logo]`, that no reference of `refs` has. */
export function unknownBracketTokens(text: string, refs: Ref[]): string[] {
  const tokens = new Set(refs.map((r) => r.token));
  return [...new Set(text.match(/@\[[^\]\n]+\]/g) ?? [])].filter((t) => !tokens.has(t));
}

/**
 * The name of an asset in the @ menu: the file name of its path in a branch
 * (the name that a person or an agent gave it, for example mainCharacter.png
 * for assets/images/mainCharacter.png), or else its name in the store.
 */
export function assetMenuName(a: { name: string; branches: { branch: string; path: string }[] }, parts = 1): string {
  // An extension keeps an image for an item; that path is not a name that a person gave.
  const path = a.branches.find((b) => b.path && b.branch !== "extensions")?.path;
  return path ? path.split("/").slice(-parts).join("/") || a.name : a.name;
}

/**
 * The menu names of the assets: the file name, or the folder and the file
 * name when two assets have the same file name (walkClip/072.jpg and
 * walkClipFirst/072.jpg).
 */
export function assetMenuNames(list: { name: string; branches: { branch: string; path: string }[] }[]): string[] {
  const short = list.map((a) => assetMenuName(a));
  return list.map((a, i) => (short.filter((n) => n === short[i]).length > 1 ? assetMenuName(a, 2) : short[i]));
}
