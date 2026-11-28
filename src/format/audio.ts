/**
 * The cograph synthesizer: it makes the sound of synth and preset cues, and
 * mixes all cues of a timeline into one stereo buffer.
 */
import type { SoundCue, SoundVoice, AudioPlacement, Rate } from "./types.js";
import { rng } from "./animate.js";

export const SAMPLE_RATE = 48000;

export interface Stereo {
  left: Float32Array;
  right: Float32Array;
}

const NOTE = /^([A-Ga-g])(#|b)?(-?\d)$/;
const SEMI: Record<string, number> = { c: -9, d: -7, e: -5, f: -4, g: -2, a: 0, b: 2 };

export function noteFreq(f: number | string | undefined): number {
  if (f === undefined) return 440;
  if (typeof f === "number") return f;
  const m = NOTE.exec(f.trim());
  if (!m) return Number(f) || 440;
  let s = SEMI[m[1].toLowerCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
  s += (Number(m[3]) - 4) * 12;
  return 440 * Math.pow(2, s / 12);
}

function env(t: number, d: number, e: SoundVoice["env"]): number {
  const a = e?.a ?? 0.005, dc = e?.d ?? 0.1, s = e?.s ?? 0.7, r = e?.r ?? 0.1;
  if (t < 0) return 0;
  if (t < a) return t / a;
  if (t < a + dc) return 1 - (1 - s) * ((t - a) / dc);
  if (t < d) return s;
  if (t < d + r) return s * (1 - (t - d) / r);
  return 0;
}

function sweep(v: number | [number, number] | undefined, x: number): number | null {
  if (v === undefined) return null;
  if (typeof v === "number") return v;
  return v[0] * Math.pow(v[1] / v[0], Math.min(1, Math.max(0, x)));
}

function renderVoice(v: SoundVoice, out: Stereo, seed: number) {
  const sr = SAMPLE_RATE;
  const rand = rng(seed);
  const gain = v.gain ?? 0.5;
  const pan = Math.max(-1, Math.min(1, v.pan ?? 0));
  const gl = Math.cos(((pan + 1) * Math.PI) / 4), gr = Math.sin(((pan + 1) * Math.PI) / 4);
  for (const n of v.notes) {
    const r = v.env?.r ?? 0.1;
    const start = Math.floor(n.t * sr);
    const len = Math.floor((n.d + r) * sr);
    const f0 = noteFreq(n.f), f1 = n.slide !== undefined ? noteFreq(n.slide) : f0;
    let phase = 0, lp = 0, hpPrev = 0, hpOut = 0;
    const vel = n.v ?? 0.8;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= out.left.length) continue;
      const t = i / sr;
      const x = Math.min(1, t / Math.max(0.001, n.d));
      const f = f0 * Math.pow(f1 / f0, x);
      phase += f / sr;
      phase -= Math.floor(phase);
      let s: number;
      switch (v.wave) {
        case "sine": s = Math.sin(phase * Math.PI * 2); break;
        case "square": s = phase < 0.5 ? 1 : -1; break;
        case "saw": s = phase * 2 - 1; break;
        case "triangle": s = 1 - 4 * Math.abs(phase - 0.5); break;
        default: s = rand() * 2 - 1;
      }
      const lpf = sweep(v.lowpass, x);
      if (lpf !== null) {
        const k = 1 - Math.exp((-2 * Math.PI * lpf) / sr);
        lp += k * (s - lp);
        s = lp;
      }
      const hpf = sweep(v.highpass, x);
      if (hpf !== null) {
        const rc = 1 / (2 * Math.PI * hpf), a = rc / (rc + 1 / sr);
        hpOut = a * (hpOut + s - hpPrev);
        hpPrev = s;
        s = hpOut;
      }
      const y = s * env(t, n.d, v.env) * vel * gain;
      out.left[idx] += y * gl;
      out.right[idx] += y * gr;
    }
  }
}

/** The voices of a preset cue. `d` is a duration in seconds, `p` is a pitch multiplier. */
function presetVoices(preset: string, d: number, p: number): SoundVoice[] {
  switch (preset) {
    case "whoosh":
      return [{ wave: "noise", notes: [{ t: 0, d, v: 1 }], env: { a: d * 0.6, d: 0.01, s: 1, r: d * 0.4 }, lowpass: [300 * p, 6000 * p], highpass: [150 * p, 900 * p], gain: 0.8 }];
    case "impact":
      return [
        { wave: "sine", notes: [{ t: 0, d: d, f: 90 * p, slide: 38 * p, v: 1 }], env: { a: 0.002, d: d * 0.5, s: 0.3, r: d * 0.5 }, gain: 0.9 },
        { wave: "noise", notes: [{ t: 0, d: 0.12, v: 1 }], env: { a: 0.001, d: 0.1, s: 0, r: 0.05 }, lowpass: 2500, gain: 0.5 },
      ];
    case "riser":
      return [
        { wave: "saw", notes: [{ t: 0, d, f: 110 * p, slide: 880 * p, v: 0.6 }], env: { a: d * 0.9, d: 0.01, s: 1, r: 0.05 }, lowpass: [400, 5000], gain: 0.4 },
        { wave: "noise", notes: [{ t: 0, d, v: 0.7 }], env: { a: d, d: 0.01, s: 1, r: 0.05 }, highpass: [500, 4000], gain: 0.3 },
      ];
    case "click":
      return [{ wave: "square", notes: [{ t: 0, d: 0.01, f: 2000 * p, v: 1 }], env: { a: 0.0005, d: 0.008, s: 0, r: 0.01 }, gain: 0.4 }];
    case "pop":
      return [{ wave: "sine", notes: [{ t: 0, d: 0.08, f: 600 * p, slide: 1400 * p, v: 1 }], env: { a: 0.001, d: 0.06, s: 0, r: 0.03 }, gain: 0.6 }];
    case "pad":
      return [261.63, 329.63, 392].map((f, i) => ({
        wave: "triangle" as const, notes: [{ t: 0, d, f: f * p, v: 0.5 }], env: { a: Math.min(1.5, d / 3), d: 0.2, s: 0.8, r: Math.min(2, d / 3) },
        lowpass: 1800, gain: 0.25, pan: (i - 1) * 0.5,
      }));
    case "beat": {
      // Four on the floor at 120 BPM for `d` seconds.
      const kicks: SoundVoice["notes"] = [], hats: SoundVoice["notes"] = [];
      for (let t = 0; t < d; t += 0.5) kicks.push({ t, d: 0.25, f: 120 * p, slide: 45 * p, v: 1 });
      for (let t = 0.25; t < d; t += 0.5) hats.push({ t, d: 0.04, v: 0.5 });
      return [
        { wave: "sine", notes: kicks, env: { a: 0.001, d: 0.2, s: 0, r: 0.05 }, gain: 0.9 },
        { wave: "noise", notes: hats, env: { a: 0.001, d: 0.03, s: 0, r: 0.02 }, highpass: 7000, gain: 0.35 },
      ];
    }
    default:
      return [];
  }
}

export function cueSeconds(cue: SoundCue, decoded?: Stereo): number {
  if (cue.type === "asset") return decoded ? decoded.left.length / SAMPLE_RATE : 0;
  if (cue.type === "preset") return (cue.duration ?? (cue.preset === "pad" || cue.preset === "beat" ? 4 : cue.preset === "riser" ? 2 : 0.6)) + 0.5;
  let end = 0;
  for (const v of cue.voices) for (const n of v.notes) end = Math.max(end, n.t + n.d + (v.env?.r ?? 0.1));
  return end;
}

/** The sound of one cue. An asset cue needs its decoded samples. */
export function renderCue(cue: SoundCue, decoded?: Stereo): Stereo {
  if (cue.type === "asset") {
    const g = cue.gain ?? 1;
    if (!decoded) return { left: new Float32Array(0), right: new Float32Array(0) };
    return { left: decoded.left.map((x) => x * g), right: decoded.right.map((x) => x * g) };
  }
  const len = Math.ceil(cueSeconds(cue) * SAMPLE_RATE);
  const out: Stereo = { left: new Float32Array(len), right: new Float32Array(len) };
  const voices = cue.type === "preset" ? presetVoices(cue.preset, cue.duration ?? (cue.preset === "pad" || cue.preset === "beat" ? 4 : cue.preset === "riser" ? 2 : 0.6), cue.pitch ?? 1) : cue.voices;
  voices.forEach((v, i) => renderVoice(v, out, 17 + i));
  if (cue.type === "preset" && cue.gain !== undefined) for (let i = 0; i < len; i++) { out.left[i] *= cue.gain; out.right[i] *= cue.gain; }
  return out;
}

/** A part of the sound of a video layer, in a timeline. Each time is in frames of the project. */
export interface VideoSound {
  asset: string;
  /** The frame of the timeline where the sound starts. */
  at: number;
  /** The length in the timeline. */
  frames: number;
  /** The frame of the video at `at`. */
  from: number;
  /** The playback speed. A speed that is not 1 changes the pitch, as a tape does. */
  speed: number;
  loop: boolean;
  /** Frames of linear fade at the start and at the end, for a crossfade. */
  fadeIn: number;
  fadeOut: number;
}

/** Add the sound of a video to `out`. `samples` is the decoded sound of the whole video. */
export function addVideoSound(out: Stereo, v: VideoSound, samples: Stereo, rate: Rate) {
  const per = (rate[1] * SAMPLE_RATE) / rate[0];
  const n = samples.left.length;
  if (n === 0) return;
  const start = Math.round(v.at * per), len = Math.round(v.frames * per);
  const inLen = v.fadeIn * per, outLen = v.fadeOut * per;
  for (let i = 0; i < len; i++) {
    const j = start + i;
    if (j < 0 || j >= out.left.length) continue;
    let x = v.from * per + i * v.speed;
    if (v.loop) x = ((x % n) + n) % n;
    else if (x < 0 || x >= n - 1) continue;
    const k = Math.floor(x), t = x - k, k1 = (k + 1) % n;
    let g = 1;
    if (inLen > 0 && i < inLen) g *= i / inLen;
    if (outLen > 0 && len - i <= outLen) g *= (len - i) / outLen;
    out.left[j] += (samples.left[k] * (1 - t) + samples.left[k1] * t) * g;
    out.right[j] += (samples.right[k] * (1 - t) + samples.right[k1] * t) * g;
  }
}

/** Mix the placements and the sound of the videos of a timeline. Returns null when nothing plays. */
export function mixTimeline(
  placements: AudioPlacement[], cues: Record<string, SoundCue>, frames: number, rate: Rate,
  decodeAsset: (cue: Extract<SoundCue, { type: "asset" }>) => Stereo | undefined,
  videos: { sound: VideoSound; samples: Stereo }[] = [],
): Stereo | null {
  if (placements.length === 0 && videos.length === 0) return null;
  const len = Math.ceil((frames * rate[1] * SAMPLE_RATE) / rate[0]);
  const out: Stereo = { left: new Float32Array(len), right: new Float32Array(len) };
  for (const v of videos) addVideoSound(out, v.sound, v.samples, rate);
  const cache = new Map<string, Stereo>();
  for (const p of placements) {
    const cue = cues[p.cue];
    if (!cue) throw new Error(`no sound cue "${p.cue}"`);
    let s = cache.get(cue.id);
    if (!s) {
      s = renderCue(cue, cue.type === "asset" ? decodeAsset(cue) : undefined);
      cache.set(cue.id, s);
    }
    const start = Math.round((p.at * rate[1] * SAMPLE_RATE) / rate[0]);
    const g = p.gain ?? 1;
    for (let i = 0; i < s.left.length; i++) {
      const j = start + i;
      if (j < 0 || j >= len) continue;
      out.left[j] += s.left[i] * g;
      out.right[j] += s.right[i] * g;
    }
  }
  // A soft limit at the end, so a loud mix does not clip.
  for (let i = 0; i < len; i++) {
    out.left[i] = Math.tanh(out.left[i]);
    out.right[i] = Math.tanh(out.right[i]);
  }
  return out;
}

/** Peaks for a waveform: for each frame, the [min, max] of the two channels together. */
export function peaksPerFrame(s: Stereo, frames: number, rate: Rate): [number, number][] {
  const out: [number, number][] = [];
  const per = (rate[1] * SAMPLE_RATE) / rate[0];
  for (let f = 0; f < frames; f++) {
    let lo = 0, hi = 0;
    const a = Math.floor(f * per), b = Math.min(s.left.length, Math.floor((f + 1) * per));
    for (let i = a; i < b; i++) {
      const v = (s.left[i] + s.right[i]) / 2;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out.push([Math.round(lo * 1000) / 1000, Math.round(hi * 1000) / 1000]);
  }
  return out;
}

/** A 16-bit PCM WAV file. */
export function encodeWav(s: Stereo): Uint8Array {
  const n = s.left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 4, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    v.setInt16(o, Math.max(-1, Math.min(1, s.left[i])) * 32767, true);
    v.setInt16(o + 2, Math.max(-1, Math.min(1, s.right[i])) * 32767, true);
    o += 4;
  }
  return new Uint8Array(buf);
}
