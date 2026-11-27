/**
 * The state of one review screen, and its elements. Each function of the
 * review modules takes this object.
 */
import { h, clear } from "../dom.js";
import { Drawing } from "../draw.js";
import type { Note, Render, RenderChanges } from "../../api/types.js";
import type { Frames } from "./frames.js";

export type Compare = "off" | "side" | "wipe" | "diff";
export type BottomTab = "checks" | "changes" | "history";

export interface ReviewOptions {
  /** The render to open. */
  renderId?: string;
  /** The space item that holds it; notes go on the item. */
  itemId?: string;
  /** A video or sound file that a person or an agent put in the space, not a render. */
  fileItem?: boolean;
  /** True when the screen has no head: no version menu and no compare. The main tab uses it. */
  noHead?: boolean;
}

export interface Audio {
  ctx: AudioContext;
  buf: AudioBuffer | null;
  src: AudioBufferSourceNode | null;
  gain: GainNode;
}

export interface ReviewView {
  el: HTMLElement;
  opts: ReviewOptions;
  disposed: boolean;
  renders: Render[];
  render: Render | null;
  frames: Frames | null;
  cmpRender: Render | null;
  cmpFrames: Frames | null;
  compare: Compare;
  wipe: number;
  notes: Note[];
  peaks: [number, number][];
  frame: number;
  playing: boolean;
  /** The work area: the frames from the in handle to the out handle. Play plays these frames. */
  workIn: number;
  workOut: number;
  /** True when play starts the work area again at its end. */
  loop: boolean;
  selectedNote: string | null;
  /** True when the frame and the timeline need a new paint. */
  dirty: boolean;
  audio: Audio | null;
  muted: boolean;
  /** The frame f0 plays at the time t0, on the sound clock or the page clock. */
  clock: { t0: number; f0: number; audio: boolean };
  bottomTab: BottomTab;
  // The checks and the history are for the agent; a person opens them only when they want them.
  showDetails: boolean;
  changesData: RenderChanges | null;
  /** The view of the contact sheet, when it is open. */
  sheet: { unmount: () => void; host: HTMLElement } | null;
  alertsOpen: boolean;
  raf: number;
  lastFrame: number;
  wiping: boolean;
  pressed: boolean;
  scrubbing: boolean;
  /** The handle of the work area that the pointer moves, if any. */
  dragging: "in" | "out" | null;
  frameLabel: HTMLElement | null;

  ink: Drawing;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  timeline: HTMLCanvasElement;
  tctx: CanvasRenderingContext2D;
  head: HTMLElement;
  transport: HTMLElement;
  tools: HTMLElement;
  noteForm: HTMLElement;
  notesEl: HTMLElement;
  bottom: HTMLElement;
  actions: HTMLElement;
  // The checks of the render that did not pass: a warning button in the player, and a list that it opens.
  alerts: HTMLElement;
  stage: HTMLElement;
}

/** Make the elements of the screen, put them in el, and give the state at its start. */
export function createView(el: HTMLElement, opts: ReviewOptions): ReviewView {
  const canvas = h("canvas.player") as HTMLCanvasElement;
  const timeline = h("canvas.timeline") as HTMLCanvasElement;
  const ink = new Drawing(() => { v.dirty = true; }, "none", (t) => { canvas.style.cursor = t === "none" ? "default" : "crosshair"; });
  const alerts = h("div.preview-alerts");
  const els = {
    canvas, ctx: canvas.getContext("2d")!, timeline, tctx: timeline.getContext("2d")!, ink, alerts,
    head: h("div.review-head"), transport: h("div.transport"), tools: h("div.tools"), noteForm: h("div.note-form"),
    notesEl: h("div.notes"), bottom: h("div.review-bottom"), actions: h("span.review-actions"),
    stage: h("div.stage", null, canvas, alerts),
  };
  const root = h("div.review", null,
    els.head,
    h("div.review-main.single", null,
      h("div.review-left", null, els.tools, els.stage, els.transport, timeline, els.noteForm)),
    els.bottom);
  clear(el, root);
  const v: ReviewView = {
    ...els, el, opts, root,
    disposed: false, renders: [], render: null, frames: null, cmpRender: null, cmpFrames: null,
    compare: "off", wipe: 0.5, notes: [], peaks: [], frame: 0, playing: false,
    workIn: 0, workOut: 0, loop: localStorage.getItem("cograph-review-loop") === "1",
    selectedNote: null, dirty: true, audio: null, muted: false, clock: { t0: 0, f0: 0, audio: false },
    bottomTab: "checks", showDetails: localStorage.getItem("cograph-review-details") === "1", changesData: null,
    sheet: null, alertsOpen: false, raf: 0, lastFrame: -1, wiping: false, pressed: false, scrubbing: false, dragging: null, frameLabel: null,
  };
  return v;
}

export const fps = (v: ReviewView) => (v.render?.info?.rate ? v.render.info.rate[0] / v.render.info.rate[1] : 30);
export const total = (v: ReviewView) => v.render?.info?.frames ?? 0;

/** True when the work area is all the frames of the render. */
export const workIsAll = (v: ReviewView) => v.workIn <= 0 && v.workOut >= total(v) - 1;

/** True when the render has frames to show. */
export function isDone(v: ReviewView): v is ReviewView & { render: Render } {
  return !!v.render && v.render.status === "done";
}

/** The name of a render for a label: the file name, or the version and the target. */
export function renderName(r: Render): string {
  return String(r.target).startsWith("file:") ? r.target.slice(5) : `${r.draft ? "draft" : `v${r.version}`} ${r.target}`;
}

/** The drawovers go on the space item when the screen shows the render of that item. */
export function onItem(v: ReviewView, r: Render): { itemId: string } | null {
  return v.opts.itemId && r.id === v.opts.renderId ? { itemId: v.opts.itemId } : null;
}
