/**
 * Small copies of the images in the store, and a frame of each video. A
 * card on the canvas of a space shows the small copy, because the browser
 * draws a large image slowly when it is far out; the @ menu of the chat shows
 * a small copy of each image and video.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { AssetStore } from "./store.js";
import { FFMPEG, run } from "../node/media.js";

/** The width of a small copy, in pixels. A card is seldom wider than this on the screen. */
export const THUMB_WIDTH = 800;

/** The types of image that the server can make smaller. A GIF can move, and an SVG has no size. */
const SCALABLE = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * The path of a small copy of the image, made on the first request and kept
 * in dir. Returns null when the image is already small, or when the server
 * cannot make it smaller: then use the image itself.
 */
export async function thumbnail(store: AssetStore, hash: string, mime: string | undefined, dir: string, width = THUMB_WIDTH): Promise<string | null> {
  if (!mime || !SCALABLE.has(mime)) return null;
  const file = join(dir, `${basename(store.pathOf(hash))}-${width}.webp`);
  if (existsSync(file)) return file;
  let bytes: Buffer;
  try {
    const img = await loadImage(readFileSync(store.pathOf(hash)));
    if (img.width <= width) return null;
    const w = width, h = Math.max(1, Math.round((img.height * w) / img.width));
    const c = createCanvas(w, h);
    c.getContext("2d").drawImage(img, 0, 0, w, h);
    bytes = c.toBuffer("image/webp", 85);
  } catch {
    // The server cannot read the image, but the browser may. The card shows the image itself.
    return null;
  }
  mkdirSync(dir, { recursive: true });
  // Write to a second name first, so that a request at the same time never reads half of the file.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  return file;
}

/** A small JPEG of a frame near the start of a video, made on the first request and kept in dir. Null when ffmpeg cannot read the video. */
export async function videoPoster(store: AssetStore, hash: string, dir: string, width = 320): Promise<string | null> {
  const file = join(dir, `${basename(store.pathOf(hash))}-poster-${width}.jpg`);
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp.jpg`;
  const r = await run(FFMPEG, ["-v", "error", "-y", "-ss", "0.5", "-i", store.pathOf(hash), "-frames:v", "1", "-vf", `scale=${width}:-2`, tmp]);
  if (r.code !== 0 || !existsSync(tmp)) {
    // A video shorter than half a second: take its first frame.
    const r0 = await run(FFMPEG, ["-v", "error", "-y", "-i", store.pathOf(hash), "-frames:v", "1", "-vf", `scale=${width}:-2`, tmp]);
    if (r0.code !== 0 || !existsSync(tmp)) return null;
  }
  renameSync(tmp, file);
  return file;
}
