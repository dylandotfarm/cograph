/**
 * Small wrappers round the ffmpeg and ffprobe commands.
 */
import { spawn, spawnSync } from "node:child_process";
import type { Stereo } from "../format/audio.js";
import { SAMPLE_RATE } from "../format/audio.js";

export const FFMPEG = process.env.COGRAPH_FFMPEG ?? "ffmpeg";
export const FFPROBE = process.env.COGRAPH_FFPROBE ?? "ffprobe";

export function haveFfmpeg(): boolean {
  return spawnSync(FFMPEG, ["-version"], { stdio: "ignore" }).status === 0;
}

export function run(cmd: string, args: string[], input?: Buffer): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => { err += d; if (err.length > 200_000) err = err.slice(-100_000); });
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

/** Decode a sound file to 48 kHz stereo samples. */
export async function decodeAudio(path: string): Promise<Stereo> {
  const r = await run(FFMPEG, ["-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", String(SAMPLE_RATE), "pipe:1"]);
  if (r.code !== 0) throw new Error(`ffmpeg could not decode ${path}: ${r.stderr.trim()}`);
  const n = Math.floor(r.stdout.length / 8);
  const f = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, n * 2);
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) { left[i] = f[i * 2]; right[i] = f[i * 2 + 1]; }
  return { left, right };
}

export interface Probe {
  frames: number | null;
  rate: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  audio: boolean;
}

/** The part of the JSON of ffprobe that cograph reads. Each field is there only when ffprobe was asked for it. */
export interface ProbeJson {
  streams?: {
    codec_type?: string;
    nb_read_frames?: string;
    nb_frames?: string;
    r_frame_rate?: string;
    avg_frame_rate?: string;
    width?: number;
    height?: number;
  }[];
  format?: { duration?: string };
}

/** The JSON output of ffprobe. ffprobe makes it, so the function does not check its shape. */
export function parseProbe(stdout: Buffer): ProbeJson {
  return JSON.parse(stdout.toString()) as ProbeJson;
}

export async function probe(path: string): Promise<Probe> {
  const r = await run(FFPROBE, ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,nb_read_frames,r_frame_rate,width,height:format=duration", "-of", "json", path]);
  if (r.code !== 0) throw new Error(`ffprobe failed on ${path}: ${r.stderr.trim()}`);
  const j = parseProbe(r.stdout);
  const v = (j.streams ?? []).find((s) => s.codec_type === "video");
  return {
    frames: v?.nb_read_frames ? Number(v.nb_read_frames) : null,
    rate: v?.r_frame_rate ?? null,
    width: v?.width ?? null,
    height: v?.height ?? null,
    duration: j.format?.duration ? Number(j.format.duration) : null,
    audio: (j.streams ?? []).some((s) => s.codec_type === "audio"),
  };
}

/** Integrated loudness (LUFS) and true peak (dBTP) of a sound file. */
export async function loudness(path: string): Promise<{ integrated: number | null; truePeak: number | null }> {
  const r = await run(FFMPEG, ["-nostats", "-hide_banner", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  if (r.code !== 0 || !r.stderr.includes("Summary:")) throw new Error(`ffmpeg could not measure the loudness: ${r.stderr.trim().slice(-300)}`);
  const summary = r.stderr.slice(r.stderr.lastIndexOf("Summary:"));
  const i = /I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(summary);
  const p = /Peak:\s+(-?[\d.]+|-inf)\s+dBFS/.exec(summary);
  const num = (m: RegExpExecArray | null) => (m && m[1] !== "-inf" ? Number(m[1]) : null);
  return { integrated: num(i), truePeak: num(p) };
}
