/**
 * The frames and the sound of the video layers of a render.
 *
 * ffmpeg decodes each video once, at the frame rate of the project, into a
 * cache directory. The name of the directory is the content hash of the
 * video and the rate, so a second render of the same video reads the frames
 * that are there. The renderer draws a frame with no wait, so the render
 * loads the frames of the next few frames of the project before it draws.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage, type Image } from "@napi-rs/canvas";
import type { Project, Rate } from "../format/types.js";
import type { VideoSource } from "../format/video.js";
import type { Stereo, VideoSound } from "../format/audio.js";
import { FFMPEG, FFPROBE, decodeAudio, parseProbe, run } from "./media.js";

/** The decoded frames of a video in the cache. */
interface Decoded { frames: number; width: number; height: number }

/** The frames that the render keeps in memory, and the frames after a missed frame that it loads with it. */
const KEEP = 48, AHEAD = 12;

/** The cache of decoded frames. COGRAPH_VIDEO_CACHE moves it. */
export function defaultVideoCache(): string {
  return process.env.COGRAPH_VIDEO_CACHE ?? join(tmpdir(), "cograph-video");
}

/** The length of a video in seconds, and whether it has sound. */
export async function probeVideo(file: string): Promise<{ seconds: number; audio: boolean }> {
  const r = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", file]);
  if (r.code !== 0) throw new Error(`ffprobe cannot read ${file}: ${r.stderr.trim()}`);
  const j = parseProbe(r.stdout);
  return { seconds: Number(j.format?.duration ?? 0), audio: (j.streams ?? []).some((s) => s.codec_type === "audio") };
}

/** The number of frames of a video at `rate`, from its length. */
export async function videoFramesAt(file: string, rate: Rate): Promise<number> {
  const { seconds } = await probeVideo(file);
  return Math.round((seconds * rate[0]) / rate[1]);
}

/**
 * The number of frames of each video of the video layers of a project, at
 * the frame rate of the project. A video that ffprobe cannot read is left out.
 */
export async function videoLengths(project: Project, resolveAsset: (p: string) => string | null): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const shot of Object.values(project.shots)) {
    for (const l of Object.values(shot.layerMap)) {
      if (l.type !== "video" || out.has(l.props.asset)) continue;
      const file = resolveAsset(l.props.asset);
      if (file && existsSync(file)) await videoFramesAt(file, project.project.rate).then((n) => out.set(l.props.asset, n), () => {});
    }
  }
  return out;
}

const frameFile = (dir: string, i: number) => join(dir, `${String(i).padStart(6, "0")}.jpg`);

/**
 * Decode the frames of `file` at `rate` into `dir`, once. Two renders can
 * decode the same video at the same time: each one writes into a directory
 * of its own and renames it, and the second rename fails and is dropped.
 */
async function decodeFrames(file: string, dir: string, rate: Rate): Promise<Decoded> {
  const meta = join(dir, "frames.json");
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, "utf8")) as Decoded;
  const tmp = `${dir}.tmp-${randomBytes(4).toString("hex")}`;
  mkdirSync(tmp, { recursive: true });
  try {
    // The fps filter picks the nearest frame of the source for each frame of the project.
    const r = await run(FFMPEG, ["-v", "error", "-y", "-i", file, "-an", "-vf", `fps=${rate[0]}/${rate[1]}`, "-q:v", "2", "-start_number", "0", join(tmp, "%06d.jpg")]);
    if (r.code !== 0) throw new Error(`ffmpeg cannot decode the frames of ${file}: ${r.stderr.trim().slice(-500)}`);
    const frames = readdirSync(tmp).filter((f) => f.endsWith(".jpg")).length;
    if (frames === 0) throw new Error(`ffmpeg found no frames in ${file}`);
    const first = await loadImage(readFileSync(frameFile(tmp, 0)));
    const d: Decoded = { frames, width: first.width, height: first.height };
    writeFileSync(join(tmp, "frames.json"), JSON.stringify(d));
    try { renameSync(tmp, dir); } catch { rmSync(tmp, { recursive: true, force: true }); }
    return d;
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

interface Video { asset: string; file: string; dir: string; info: Decoded }

/** The videos of one render. */
export class VideoFrames {
  private videos = new Map<string, Video>();
  /** The loaded frames, by "asset#frame", the oldest first. */
  private pics = new Map<string, Image>();
  private misses: { video: Video; i: number }[] = [];

  /** Decode the videos of `assets`. A video with no file has no source. */
  static async open(project: Project, assets: Iterable<string>, resolveAsset: (p: string) => string | null, cache: string, rate: Rate): Promise<VideoFrames> {
    const v = new VideoFrames();
    for (const asset of assets) {
      const file = resolveAsset(asset);
      const entry = project.assets.assets[asset];
      if (!file || !existsSync(file) || !entry) continue;
      const dir = join(cache, `${entry.hash.replace(/^sha256:/, "")}-${rate[0]}_${rate[1]}`);
      mkdirSync(cache, { recursive: true });
      v.videos.set(asset, { asset, file, dir, info: await decodeFrames(file, dir, rate) });
    }
    return v;
  }

  /** The source of a video for the renderer. A frame that is not loaded is a miss, and draws nothing. */
  source(asset: string): VideoSource | null {
    const video = this.videos.get(asset);
    if (!video) return null;
    return {
      ...video.info,
      frame: (i) => {
        const key = `${asset}#${i}`;
        const pic = this.pics.get(key);
        if (!pic) { this.misses.push({ video, i }); return null; }
        // A frame in use goes to the end, so it is the last one to go.
        this.pics.delete(key);
        this.pics.set(key, pic);
        return pic;
      },
    };
  }

  /** Load each missed frame and the frames after it. Then forget the oldest frames. */
  private async fill() {
    const misses = this.misses;
    this.misses = [];
    for (const { video, i } of misses) {
      for (let k = i; k < Math.min(video.info.frames, i + AHEAD); k++) {
        const key = `${video.asset}#${k}`;
        if (!this.pics.has(key)) this.pics.set(key, await loadImage(readFileSync(frameFile(video.dir, k))));
      }
    }
    for (const key of this.pics.keys()) {
      if (this.pics.size <= Math.max(KEEP, misses.length * AHEAD)) break;
      this.pics.delete(key);
    }
  }

  /** Draw a frame. When the drawing missed a frame of a video, load it and draw again. */
  async draw(paint: () => void) {
    for (let tries = 0; tries < 3; tries++) {
      this.misses = [];
      paint();
      if (this.misses.length === 0) return;
      await this.fill();
    }
  }

  /** The decoded sound of each video of `sounds` that has sound. */
  async samples(sounds: VideoSound[]): Promise<{ sound: VideoSound; samples: Stereo }[]> {
    const decoded = new Map<string, Stereo | null>();
    const out: { sound: VideoSound; samples: Stereo }[] = [];
    for (const sound of sounds) {
      const video = this.videos.get(sound.asset);
      if (!video) continue;
      if (!decoded.has(sound.asset)) decoded.set(sound.asset, (await probeVideo(video.file)).audio ? await decodeAudio(video.file) : null);
      const samples = decoded.get(sound.asset);
      if (samples) out.push({ sound, samples });
    }
    return out;
  }
}
