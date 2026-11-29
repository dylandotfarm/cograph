/**
 * The poster of a card: what the card shows under its head, for each kind.
 */
import type { Render, SpaceCard } from "../../api/types.js";
import { drawShapes } from "../../format/annotate.js";
import { renderShotFrame, sceneShot } from "../../format/render.js";
import { errorMessage } from "../../node/errors.js";
import { mediaUrl } from "../api.js";
import { h } from "../dom.js";
import type { SpaceView } from "./view.js";
import { tok } from "../theme.js";

export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function kindLabel(it: SpaceCard): string {
  if (it.kind === "media") return it.meta.class ?? "";
  return it.kind;
}

/** A card from before: the browser drew a live preview. The server renders a draft now, so each machine shows the same pixels. */
export const OLD_PREVIEW = "A live preview from an older version of cograph. Ask the agent for `cograph show preview:<target>`: the server makes a draft render.";

const canvasEnv = (images: Map<string, HTMLImageElement>) => ({
  createCanvas: (w: number, hh: number) => Object.assign(document.createElement("canvas"), { width: w, height: hh }),
  image: (p: string) => { const i = images.get(p); return i?.complete && i.naturalWidth ? i : null; },
});

/** True for a card that plays: a render, a video or a sound. */
function plays(it: SpaceCard): boolean {
  return it.kind === "render" || (it.kind === "media" && (it.meta.class === "video" || it.meta.class === "audio"));
}

export function poster(sv: SpaceView, it: SpaceCard): HTMLElement {
  if (it.kind === "text") return h("div.card-text", { style: { background: it.meta.color ?? tok("--warning-dim") } }, it.meta.text);
  if (plays(it)) return renderPoster(it, it.render);
  if (it.kind === "media" && it.meta.class === "image") return imagePoster(sv, it);
  if (it.kind === "media") return h("div.card-file", null, h("div.big", null, "▤"), h("div", null, it.meta.name), h("div.dim", null, size(it.meta.size ?? 0)),
    h("a.small", { href: mediaUrl(`/api/space/${it.id}/file?download=1`), onclick: (e: Event) => e.stopPropagation() }, "⇩ download"));
  if (it.kind === "board") {
    const c = h("canvas.card-canvas") as HTMLCanvasElement;
    requestAnimationFrame(() => drawThumb(sv, it, c));
    return h("div.card-media", null, c);
  }
  if (it.kind === "preview") return h("div.card-empty", null, OLD_PREVIEW);
  return h("div.card-empty", null, it.kind);
}

/** The middle frame of a render, with its badges. */
function renderPoster(it: SpaceCard, r: Render | null | undefined): HTMLElement {
  if (!r) return h("div.card-empty", null, "the render is gone");
  if (r.status !== "done") {
    const pct = Math.round((r.progress ?? 0) * 100);
    return h("div.card-empty", null, r.status === "failed" ? h("span.err", null, `failed: ${r.error ?? ""}`) : `${r.status}… ${pct}%`);
  }
  const mid = Math.floor((r.info?.frames ?? 1) / 2);
  const media = h("div.card-media", null,
    h("img", { src: mediaUrl(`/api/renders/${r.id}/file/frames/${String(mid).padStart(5, "0")}.jpg`), loading: "lazy", decoding: "async", draggable: "false" }),
    h("span.badge", null, `▶ ${r.info?.frames ?? "?"} frames${r.info?.hasAudio ? " ♪" : ""}`),
    r.checks && it.kind === "render" ? h(`span.badge.right.${r.checks.status}`, null, `checks ${r.checks.status}`) : null,
    r.review && r.review !== "none" ? h(`span.badge.bottom.review-state.${r.review}`, null, r.review) : null);
  // Zoomed in far enough, a card plays where it is, with no need to open it.
  if (r.info?.width) addPlayButton(media, r, isSound(it));
  return media;
}

/** True for the card of a sound file. Its package has a frame for each frame of time and audio.wav, but no video.mp4. */
function isSound(it: SpaceCard): boolean {
  return it.kind === "media" && it.meta.class === "audio";
}

/** A button that plays the render where the card is: the video in place of its frame, or the sound under its waveform. */
function addPlayButton(media: HTMLElement, r: Render, sound: boolean) {
  const fps = r.info?.rate ? r.info.rate[0] / r.info.rate[1] : 30;
  const playBtn = h("button.card-play", { title: "play here" }, "▶") as HTMLButtonElement;
  playBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  playBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const player = sound ? soundPlayer(media, r, fps) : h("video", { src: mediaUrl(`/api/renders/${r.id}/file/video.mp4`), controls: true, autoplay: true, playsinline: true, preload: "auto" }) as HTMLVideoElement;
    player.dataset.fps = String(fps);
    player.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    player.addEventListener("dblclick", (ev) => ev.stopPropagation());
    if (sound) media.append(player);
    else media.querySelector("img")?.replaceWith(player);
    playBtn.remove();
  });
  media.append(playBtn);
}

/** An audio player for a sound card. The waveform frame above it follows the time, so the line moves with the sound. */
function soundPlayer(media: HTMLElement, r: Render, fps: number): HTMLAudioElement {
  const a = h("audio.card-audio", { src: mediaUrl(`/api/renders/${r.id}/file/audio.wav`), controls: true, autoplay: true, preload: "auto" }) as HTMLAudioElement;
  const img = media.querySelector("img");
  const last = Math.max(0, (r.info?.frames ?? 1) - 1);
  let shown = -1;
  a.addEventListener("timeupdate", () => {
    const f = Math.min(last, Math.floor(a.currentTime * fps));
    if (!img || f === shown) return;
    shown = f;
    img.src = mediaUrl(`/api/renders/${r.id}/file/frames/${String(f).padStart(5, "0")}.jpg`);
  });
  return a;
}

function imagePoster(sv: SpaceView, it: SpaceCard): HTMLElement {
  const shapes = sv.notes.filter((n) => n.item_id === it.id && !n.parent_id && n.status !== "resolved").flatMap((n) => n.shapes);
  // The card shows a small copy. The focus view shows the image itself.
  const img = h("img", { src: mediaUrl(`/api/space/${it.id}/thumb`), loading: "lazy", decoding: "async", draggable: "false" }) as HTMLImageElement;
  const wrap = h("div.card-media", null, img);
  if (shapes.length) {
    // The drawings of the open notes, over the image.
    const c = h("canvas.card-overlay") as HTMLCanvasElement;
    img.addEventListener("load", () => {
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext("2d");
      // With no 2D context, the card shows the image with no drawings.
      if (x) drawShapes(x, shapes, c.width, c.height);
    });
    wrap.append(c);
  }
  return wrap;
}

/** Draw up to six frames of a board on the canvas of its card. */
export function drawThumb(sv: SpaceView, it: SpaceCard, c: HTMLCanvasElement) {
  const { source } = sv;
  if (!source) return;
  const pf = source.project;
  const W = 480, H = Math.round((pf.height * W) / pf.width);
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  // With no 2D context, the card shows an empty canvas.
  if (!x) return;
  x.fillStyle = tok("--canvas"); x.fillRect(0, 0, W, H);
  try {
    const board = it.ref === null ? undefined : source.boards[it.ref];
    if (!board) { x.fillStyle = tok("--muted"); x.font = "16px monospace"; x.fillText(`no board "${it.ref}"`, 12, 30); return; }
    const frames = board.frames.map((f) => board.frameMap[f]).filter(Boolean).slice(0, 6);
    const cols = Math.min(3, frames.length), rows = Math.ceil(frames.length / cols);
    const cw = W / cols, chh = H / rows;
    frames.forEach((fr, i) => {
      const cx = (i % cols) * cw, cy = Math.floor(i / cols) * chh;
      const off = document.createElement("canvas");
      off.width = Math.round(cw - 6); off.height = Math.round((off.width * pf.height) / pf.width);
      if (fr.scene) {
        const ox = off.getContext("2d");
        // The catch below writes this error on the card.
        if (!ox) throw new Error("the browser gave no 2D context for a board frame");
        renderShotFrame(ox, { project: pf, shot: sceneShot(fr), frame: fr.scene.frame ?? 0, env: canvasEnv(sv.images), scale: off.width / pf.width });
      }
      x.drawImage(off, cx + 3, cy + (chh - off.height) / 2);
    });
  } catch (e) {
    x.fillStyle = tok("--danger-text"); x.font = "14px monospace"; x.fillText(errorMessage(e).slice(0, 60), 10, 24);
  }
}
