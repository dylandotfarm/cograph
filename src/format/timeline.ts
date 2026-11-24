/**
 * Timelines of a render target, and the sound placements in them.
 */
import type { Project, RenderTarget, AudioPlacement, SequenceFile } from "./types.js";
import { shotTimeline, type Timeline, type TimelineClip } from "./render.js";

function sequenceClips(project: Project, seq: SequenceFile, offset: number, out: TimelineClip[], audio: AudioPlacement[]): number {
  let cursor = offset;
  seq.clips.forEach((c, i) => {
    const shot = project.shots[c.shot];
    if (!shot) throw new Error(`sequence ${seq.id}: no shot "${c.shot}"`);
    const srcIn = c.in ?? 0;
    const length = Math.max(1, (c.out ?? shot.duration) - srcIn);
    const tr = c.transition ?? { type: "cut" };
    let duration = tr.type === "cut" ? 0 : Math.max(0, Math.round(tr.duration ?? 12));
    let start = cursor;
    if (i > 0 && tr.type === "crossfade") {
      // The overlap cannot be longer than either clip; the transition keeps the overlap that is real.
      const prev = out[out.length - 1];
      duration = Math.max(0, Math.min(duration, length - 1, prev ? prev.length - 1 : 0));
      start = cursor - duration;
    }
    out.push({ shot, start, srcIn, length, transition: { type: i === 0 ? "cut" : tr.type, duration: i === 0 ? 0 : duration, color: tr.color ?? "#000000" } });
    for (const a of shot.audio ?? []) {
      // A cue of the shot that starts inside the used part of the shot plays in the sequence.
      if (a.at >= srcIn && a.at < srcIn + length) audio.push({ ...a, at: a.at - srcIn + start });
    }
    cursor = start + length;
  });
  for (const a of seq.audio ?? []) audio.push({ ...a, at: a.at + offset });
  return cursor;
}

export interface Built {
  timeline: Timeline;
  audio: AudioPlacement[];
}

/** The timeline and the sound placements of a render target. */
export function buildTarget(project: Project, target: RenderTarget): Built {
  if (target.kind === "shot") {
    const shot = project.shots[target.id];
    if (!shot) throw new Error(`no shot "${target.id}"`);
    return { timeline: shotTimeline(shot), audio: [...(shot.audio ?? [])] };
  }
  const clips: TimelineClip[] = [];
  const audio: AudioPlacement[] = [];
  if (target.kind === "sequence") {
    const seq = project.sequences[target.id];
    if (!seq) throw new Error(`no sequence "${target.id}"`);
    const end = sequenceClips(project, seq, 0, clips, audio);
    return { timeline: { clips, duration: end }, audio };
  }
  if (!project.edit) throw new Error("the project has no edit.json");
  let cursor = 0;
  for (const id of project.edit.sequences) {
    const seq = project.sequences[id];
    if (!seq) throw new Error(`edit: no sequence "${id}"`);
    cursor = sequenceClips(project, seq, cursor, clips, audio);
  }
  for (const a of project.edit.audio ?? []) audio.push(a);
  return { timeline: { clips, duration: cursor }, audio };
}

/** The render targets of a project, for a picker. */
export function listTargets(project: Project): RenderTarget[] {
  const out: RenderTarget[] = Object.keys(project.shots).sort().map((id) => ({ kind: "shot" as const, id }));
  for (const id of Object.keys(project.sequences).sort()) out.push({ kind: "sequence", id });
  if (project.edit) out.push({ kind: "edit" });
  return out;
}
