/** The data of the review screen: the renders, the notes, the sound, and the events that change them. */
import * as z from "zod/mini";
import { h, clear } from "../dom.js";
import { get, mediaUrl } from "../api.js";
import { state, currentThread, type ClientEvent } from "../state.js";
import { Note, Render } from "../../api/types.js";
import { Frames } from "./frames.js";
import { stop } from "./player.js";
import { paintAll, paintHead, paintActions, paintAlerts, paintNotes } from "./panels.js";
import { paintBottom } from "./details.js";
import { total, type ReviewView } from "./view.js";

export async function loadList(v: ReviewView) {
  const t = currentThread();
  const q = t ? `?thread=${t.id}&drafts=1` : "?drafts=1";
  v.renders = await get(`/api/projects/${state.projectId}/renders${q}`, z.array(Render));
  if (v.disposed) return;
  let id = v.opts.renderId ?? state.renderId;
  if (!id || !v.renders.some((r) => r.id === id)) {
    if (id) {
      const r = await get(`/api/renders/${id}`, Render).catch(() => null);
      if (r) v.renders.unshift(r);
      else id = null;
    }
    if (!id) id = (v.renders.find((r) => r.status === "done" && !r.draft) ?? v.renders.find((r) => r.status === "done") ?? v.renders[0])?.id ?? null;
  }
  if (id) await open(v, id);
  else showEmpty(v);
}

function showEmpty(v: ReviewView) {
  clear(v.head, h("div.dim", null, currentThread() ? "This thread has no renders yet. The agent renders with `cograph render`." : "No renders in this project yet."));
  clear(v.transport); clear(v.tools); clear(v.noteForm); clear(v.notesEl); clear(v.actions); clear(v.bottom);
  v.dirty = true;
}

export async function open(v: ReviewView, id: string) {
  stop(v);
  const render = v.renders.find((r) => r.id === id) ?? (await get(`/api/renders/${id}`, Render));
  v.render = render;
  state.renderId = id;
  v.frame = 0;
  v.workIn = 0;
  v.workOut = Math.max(0, total(v) - 1);
  v.ink.clear();
  v.changesData = null;
  if (render.status === "done") {
    v.frames = new Frames(render, total(v), () => { v.dirty = true; });
    v.frames.prefetch(0, 60);
    v.peaks = await get(`/api/renders/${id}/file/peaks.json`, z.array(z.tuple([z.number(), z.number()]))).catch(() => []);
    loadAudio(v);
  } else {
    v.frames = null;
    v.peaks = [];
  }
  await loadNotes(v);
  if (!v.cmpRender || v.cmpRender.target !== v.render.target) setCompare(v, null);
  paintAll(v);
}

export async function loadNotes(v: ReviewView) {
  if (!v.render) return;
  v.notes = await get(`/api/projects/${state.projectId}/notes?render=${v.render.id}`, z.array(Note));
  paintNotes(v);
  paintActions(v);
  v.dirty = true;
}

function loadAudio(v: ReviewView) {
  v.audio?.ctx.close();
  v.audio = null;
  if (!v.render?.info?.hasAudio) return;
  const ac = new AudioContext();
  const gain = ac.createGain();
  gain.connect(ac.destination);
  gain.gain.value = v.muted ? 0 : 1;
  v.audio = { ctx: ac, buf: null, src: null, gain };
  fetch(mediaUrl(`/api/renders/${v.render.id}/file/audio.wav`)).then((r) => r.arrayBuffer()).then((b) => ac.decodeAudioData(b)).then((buf) => {
    if (v.audio?.ctx === ac) v.audio.buf = buf;
  }).catch(() => {});
}

export async function setCompare(v: ReviewView, id: string | null) {
  if (!id) { v.cmpRender = null; v.cmpFrames = null; v.compare = "off"; v.dirty = true; return; }
  const cmp = await get(`/api/renders/${id}`, Render);
  v.cmpRender = cmp;
  v.cmpFrames = new Frames(cmp, cmp.info?.frames ?? 0, () => { v.dirty = true; });
  v.cmpFrames.prefetch(v.frame, 60);
  if (v.compare === "off") v.compare = "wipe";
  v.dirty = true;
  paintHead(v);
}

/** Keep the list and the open render up to date with the events of the server. */
export async function onReviewEvent(v: ReviewView, e: ClientEvent) {
  if (e.type === "render" && e.projectId === state.projectId) {
    const r = e.render;
    const i = v.renders.findIndex((x) => x.id === r.id);
    if (i >= 0) v.renders[i] = r;
    else if (!state.threadId || r.thread_id === state.threadId) v.renders.unshift(r);
    if (v.render && r.id === v.render.id) {
      const wasDone = v.render.status === "done";
      v.render = r;
      if (!wasDone && r.status === "done") await open(v, r.id);
      else { paintHead(v); paintActions(v); paintBottom(v); paintAlerts(v); v.dirty = true; }
    } else if (!v.render) await open(v, r.id);
    else paintHead(v);
  }
  if (e.type === "note" && v.render && (e.note?.render_id === v.render.id || !e.note)) loadNotes(v);
}
