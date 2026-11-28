---
name: cograph-format
description: Reference for the cograph project format — shots, layers, keyframes, easing, text, shapes, images, video clips, particles, mattes, sound cues, sequences, the edit, boards and the asset manifest. Read it before you write or change any project JSON file.
---

# The cograph project format

A project is a directory of JSON files. Each entity has its own file, and the file name is its ID (letters, digits, `-` and `_`).

```
cograph.json                       the project: name, width, height, frame rate
brief.md, script.md                text
shots/<shot>/shot.json             a shot
shots/<shot>/layers/<layer>.json   a layer of the shot
sound/<cue>.json                   a sound cue
sequences/<sequence>.json          shots in order, with transitions and sound
edit.json                          the full timeline: sequences in order
boards/<board>/board.json          a board
boards/<board>/frames/<frame>.json a frame of the board
boards/<board>/items/<item>.json   a text, sticky note or arrow on the board
assets.json                        binary files by hash (write it only with `cograph import`)
```

## Units

- **Time** is a frame number at the project rate. `cograph.json` has `"rate": [30, 1]` (30 fps) or `[30000, 1001]` (29.97 fps). Seconds × fps = frames.
- **Space** is pixels of the project frame. (0, 0) is the top left. x goes right, y goes down. A 1920×1080 frame has its centre at [960, 540].
- **Angles** are degrees, clockwise.
- **Scale and opacity** are percent: `[100, 100]` and `100`.
- **Colours** are hex strings: `"#7c87ff"`, or `"#7c87ff80"` with alpha.

## cograph.json

```json
{ "format": 1, "name": "Launch", "width": 1920, "height": 1080, "rate": [30, 1], "loudness": -16 }
```

Width and height must be even. `loudness` is the target for the loudness check, in LUFS.

## shot.json

```json
{
  "id": "title",
  "name": "Title",
  "duration": 120,
  "background": "#0b0b12",
  "layers": ["bg", "ring", "title"],
  "audio": [{ "cue": "whoosh", "at": 0 }, { "cue": "impact", "at": 14, "gain": 0.8 }],
  "board": { "board": "main", "frame": "f1" },
  "description": "One line for people and the reviewer."
}
```

- `layers` lists layer IDs **from back to front**: the first layer is drawn first, so later layers cover it. Each ID needs a file `layers/<id>.json`.
- `background` is a colour or a gradient (see Paint).
- `audio` places sound cues at frames of the shot.

## Layers

Every layer has:

```json
{
  "id": "title",
  "type": "text",
  "in": 10,
  "out": 90,
  "parent": "rig",
  "hidden": false,
  "blend": "normal",
  "transform": {
    "position": [960, 540],
    "anchor": [0, 0],
    "scale": [100, 100],
    "rotation": 0,
    "opacity": 100,
    "wiggle": [{ "prop": "position", "freq": 2, "amp": 8, "seed": 1 }]
  },
  "props": { },
  "effects": [],
  "matte": { "layer": "maskShape", "mode": "alpha" }
}
```

- `in` (default 0) is the first frame where the layer shows; `out` (default the shot duration) is the frame after the last one.
- A shape or text is centred on its own origin. `position` moves that origin. `anchor` is the point, in the layer's own coordinates, that position places and that rotation and scale turn round. Use `[0, 0]` for the centre.
- `parent` makes the layer follow the transform of another layer (not its opacity). A `null` layer is a good parent: it draws nothing.
- `blend`: normal, multiply, screen, overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion, add.
- `wiggle` adds smooth seeded noise: `prop` is position (px), rotation (degrees), scale (percent) or opacity (percent). `freq` is cycles per second.
- `matte`: the layer shows only where the matte layer has pixels (`alpha`) or only where it has none (`alphaInverted`). The matte layer is not drawn by itself.
- `hidden: true` stops the layer from drawing. Parents, matte sources and repeater sources can be hidden.

### Animation: keyframes

Any value marked *animatable* can be a constant or keyframes:

```json
"position": { "keys": [
  { "t": 0, "v": [960, 700], "ease": "easeOutCubic" },
  { "t": 20, "v": [960, 540] }
] }
```

- `t` is the frame. Frames must go up. Before the first key the value is the first key's value; after the last key it is the last key's value.
- `ease` is the curve **from this key to the next key**. The default is `easeInOut`.
- Easing names: `linear`, `hold` (jump at the next key), `easeIn`, `easeOut`, `easeInOut`, `easeInCubic`, `easeOutCubic`, `easeInOutCubic`, `easeInExpo`, `easeOutExpo`, `easeInOutExpo`, `backIn`, `backOut` (overshoot), `backInOut`, `elasticOut`, `bounceOut`, or a cubic bezier `[x1, y1, x2, y2]` such as `[0.16, 1, 0.3, 1]`.
- Numbers, `[x, y]` pairs, colours, point lists and gradients with the same number of stops all interpolate.

Good motion: fast out, slow settle (`easeOutExpo`, `easeOutCubic`, `backOut`); offset related layers by 2 to 6 frames; do not move everything at the same moment.

### Layer types and props

**solid** — fills the frame. `"props": { "color": <paint> }`

**null** — draws nothing; a parent for other layers. No props.

**rect** — `"props": { "size": [w, h], "radius": 12, "fill": <paint>, "stroke": "#fff", "strokeWidth": 4, "trim": [0, 100] }`

**ellipse** — `"props": { "size": [w, h], "fill": ..., "stroke": ..., "strokeWidth": ..., "trim": ... }`

**polygon** — `"props": { "sides": 6, "radius": 120, "innerRadius": 60 }` plus fill and stroke. With `innerRadius` it is a star.

**path** — `"props": { "points": [[-300, 0], [300, 0]], "closed": false, "stroke": "#7c87ff", "strokeWidth": 8, "lineCap": "round" }`. A point with six numbers `[c1x, c1y, c2x, c2y, x, y]` is a cubic curve from the point before it. An open path is never filled.

Shape style props (rect, ellipse, polygon, path): `fill` (paint or `null`), `stroke` (colour or `null`), `strokeWidth`, `trim` (`[start, end]` percent of the outline: animate `[0, 0]` → `[0, 100]` to draw a line on), `lineCap` (butt, round, square), `lineJoin` (miter, round, bevel), `dash` (for example `[20, 10]`). All but `lineCap`, `lineJoin` and `dash` are animatable.

**text**

```json
"props": {
  "text": "Hello\nworld",
  "font": "DejaVu Sans",
  "size": 120,
  "weight": "bold",
  "italic": false,
  "fill": "#ffffff",
  "stroke": null,
  "strokeWidth": 0,
  "align": "center",
  "tracking": 0,
  "lineHeight": 1.2,
  "reveal": { "keys": [{ "t": 0, "v": 0, "ease": "linear" }, { "t": 30, "v": 1 }] },
  "revealStyle": "rise"
}
```

- The text is centred vertically on the origin. `align` is left, center or right of the origin.
- Fonts on the server: "DejaVu Sans", "DejaVu Sans Mono", "DejaVu Serif". A font file in `assets/` (for example `assets/fonts/Inter.ttf`, brought in with `cograph import`) is available by its file name without the extension ("Inter").
- `size`, `fill`, `tracking` (pixels between characters) and `reveal` are animatable.
- `reveal` from 0 to 1 shows the characters one by one. `revealStyle`: `cut` (typewriter), `fade` (each character fades in), `rise` (each character fades in and rises).
- Check that text fits the frame: a 120 px bold DejaVu Sans character is about 75 px wide.

**image** — `"props": { "asset": "assets/images/logo.png", "size": [400, 200], "fit": "contain" }`. The asset must be in `assets.json`. `fit`: fill (stretch), contain, cover. Without `size`, the image draws at its own size.

**video** — a video file in a shot, for example a clip from ComfyUI, a screen recording or stock footage:

```json
"props": { "asset": "assets/video/fox.mp4", "offset": 0, "speed": 1, "size": [1920, 1080], "fit": "cover", "audio": true, "loop": false }
```

- The asset must be a video file (`.mp4`, `.mov`, `.webm`, `.mkv` or `.m4v`) in `assets.json`. Bring it in with `cograph import`.
- The layer shows the video from its `in` frame. `offset` is the frame of the video at `in`, counted at the frame rate of the project. `speed` 2 plays at double speed, 0.5 at half speed.
- A video at another frame rate shows its nearest frame: a 30 fps clip in a 24 fps project plays at its real speed.
- After the last frame, the last frame holds. Set `loop: true` to start the video again. `cograph validate` warns when the layer is longer than the rest of the video.
- `size` and `fit` work as for an image. Without `size`, the video draws at its own size. Put a full-frame clip at the centre: `"transform": { "position": [960, 540] }`.
- The sound of the video goes into the mix of the render. Set `audio: false` to mute it. A speed that is not 1 changes the pitch of the sound. At a crossfade of a sequence, the sound crossfades too.
- To cut a clip, use the `in` and `out` of the layer and its `offset`, or the `in` and `out` of the clip in the sequence.
- Lottie cannot hold a video, so the Lottie export leaves the layer out. OTIO puts the video file on a media track, and an EDL names it in a `SOURCE FILE` comment.

**particles** — seeded and repeatable:

```json
"props": {
  "seed": 7, "rate": 40, "life": 2.5,
  "area": [900, 60], "direction": -90, "spread": 50,
  "speed": 140, "speedVariance": 60, "gravity": 0,
  "size": 6, "sizeVariance": 3,
  "colors": ["#7c87ff", "#ffffff"], "shape": "circle", "fade": true
}
```

`rate` is particles each second, `life` is seconds, `direction` is degrees (0 right, -90 up, 90 down), `spread` is degrees, `gravity` is pixels per second² (positive pulls down), `shape` is circle, square or line.

**repeater** — draws another layer again: `"props": { "source": "dot", "count": 12, "offset": { "position": [0, 0], "rotation": 30, "scale": [100, 100], "opacity": 100 }, "delay": 2 }`. Each copy adds the offset once more and starts `delay` frames later. Hide the source layer or not; a repeater source is never drawn by itself. `count` is animatable.

### Effects

```json
"effects": [
  { "type": "blur", "radius": 6 },
  { "type": "shadow", "color": "#00000099", "blur": 20, "offset": [0, 8] },
  { "type": "glow", "color": "#7c87ff", "radius": 24, "strength": 1.5 }
]
```

All numbers are animatable. Glow adds a blurred copy with additive blend; without `color` it uses the layer's own colours.

### Paint: colours and gradients

A fill, a solid colour or a background is a colour or a gradient:

```json
{ "type": "linear", "from": [0, -200], "to": [0, 200], "stops": [[0, "#1d2040"], [1, "#07070c"]] }
{ "type": "radial", "from": [960, 540], "to": [960, 1400], "stops": [[0, "#1d2040"], [1, "#000000"]] }
```

Gradient points are in the coordinates of the layer (its origin is [0, 0]); for a shot background they are frame pixels.

## Sound cues: sound/<cue>.json

```json
{ "id": "whoosh", "type": "preset", "preset": "whoosh", "duration": 0.6, "pitch": 1, "gain": 0.7 }
{ "id": "music", "type": "asset", "asset": "assets/sound/music.wav", "gain": 0.8 }
{ "id": "chime", "type": "synth", "voices": [
  { "wave": "sine", "notes": [{ "t": 0, "d": 0.3, "f": "E5", "v": 0.8 }, { "t": 0.15, "d": 0.5, "f": "B5" }],
    "env": { "a": 0.005, "d": 0.2, "s": 0.4, "r": 0.4 }, "lowpass": 4000, "gain": 0.5, "pan": 0 } ] }
```

- Presets: `whoosh`, `impact`, `riser`, `click`, `pop`, `pad` (a soft chord), `beat` (120 BPM kick and hat). `duration` is seconds.
- Synth: `wave` is sine, square, saw, triangle or noise. Note `t` and `d` are seconds; `f` is Hz or a note name ("A4", "C#5"); `slide` glides the pitch to another note; `v` is velocity 0–1. `lowpass` and `highpass` are Hz, or `[from, to]` for a sweep over each note.
- Place a cue in a shot, a sequence or the edit with `{ "cue": "<id>", "at": <frame>, "gain": 1 }`.
- The loudness check wants the mix near the project target (default -16 LUFS) with peaks under -1 dBFS.

## Sequences: sequences/<sequence>.json

```json
{
  "id": "main",
  "name": "Launch sting",
  "clips": [
    { "shot": "title" },
    { "shot": "logo", "in": 0, "out": 150, "transition": { "type": "crossfade", "duration": 12 } }
  ],
  "audio": [{ "cue": "music", "at": 0, "gain": 0.6 }]
}
```

- `in` and `out` select frames of the shot. A crossfade overlaps the clip with the one before it. `dip` fades to `color` and back over `duration` frames round the cut.
- The sound of each shot plays in the sequence, plus the sequence's own `audio`.

## The edit: edit.json

```json
{ "name": "Full edit", "sequences": ["main", "endcard"], "audio": [] }
```

## Boards

`boards/<board>/board.json`:

```json
{ "id": "main", "name": "Launch board", "frames": ["f1", "f2"], "items": ["note1", "arrow1"] }
```

`boards/<board>/frames/<frame>.json`: one storyboard frame, drawn by the renderer from a small scene:

```json
{
  "id": "f1", "title": "1. Title", "x": 0, "y": 0, "w": 640, "duration": 120,
  "description": "What happens.", "motion": "How it moves.", "sound": "What we hear.",
  "scene": { "background": "#14152a", "frame": 0, "layers": [
    { "id": "t", "type": "text", "transform": { "position": [960, 540] }, "props": { "text": "cograph", "size": 200, "weight": "bold" } }
  ] },
  "shot": "title"
}
```

- `x`, `y`, `w` place the frame on the board canvas (board units; the height follows the project aspect).
- `scene.layers` are full layer objects (inline, not files). `scene.frame` is the frame to draw, so a keyed scene can show a moment.
- `image` (an asset path) can replace `scene`.
- `shot` names the shot made from this frame.

Items (`boards/<board>/items/<item>.json`):

```json
{ "id": "note1", "type": "sticky", "x": 0, "y": 440, "w": 420, "h": 150, "text": "One accent colour only.", "color": "#f59e0b" }
{ "id": "label", "type": "text", "x": 0, "y": -80, "text": "Act one", "size": 40, "color": "#a3a3a3" }
{ "id": "arrow1", "type": "arrow", "from": "f1", "to": "f2", "label": "crossfade" }
```

An arrow's `from` and `to` are frame IDs or `[x, y]` points.

## The asset manifest: assets.json

```json
{ "assets": { "assets/images/logo.png": { "hash": "sha256:…", "kind": "reference", "size": 20311 } } }
```

Never write this file by hand. `cograph import` adds an entry, and `cograph change` updates the hash of a changed working file. The files themselves are not in git.
