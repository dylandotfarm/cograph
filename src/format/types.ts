/**
 * The cograph project format.
 *
 * A project is a directory of text files. Each entity has its own file, and
 * the file name is the ID of the entity:
 *
 *   cograph.json                       the project: size, frame rate
 *   brief.md, script.md                text for people and agents
 *   shots/<shot>/shot.json             one shot
 *   shots/<shot>/layers/<layer>.json   one layer of that shot
 *   sound/<cue>.json                   one sound cue
 *   sequences/<sequence>.json          an ordered list of shots, with sound
 *   edit.json                          the full timeline: a list of sequences
 *   boards/<board>/board.json          one board
 *   boards/<board>/frames/<frame>.json one frame of that board
 *   boards/<board>/items/<item>.json   one text, sticky note or arrow on that board
 *   assets.json                        the asset manifest: path -> content hash
 *
 * Time is a frame number at the frame rate of the project. The frame rate is
 * a rational number [numerator, denominator], as in OpenTimelineIO.
 */

export type Rate = [number, number];

export type Vec2 = [number, number];

export type Easing =
  | "linear" | "hold"
  | "easeIn" | "easeOut" | "easeInOut"
  | "easeInCubic" | "easeOutCubic" | "easeInOutCubic"
  | "easeInExpo" | "easeOutExpo" | "easeInOutExpo"
  | "backIn" | "backOut" | "backInOut"
  | "elasticOut" | "bounceOut"
  | [number, number, number, number];

/** One keyframe. `t` is a frame number in the time of the layer's shot. */
export interface Keyframe<T> {
  t: number;
  v: T;
  /** The easing from this key to the next key. The default is "easeInOut". */
  ease?: Easing;
}

/** A value that is a constant, or that changes over time with keyframes. */
export type Animatable<T> = T | { keys: Keyframe<T>[] };

export interface Gradient {
  type: "linear" | "radial";
  /** linear: start and end points. radial: center and a point on the edge. */
  from: Vec2;
  to: Vec2;
  stops: [number, string][];
}

/** A colour is a CSS hex string ("#rrggbb" or "#rrggbbaa"), or a gradient. */
export type Paint = string | Gradient;

export interface Wiggle {
  /** Cycles each second. */
  freq: number;
  /** The maximum offset, in pixels for position and in degrees for rotation. */
  amp: number;
  seed?: number;
  /** The property that wiggles. The default is "position". */
  prop?: "position" | "rotation" | "scale" | "opacity";
}

export interface Transform {
  position?: Animatable<Vec2>;
  /** The point of the layer, in its own coordinates, that position moves and rotation turns round. */
  anchor?: Animatable<Vec2>;
  /** Percent. [100, 100] is the original size. */
  scale?: Animatable<Vec2>;
  /** Degrees, clockwise. */
  rotation?: Animatable<number>;
  /** Percent, from 0 to 100. */
  opacity?: Animatable<number>;
  wiggle?: Wiggle[];
}

export type Effect =
  | { type: "blur"; radius: Animatable<number> }
  | { type: "shadow"; color?: string; blur?: Animatable<number>; offset?: Animatable<Vec2> }
  | { type: "glow"; color?: string; radius?: Animatable<number>; strength?: Animatable<number> };

export type BlendMode =
  | "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten"
  | "color-dodge" | "color-burn" | "hard-light" | "soft-light" | "difference" | "exclusion" | "add";

export interface Matte {
  /** The ID of the layer whose pixels make the matte. That layer is not drawn by itself. */
  layer: string;
  mode?: "alpha" | "alphaInverted";
}

interface LayerBase {
  id: string;
  /** A name for people. The default is the ID. */
  name?: string;
  /** The first frame where the layer shows. The default is 0. */
  in?: number;
  /** The frame after the last frame where the layer shows. The default is the end of the shot. */
  out?: number;
  /** The ID of a layer whose transform this layer follows. */
  parent?: string;
  transform?: Transform;
  blend?: BlendMode;
  effects?: Effect[];
  matte?: Matte;
  /** When true, the layer is not drawn. A parent or a matte source can be hidden. */
  hidden?: boolean;
}

export interface ShapeStyle {
  fill?: Animatable<Paint> | null;
  stroke?: Animatable<string> | null;
  strokeWidth?: Animatable<number>;
  /** The part of the outline to draw, in percent: [start, end]. Use it to draw a line on. */
  trim?: Animatable<Vec2>;
  lineCap?: "butt" | "round" | "square";
  lineJoin?: "miter" | "round" | "bevel";
  dash?: number[];
}

export interface SolidLayer extends LayerBase { type: "solid"; props: { color: Animatable<Paint> } }
export interface NullLayer extends LayerBase { type: "null"; props?: Record<string, never> }

export interface RectLayer extends LayerBase {
  type: "rect";
  props: ShapeStyle & { size: Animatable<Vec2>; radius?: Animatable<number> };
}

export interface EllipseLayer extends LayerBase {
  type: "ellipse";
  props: ShapeStyle & { size: Animatable<Vec2> };
}

export interface PolygonLayer extends LayerBase {
  type: "polygon";
  props: ShapeStyle & {
    sides: number;
    radius: Animatable<number>;
    /** When set, the polygon is a star with this inner radius. */
    innerRadius?: Animatable<number>;
    roundness?: number;
  };
}

export interface PathLayer extends LayerBase {
  type: "path";
  props: ShapeStyle & {
    /** Points of the path. A point with 6 numbers is a cubic curve: [c1x, c1y, c2x, c2y, x, y]. */
    points: Animatable<number[][]>;
    closed?: boolean;
  };
}

export interface TextLayer extends LayerBase {
  type: "text";
  props: {
    text: string;
    font?: string;
    size?: Animatable<number>;
    weight?: "normal" | "bold" | number;
    italic?: boolean;
    fill?: Animatable<Paint>;
    stroke?: Animatable<string> | null;
    strokeWidth?: Animatable<number>;
    align?: "left" | "center" | "right";
    /** Extra space between characters, in pixels. */
    tracking?: Animatable<number>;
    /** A multiple of the size. The default is 1.2. */
    lineHeight?: number;
    /** The part of the characters that shows, from 0 to 1. Use it for a typewriter effect. */
    reveal?: Animatable<number>;
    /** How each character comes in when `reveal` changes. */
    revealStyle?: "cut" | "fade" | "rise";
  };
}

export interface ImageLayer extends LayerBase {
  type: "image";
  props: {
    /** A path in the asset manifest, for example "assets/logo.png". */
    asset: string;
    /** The size to draw. The default is the size of the image. */
    size?: Animatable<Vec2>;
    fit?: "fill" | "contain" | "cover";
  };
}

export interface VideoLayer extends LayerBase {
  type: "video";
  props: {
    /** A path in the asset manifest, for example "assets/video/clip.mp4". */
    asset: string;
    /** The frame of the video at the "in" frame of the layer, at the frame rate of the project. The default is 0. */
    offset?: number;
    /** The playback speed. 2 plays the video at double speed. The default is 1. */
    speed?: number;
    /** The size to draw. The default is the size of the video. */
    size?: Animatable<Vec2>;
    fit?: "fill" | "contain" | "cover";
    /** When true, the sound of the video goes into the mix. The default is true. */
    audio?: boolean;
    /** When true, the video starts again after its last frame. When false, the last frame holds. The default is false. */
    loop?: boolean;
  };
}

export interface ParticlesLayer extends LayerBase {
  type: "particles";
  props: {
    seed?: number;
    /** Particles made each second. */
    rate: number;
    /** Seconds that each particle lives. */
    life: number;
    /** The emitter area, centred on the layer origin. [0, 0] is a point. */
    area?: Vec2;
    /** Degrees. 0 points right, 90 points down. */
    direction?: number;
    spread?: number;
    /** Pixels each second. */
    speed?: number;
    speedVariance?: number;
    gravity?: number;
    size?: number;
    sizeVariance?: number;
    /** Colours to pick from. */
    colors?: string[];
    shape?: "circle" | "square" | "line";
    /** Particles fade out at the end of their life when true. The default is true. */
    fade?: boolean;
  };
}

export interface RepeaterLayer extends LayerBase {
  type: "repeater";
  props: {
    /** The ID of a layer to draw again. That layer is usually hidden. */
    source: string;
    count: Animatable<number>;
    /** Transform added for each copy after the first. */
    offset?: { position?: Vec2; rotation?: number; scale?: Vec2; opacity?: number };
    /** Frames of delay for each copy after the first. */
    delay?: number;
  };
}

export type Layer =
  | SolidLayer | NullLayer | RectLayer | EllipseLayer | PolygonLayer | PathLayer
  | TextLayer | ImageLayer | VideoLayer | ParticlesLayer | RepeaterLayer;

export type LayerType = Layer["type"];

export interface AudioPlacement {
  /** The ID of a sound cue in sound/. */
  cue: string;
  /** The frame where the cue starts. */
  at: number;
  /** Linear gain. The default is 1. */
  gain?: number;
}

export interface ProjectFile {
  format: 1;
  name: string;
  width: number;
  height: number;
  rate: Rate;
  /** Integrated loudness target in LUFS for checks. The default is -16. */
  loudness?: number;
}

export interface ShotFile {
  id: string;
  name?: string;
  /** Frames. */
  duration: number;
  background?: Paint;
  /** Layer IDs, from back to front. Each one has a file in layers/. */
  layers: string[];
  audio?: AudioPlacement[];
  /** The board frame that this shot comes from. */
  board?: { board: string; frame: string };
  description?: string;
}

export interface Shot extends ShotFile {
  layerMap: Record<string, Layer>;
}

export interface SoundVoice {
  wave: "sine" | "square" | "saw" | "triangle" | "noise";
  /** Notes. `t` and `d` are seconds. `f` is a frequency in Hz or a note name such as "A4". */
  notes: { t: number; d: number; f?: number | string; v?: number; slide?: number | string }[];
  env?: { a?: number; d?: number; s?: number; r?: number };
  /** A low-pass filter. A pair is a sweep from the start to the end of each note. */
  lowpass?: number | [number, number];
  highpass?: number | [number, number];
  gain?: number;
  pan?: number;
}

export type SoundCue =
  | { id: string; type: "synth"; voices: SoundVoice[]; name?: string }
  | { id: string; type: "preset"; preset: "whoosh" | "impact" | "riser" | "click" | "pop" | "pad" | "beat"; duration?: number; pitch?: number; name?: string; gain?: number }
  | { id: string; type: "asset"; asset: string; name?: string; gain?: number };

export interface SequenceClip {
  shot: string;
  /** The first frame of the shot to use. The default is 0. */
  in?: number;
  /** The frame after the last frame of the shot to use. The default is the shot duration. */
  out?: number;
  /** How this clip starts after the clip before it. */
  transition?: { type: "cut" | "crossfade" | "dip"; duration?: number; color?: string };
}

export interface SequenceFile {
  id: string;
  name?: string;
  clips: SequenceClip[];
  audio?: AudioPlacement[];
}

export interface EditFile {
  name?: string;
  sequences: string[];
  audio?: AudioPlacement[];
}

export interface BoardFile {
  id: string;
  name?: string;
  /** Frame IDs in story order. Each one has a file in frames/. */
  frames: string[];
  /** Item IDs. Each one has a file in items/. */
  items?: string[];
}

export interface BoardFrame {
  id: string;
  title?: string;
  /** Position on the board canvas, in board units. */
  x: number;
  y: number;
  /** Width on the board. The height follows the aspect ratio of the project. */
  w?: number;
  /** What happens in the shot. */
  description?: string;
  motion?: string;
  sound?: string;
  /** Duration of the planned shot, in frames. */
  duration?: number;
  /** A still made from layers, drawn by the cograph renderer at frame `frame`. */
  scene?: { background?: Paint; layers: Layer[]; frame?: number };
  /** An image in the asset manifest. */
  image?: string;
  /** The shot made from this frame, after the board is approved. */
  shot?: string;
}

export type BoardItem =
  | { id: string; type: "text"; x: number; y: number; text: string; size?: number; color?: string; w?: number }
  | { id: string; type: "sticky"; x: number; y: number; text: string; color?: string; w?: number; h?: number }
  | { id: string; type: "arrow"; from: Vec2 | string; to: Vec2 | string; color?: string; label?: string };

export interface Board extends BoardFile {
  frameMap: Record<string, BoardFrame>;
  itemMap: Record<string, BoardItem>;
}

export interface AssetEntry {
  /** "sha256:<hex>". */
  hash: string;
  /** A working file is changed by a tool and saved again. A reference file is only read. */
  kind: "working" | "reference";
  size: number;
}

export interface AssetManifest {
  assets: Record<string, AssetEntry>;
}

/** A whole project, read into memory. */
export interface Project {
  project: ProjectFile;
  shots: Record<string, Shot>;
  sound: Record<string, SoundCue>;
  sequences: Record<string, SequenceFile>;
  edit: EditFile | null;
  boards: Record<string, Board>;
  assets: AssetManifest;
  brief: string | null;
  script: string | null;
}

/** What one render makes: a shot, a sequence, the edit, or a still of a board frame. */
export type RenderTarget =
  | { kind: "shot"; id: string }
  | { kind: "sequence"; id: string }
  | { kind: "edit" };

export function targetLabel(t: RenderTarget): string {
  return t.kind === "edit" ? "edit" : `${t.kind}:${t.id}`;
}

export function parseTarget(s: string): RenderTarget | null {
  if (s === "edit") return { kind: "edit" };
  const m = /^(shot|sequence):([A-Za-z0-9_-]+)$/.exec(s);
  if (m) return { kind: m[1] as "shot" | "sequence", id: m[2] };
  if (/^[A-Za-z0-9_-]+$/.test(s)) return { kind: "shot", id: s };
  return null;
}
