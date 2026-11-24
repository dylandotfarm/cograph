/**
 * The preview tab: the source of a thread worktree (or of main), drawn live
 * in the browser by the cograph renderer, with its sound mixed by the cograph
 * synthesizer. It shows the work of an agent before a render, and it follows
 * the worktree while the agent writes.
 */
import { h, clear, toast } from "./dom.js";
import { get, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { renderTimelineFrame, type RenderEnv } from "../format/render.js";
import { buildTarget, listTargets, type Built } from "../format/timeline.js";
import { mixTimeline, SAMPLE_RATE, type Stereo } from "../format/audio.js";
import { timecode } from "../format/animate.js";
import { loadProjectFonts, missingFonts } from "./fonts.js";
import { targetLabel, parseTarget, type Project, type RenderTarget } from "../format/types.js";

export function mountPreview(el: HTMLElement, opts: { target?: string } = {}): () => void {
  let disposed = false;
  let project: Project | null = null;
  let problems: any[] = [];
  let sourceText = "";
  let target: RenderTarget | null = null;
  let built: Built | null = null;
  let frame = 0;
  let playing = false;
  let dirty = true;
  let clock = { t0: 0, f0: 0 };
  let scale = 0.5;
  const images = new Map<string, HTMLImageElement>();
  let audio: { ctx: AudioContext; buf: AudioBuffer | null; src: AudioBufferSourceNode | null; key: string } | null = null;

  const canvas = h("canvas.player") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const off = document.createElement("canvas");
  const bar = h("div.review-head");
  const transport = h("div.transport");
  const scrub = h("input.scrub", { type: "range", min: 0, max: 0, value: 0 }) as HTMLInputElement;
  const info = h("div.preview-info");
  const stage = h("div.stage", null, canvas);
  clear(el, h("div.review", null, bar, h("div.review-main", null, h("div.review-left", null, stage, transport, scrub), h("div.review-right", null, info))));

  const fps = () => (project ? project.project.rate[0] / project.project.rate[1] : 30);
  const total = () => built?.timeline.duration ?? 0;

  const env: RenderEnv = {
    createCanvas: (w, hh) => Object.assign(document.createElement("canvas"), { width: w, height: hh }),
    image: (p) => { const i = images.get(p); return i?.complete && i.naturalWidth ? i : null; },
  };

  async function load(force = false) {
    const t = currentThread();
    const src = await get(`/api/projects/${state.projectId}/source${t ? `?thread=${t.id}` : ""}`);
    if (disposed) return;
    const text = JSON.stringify(src.project);
    if (!force && text === sourceText) return;
    sourceText = text;
    project = src.project;
    problems = src.problems;
    for (const path of Object.keys(project!.assets.assets)) {
      if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(path) || images.has(path)) continue;
      const img = new Image();
      img.onload = () => { dirty = true; };
      img.src = mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(path)}${t ? `&thread=${t.id}` : ""}`);
      images.set(path, img);
    }
    // The fonts of the project, as the server renders with them; then draw again.
    loadProjectFonts(project, state.projectId!, t?.id ?? null).then(() => { if (!disposed) { dirty = true; paintInfo(); } });
    const targets = listTargets(project!);
    if (!target || !targets.some((x) => targetLabel(x) === targetLabel(target!))) {
      const wanted = opts.target ? parseTarget(opts.target) : t?.target ? parseTarget(t.target) : null;
      target = (wanted && targets.find((x) => targetLabel(x) === targetLabel(wanted))) ?? targets[0] ?? null;
    }
    rebuild();
  }

  function rebuild() {
    built = null;
    if (project && target) {
      try { built = buildTarget(project, target); } catch (e: any) { problems = [...problems, { file: targetLabel(target), level: "error", message: e.message }]; }
    }
    frame = Math.min(frame, Math.max(0, total() - 1));
    scrub.max = String(Math.max(0, total() - 1));
    if (audio) { stopAudio(); audio.key = ""; }
    paintBar();
    paintInfo();
    paintTransport();
    dirty = true;
  }

  async function ensureAudio(): Promise<AudioBuffer | null> {
    if (!project || !built || built.audio.length === 0) return null;
    const key = sourceText + targetLabel(target!);
    if (!audio) audio = { ctx: new AudioContext(), buf: null, src: null, key: "" };
    if (audio.key === key) return audio.buf;
    const decoded = new Map<string, Stereo>();
    for (const p of built.audio) {
      const cue = project.sound[p.cue];
      if (cue?.type !== "asset" || decoded.has(cue.asset)) continue;
      try {
        const ab = await (await fetch(mediaUrl(`/api/projects/${state.projectId}/asset?path=${encodeURIComponent(cue.asset)}${currentThread() ? `&thread=${currentThread().id}` : ""}`))).arrayBuffer();
        const b = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(ab);
        decoded.set(cue.asset, { left: b.getChannelData(0), right: b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0) });
      } catch { /* a missing file is silent in the preview */ }
    }
    let mix: Stereo | null = null;
    try { mix = mixTimeline(built.audio, project.sound, total(), project.project.rate, (c) => decoded.get(c.asset)); } catch { mix = null; }
    if (!mix) { audio.buf = null; audio.key = key; return null; }
    const buf = audio.ctx.createBuffer(2, mix.left.length, SAMPLE_RATE);
    buf.copyToChannel(mix.left as Float32Array<ArrayBuffer>, 0);
    buf.copyToChannel(mix.right as Float32Array<ArrayBuffer>, 1);
    audio.buf = buf;
    audio.key = key;
    return buf;
  }

  function stopAudio() {
    try { audio?.src?.stop(); } catch { /* not started */ }
    if (audio) audio.src = null;
  }

  async function play() {
    if (!built || playing) return;
    if (frame >= total() - 1) frame = 0;
    playing = true;
    const buf = await ensureAudio();
    if (buf && audio && playing) {
      audio.ctx.resume();
      const src = audio.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(audio.ctx.destination);
      src.start(0, frame / fps());
      audio.src = src;
      clock = { t0: audio.ctx.currentTime * 1000, f0: frame };
    } else clock = { t0: performance.now(), f0: frame };
    paintTransport();
  }

  function stop() {
    playing = false;
    stopAudio();
    paintTransport();
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.clientWidth * dpr), ch = Math.round(stage.clientHeight * dpr);
    if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!project || !built) {
      ctx.fillStyle = "#a3a3a3"; ctx.font = `${14 * dpr}px monospace`;
      ctx.fillText(project ? "No render target in this source." : "loading…", 20, 40);
      return;
    }
    const pf = project.project;
    const W = Math.round(pf.width * scale), H = Math.round(pf.height * scale);
    if (off.width !== W || off.height !== H) { off.width = W; off.height = H; }
    const octx = off.getContext("2d")!;
    try {
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.globalAlpha = 1;
      octx.globalCompositeOperation = "source-over";
      octx.filter = "none";
      renderTimelineFrame(octx, pf, built.timeline, frame, env, scale);
    } catch (e: any) {
      octx.fillStyle = "#400"; octx.fillRect(0, 0, W, H);
      octx.fillStyle = "#fff"; octx.fillText(String(e?.message ?? e), 10, 20);
    }
    const k = Math.min(canvas.width / W, canvas.height / H);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(off, (canvas.width - W * k) / 2, (canvas.height - H * k) / 2, W * k, H * k);
  }

  let raf = 0;
  let lastFrame = -1;
  const loop = () => {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    if (playing) {
      const ms = audio?.src ? audio.ctx.currentTime * 1000 : performance.now();
      let f = Math.floor(clock.f0 + ((ms - clock.t0) / 1000) * fps());
      if (f >= total()) { stop(); f = total() - 1; }
      if (f !== frame) { frame = f; dirty = true; }
    }
    if (frame !== lastFrame) { lastFrame = frame; scrub.value = String(frame); paintFrameLabel(); }
    if (dirty) { dirty = false; draw(); }
  };

  scrub.addEventListener("input", () => { if (playing) stop(); frame = Number(scrub.value); dirty = true; });
  canvas.addEventListener("click", () => (playing ? stop() : play()));
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" && (e.target as HTMLInputElement).type !== "range" || tag === "TEXTAREA" || tag === "SELECT" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === " ") { e.preventDefault(); playing ? stop() : play(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); if (playing) stop(); frame = Math.min(total() - 1, frame + (e.shiftKey ? 10 : 1)); dirty = true; }
    else if (e.key === "ArrowLeft") { e.preventDefault(); if (playing) stop(); frame = Math.max(0, frame - (e.shiftKey ? 10 : 1)); dirty = true; }
  };
  document.addEventListener("keydown", onKey);

  function paintBar() {
    const t = currentThread();
    const targets = project ? listTargets(project) : [];
    clear(bar,
      h("span.rtitle", null, "live preview "),
      h("select.input", { onchange: (e: Event) => { target = parseTarget((e.target as HTMLSelectElement).value); frame = 0; rebuild(); } },
        targets.map((x) => h("option", { value: targetLabel(x), selected: target && targetLabel(x) === targetLabel(target) }, targetLabel(x)))),
      h("span.dim", null, t ? ` worktree of "${t.title}" (uncommitted work too)` : " main"),
      h("span.spacer"),
      h("span.dim", null, "quality "),
      h("select.input", { onchange: (e: Event) => { scale = Number((e.target as HTMLSelectElement).value); dirty = true; } },
        [0.25, 0.5, 1].map((s) => h("option", { value: s, selected: s === scale }, `${s * 100}%`))),
      h("button.small", { onclick: () => load(true) }, "reload"));
  }

  let frameLabel: HTMLElement | null = null;
  function paintFrameLabel() {
    if (frameLabel && project) frameLabel.textContent = `${String(frame).padStart(4, " ")} / ${Math.max(0, total() - 1)}  ${timecode(frame, project.project.rate)}`;
  }

  function paintTransport() {
    frameLabel = h("span.frame-label");
    clear(transport,
      h("button.small", { onclick: () => { stop(); frame = 0; dirty = true; } }, "|◀"),
      h("button.small", { onclick: () => { stop(); frame = Math.max(0, frame - 1); dirty = true; } }, "◀"),
      h("button.small.play", { onclick: () => (playing ? stop() : play()) }, playing ? "❚❚" : "▶"),
      h("button.small", { onclick: () => { stop(); frame = Math.min(total() - 1, frame + 1); dirty = true; } }, "▶|"),
      frameLabel,
      built?.audio.length ? h("span.dim", null, `♪ ${built.audio.length} sound cue${built.audio.length > 1 ? "s" : ""}`) : h("span.dim", null, "no sound"),
      h("span.spacer"),
      h("span.dim", null, "The preview is not a review: render with the agent to review."));
    paintFrameLabel();
  }

  function paintInfo() {
    if (!project) { clear(info); return; }
    const errs = problems.filter((p) => p.level === "error"), warns = problems.filter((p) => p.level !== "error");
    const shot = target?.kind === "shot" ? project.shots[target.id] : null;
    clear(info,
      h("h3", null, project.project.name),
      h("div.dim", null, `${project.project.width}×${project.project.height} · ${fps().toFixed(2)} fps · ${Object.keys(project.shots).length} shots`),
      (() => {
        const miss = missingFonts(project);
        return miss.length ? h("div.warn", null, `This browser has no font ${miss.map((f) => `"${f}"`).join(", ")}, so the preview draws that text with another face. Bring the font file into the project with cograph import, and the preview and the render use it.`) : null;
      })(),
      errs.length || warns.length ? h("div.problems", null,
        h("b", null, `${errs.length} errors, ${warns.length} warnings`),
        problems.slice(0, 30).map((p) => h(`div.${p.level === "error" ? "err" : "warn"}`, null, `${p.file}: ${p.message}`))) : h("div.okline", null, "✓ the source validates"),
      shot ? h("div", null,
        h("h3", null, `shot ${shot.id}`),
        shot.description ? h("p", null, shot.description) : null,
        h("div.dim", null, `${shot.duration} frames · layers back to front:`),
        h("ol.layers", null, shot.layers.map((id) => {
          const l = shot.layerMap[id];
          return h("li", { title: l ? JSON.stringify(l, null, 1).slice(0, 2000) : "missing" }, h("span.lt", null, l?.type ?? "?"), " ", id, l && (l.in || l.out) ? h("span.dim", null, ` ${l.in ?? 0}–${l.out ?? shot.duration}`) : null);
        }))) : null,
      project.brief ? h("details", null, h("summary", null, "brief"), h("pre.brief", null, project.brief)) : null,
      project.script ? h("details", null, h("summary", null, "script"), h("pre.brief", null, project.script)) : null);
  }

  // Follow the worktree while its agent writes.
  const poll = setInterval(() => {
    const t = currentThread();
    if (!disposed && t && t.status === "running" && !playing) load().catch(() => {});
  }, 2500);
  const offEv = onEvent((e) => {
    if (e.type === "item" && e.threadId === state.threadId && e.item?.kind === "change") load();
    if (e.type === "project" && e.projectId === state.projectId) load();
  });
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(stage);
  loop();
  load(true).catch((e) => toast(String(e?.message ?? e), "error"));
  return () => { disposed = true; stop(); cancelAnimationFrame(raf); clearInterval(poll); offEv(); ro.disconnect(); document.removeEventListener("keydown", onKey); audio?.ctx.close(); };
}
