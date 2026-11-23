# Interchange formats for cograph

Status date: 2026-11-23.

## 1. The question

Cograph agents edit scene files and edit files as text. Humans review the rendered video. Git stores the history.
This report answers three questions:

1. Which open formats can move data between motion-graphics, 3D, compositing, editorial, and audio tools?
2. How well does each format work in git? We look at text or binary, diffs, merges, and deterministic serialization.
3. Must cograph use one format, compose several formats, or define its own format that compiles to and from them?

Short answer: define a thin cograph format, and borrow the composition model of OpenUSD.
Keep USD (.usda), OpenTimelineIO (OTIO), MaterialX, and OpenColorIO (OCIO) files as native text where they are already good.
Compile to Lottie, OTIO, FCPXML, DAWproject, and USD at the edges.
Section 5 gives the details.

## 2. What "git-friendly" means here

We score each format from 1 (bad) to 5 (good) on these properties:

- **Text.** Git can show a line diff and do a three-way merge only on text.
- **Locality.** One small edit must change a small number of lines. Large inline arrays (mesh points, keyframe lists on one line) and minified JSON fail this test.
- **Deterministic serialization.** Load-then-save with no edit must give the same bytes. Key order, float format, and IDs must be stable. If a tool reorders data or writes new random IDs on each save, every save gives a large diff and false merge conflicts.
- **Stable identity.** Entities must have names or paths, not array positions. An array index changes when an agent inserts an item, and the merge breaks.
- **Merge semantics.** Some formats can combine edits from several authors without a text merge. USD layers are the best example.
- **Headless tooling.** A CI job or an agent must be able to validate and render the format with no GUI.

## 3. Comparison table

Git score: 5 = text, stable, entity-addressable, and merges well. 1 = opaque binary.

| Format | Domain | Text / binary | Tool support (2026) | Headless tooling | Git score |
| --- | --- | --- | --- | --- | --- |
| OpenUSD `.usda` | 3D scene, layout, animation, lights, cameras | Text (`.usda`); binary (`.usdc`); zip (`.usdz`) | Houdini, Maya, Blender 5, Omniverse, Unreal, Apple RealityKit, many DCCs | `usdcat`, `usddiff`, `usdchecker`, `usdrecord` (Hydra: Storm, Embree, RenderMan) | 4 (`.usda`), 1 (`.usdc`) |
| OpenTimelineIO `.otio` | Editorial timeline | Text (JSON) | Resolve 18.5+ (import and export), Premiere 26 (import and export), Media Composer (export only), Blender VSE add-on | Python and C++ library, `otioconvert`, `otiocat`, `otiotool` | 4 |
| FCPXML 1.13 to 1.15 | Editorial (Final Cut Pro) | Text (XML) | Final Cut Pro, Resolve, Premiere 26.2 export, many tools | OTIO `fcpx_xml` adapter, XSLT, any XML library | 3 |
| CMX3600 EDL | Editorial (one video track) | Text (fixed columns) | All NLEs (non-linear editors) | OTIO `cmx_3600` adapter | 4 (but very low fidelity) |
| AAF | Editorial and audio post | Binary (MS compound file); XML variant is rare | Avid Media Composer, Pro Tools, Resolve, Premiere | `pyaaf2`, OTIO `otio-aaf-adapter` (Oct 2026 update) | 1 |
| OMF | Legacy audio post | Binary | Pro Tools, legacy NLEs | Few | 1 |
| Lottie `.json` | 2D vector animation | Text (JSON), often minified; `.lottie` is zip | AE via Bodymovin or LottieFiles, Figma plugins, web and mobile players, ThorVG, Skia Skottie | `lottie-specs-js` validator, Google `lottie-tools`, Skottie and ThorVG render frames | 3 (pretty-printed), 2 (minified) |
| Rive `.riv` / `.rev` / RML | Interactive 2D/3D vector | `.riv` binary; RML is text (technical preview) | Rive editor; MIT runtimes for web, mobile, game engines | Rive CLI (preview) builds `.riv` from `.rml` | 1 (`.riv`), 4 (RML, early) |
| SVG + SMIL | 2D vector, simple animation | Text (XML) | All browsers; Inkscape; weak in motion tools | Headless Chromium; `resvg` (static only) | 4 |
| glTF 2.0 `.gltf` + `.bin` / `.glb` | 3D delivery, runtime | JSON + binary buffers; `.glb` binary | Blender, three.js, Babylon, Unity, Unreal, Godot | Khronos validator, `gltf-transform`, three.js in headless browser | 2 (animation data is in binary buffers) |
| Alembic `.abc` | Baked geometry cache | Binary (Ogawa) | Houdini, Maya, Blender, C4D, Nuke | `abcls`, `abcecho`, `abcconvert` | 1 |
| MaterialX `.mtlx` | Material and shader graphs | Text (XML) | Maya 2027, 3ds Max, Houdini, USD, Blender (partial) | `MaterialXView`, `MaterialXGenShader`, Python bindings | 4 |
| OpenColorIO `config.ocio` | Color management | Text (YAML) + LUT files | Nearly all VFX and post tools; ACES 2.0 built-in configs in OCIO 2.5 | `ociocheck`, `ocioconvert`, Python | 5 |
| OpenEXR `.exr` | Image / render output | Binary | All VFX and compositing tools | `exrheader`, `exrinfo`, OIIO `oiiotool`, `idiff` | 1 (it is an asset; use LFS) |
| OpenFX (OFX) | Effect plugin API (not a file) | C API | Resolve, Nuke, Vegas, Natron, Flame | Host-dependent | n/a |
| Remotion (TSX) | 2D motion graphics as code | Text (TypeScript/React) | Remotion only | Headless Chromium render, Lambda | 5 (license limits, see 4.6) |
| Motion Canvas / Canvas Commons / Revideo | 2D motion graphics as code | Text (TypeScript generators) | Own editor only | Revideo has a headless render API | 5 (core project is dormant) |
| Theatre.js state | Keyframes for web scenes | Text (JSON state) + code | Own studio UI | Runs in browser | 3 |
| After Effects `.aep` / `.aepx` | Motion graphics | `.aep` binary (RIFX); `.aepx` XML with hex blobs | After Effects | `aerender` (needs licensed install, Windows/macOS) | 1 (`.aep`), 2 (`.aepx`) |
| Blender `.blend` | 3D, 2D (Grease Pencil), VSE | Binary (compressed by default in 5.0) | Blender | `blender -b` (background) with Python | 1 (`.blend`), 5 (Python script as source) |
| Reaper `.rpp` | Audio project (DAW) | Text (nested blocks) | Reaper | `reaper -renderproject`; text parsers | 4 (plugin state is base64) |
| DAWproject | Audio project (DAW) | Zip of `project.xml` + `metadata.xml` + audio | Bitwig, Studio One / Fender Studio Pro, Cubase 14, Nuendo 14, VST Live, n-Track | Java reference library; XML Schema | 3 if stored unzipped, 1 as zip |
| MIDI (SMF) | Note and controller events | Binary (small) | All DAWs | `mido`, many libraries | 2 (textconv to a dump helps) |
| BWF `.wav` | Audio with timecode metadata (`bext`, iXML) | Binary | All audio and video tools | `bwfmetaedit`, `ffprobe`, `sox` | 1 (asset; use LFS) |

## 4. Format notes

### 4.1 OpenUSD

**Status.** The Alliance for OpenUSD (AOUSD) published the OpenUSD Core Specification 1.0 on 2025-12-17. It defines the grammar, the data model, composition, value resolution, and the `.usda`/`.usdc`/`.usdz` formats. AOUSD plans Core Spec 1.1 for 2026 with animation features and compliance tests. Pixar ships releases about every quarter; v26.11.1 is current. Recent releases added Gaussian splats (26.03), backplate schemas with Storm support (26.08), and 10 to 30 percent faster composition (26.11).

**Composition is the main value for cograph.** A USD stage is a stack of layers. Each layer holds "opinions". A stronger layer overrides a weaker layer, prim by prim and attribute by attribute. The arcs are sublayers, references, payloads, inherits, variants, and specializes. This gives a merge model that does not need a text merge:

- Each author or agent writes to its own layer file (`layout.usda`, `anim_agentA.usda`, `lighting.usda`).
- The root layer lists the layers in strength order.
- Two authors who edit the same attribute in different layers do not make a git conflict. The layer order decides the result, and the decision is explicit and reviewable.
- Variant sets let an agent offer alternatives (for example `look = {warm, cool}`) in one file. A human then selects one.

**Git properties.** `.usda` is text, and prims have stable paths (`/World/Logo/Text`). `usdcat` converts `.usdc` to `.usda`, and `usddiff` diffs two stages. Weak points:

- Large arrays (`point3f[] points`, `int[] faceVertexIndices`) go on one line. One vertex edit changes a very long line. Keep heavy geometry in `.usdc` or Alembic payloads in LFS, and keep the text layers small.
- The writer keeps the authored order of prims and properties. The output is stable for one input, but two tools can write the same data in a different order. Cograph must run one canonical writer (`usdcat` from a pinned USD version) as a formatter.
- USD has little 2D motion-graphics semantics. It has no text layout with tracking, no shape layers, no masks or track mattes, no blend modes, and no effect stack.

**Headless render.** `usdrecord` renders frames from a stage through Hydra with a selectable renderer (`--renderer`), camera, frame range, and image width. On a Linux server with no display, Storm needs a working OpenGL context (EGL, or Mesa for software), and users report Qt/GLX failures. Test the CI image early, or use a CPU Hydra delegate (Embree, or a production delegate such as Cycles, Karma, or RenderMan).

### 4.2 OpenTimelineIO

OTIO is an Academy Software Foundation (ASWF) project. Version 0.18 (Nov 2025) added `Clip.2` with several media references per clip, an effect `enabled` flag, a color type, and schema downgrade for older readers. The `.otio` file is JSON. Each object carries `OTIO_SCHEMA` with a name and a version, so a reader can upgrade old data object by object.

Adapters now live in separate packages (`OpenTimelineIO-Plugins`): AAF, FCP 7 XML, FCPXML, CMX3600 EDL, ALE, and others. Native support in 2026:

- DaVinci Resolve 18.5+ imports and exports OTIO (free and Studio).
- Premiere Pro 26.0 imports and exports OTIO; 26.2 added FCP XML and OTIO export of sequences.
- Avid Media Composer exports OTIO but does not import it.
- Blender has an OTIO add-on for the Video Sequence Editor.

**Git properties.** The JSON output is stable for one library version. It is verbose: every time is an object `{"OTIO_SCHEMA": "RationalTime.1", "rate": 24.0, "value": 100.0}`. Clips are array items in a track, so an insert in a track shifts later items. Text merges usually work, but conflicts are noisy. OTIO is the correct editorial target. It is not a good hand-edit source for agents.

### 4.3 AAF, OMF, FCPXML, EDL

- **AAF** is a binary structured-storage format from the Advanced Media Workflow Association (AMWA). It is the de facto format between Avid, Pro Tools, and Resolve for editorial and audio turnover. Use it only as an export target, through `otio-aaf-adapter` (built on `pyaaf2`). Git score 1.
- **OMF** is the legacy predecessor of AAF for audio. Support it only on request.
- **FCPXML** is a versioned XML format. Final Cut Pro 11 writes 1.13, and later builds write 1.15 by default. It uses rational time (`1001/30000s`), and assets have IDs. It is diffable, but Final Cut Pro rewrites IDs and ordering on export, so round trips make large diffs.
- **CMX3600 EDL** is plain text with one event per line. It diffs well, but it holds only one video track, cuts, simple transitions, and reel names. Use it as a fallback export.

### 4.4 Lottie

The Lottie Animation Community (LAC, a Linux Foundation Joint Development Foundation project) published Lottie spec 1.0 in September 2024 and 1.0.1 in April 2025. Version 1.1 is in progress, with topics such as compatibility profiles, layer effects, and metadata. The spec includes a JSON Schema. `lottie-specs-js` and Google `lottie-tools` validate files against it.

**Git properties.** Lottie is JSON, but it was designed for players, not for authors:

- Keys are short codes (`ks`, `ip`, `op`, `ty`).
- Layers and shapes are array items with integer `ind` values.
- Exporters usually minify the output.

Pretty-print with sorted keys gives usable diffs, but the content is hard for an agent to edit. Use Lottie as a 2D vector **compile target** and a delivery format. Skottie (Skia) and ThorVG can render Lottie frames headless.

### 4.5 Rive

The `.riv` runtime file is binary (LEB128-encoded objects). The runtime and the format are MIT-licensed. The editor file (`.rev`) is proprietary. In 2026, Rive released the Rive CLI and **RML** (Rive Markup Language) as a technical preview. RML is a plain-text form of a Rive file that agents can read, write, and diff. The CLI compiles `.rml` to `.riv`. This is the nearest product to the cograph idea for interactive 2D. It is early and vendor-controlled. Watch it, and add it as an optional target later.

### 4.6 Code-first tools: Remotion, Motion Canvas, Theatre.js

- **Remotion** describes video as React components. The source is TypeScript, so git support is excellent. It renders in headless Chromium. The license is not open source for companies. The v5 terms (not yet in effect; v4.0.5xx is current) count contractors in team size, require a license key in render APIs, and require telemetry for company licenses.
- **Motion Canvas** describes animation as TypeScript generator functions. The core project has been dormant since the 3.17.2 release (Dec 2024). Development continues in two MIT forks: Canvas Commons (0.4.0, Sep 2026) and Revideo (0.11.0, Jul 2026; Revideo has a headless render API).
- **Theatre.js** stores keyframes as a JSON state file next to code. Version 1.0 is in development in a private repository. Its future as open source is not clear.

**Lesson for cograph.** Code is the most git-friendly source format, but code is not an interchange format. A TypeScript scene cannot go to After Effects, Resolve, or Blender. Code also hides data from static analysis: a reviewer or a merge tool cannot see "the logo moves 20 px" without running the code. A declarative data format with an optional expression or script field keeps both benefits.

### 4.7 After Effects and Blender

- **After Effects `.aep`** is binary RIFX. After Effects can also save `.aepx` (XML), but `.aepx` keeps much state as hex blobs and is not stable across saves. ExtendScript gives full scripted access to the project. `aerender` renders headless on licensed Windows or macOS machines. Bodymovin and LottieFiles export to Lottie, and third-party tools such as `bodymovin-mcp` drive that export from scripts. Treat AE as an optional **import source and render backend**, not as storage.
- **Blender `.blend`** is a binary memory dump. Blender 5.0 (Nov 2025) compresses it by default and changed the block header format. The git-friendly path is a Python script as source. The script builds the scene from data and calls `blender -b`, which renders with no GUI. Blender 5.x imports and exports USD well, now with skeletons, blend shapes, NURBS curves, and color space conversion. Blender is a good headless 3D render backend for cograph USD layers.

### 4.8 3D and pipeline standards

- **glTF 2.0** is the 3D delivery format for web and real-time. `KHR_animation_pointer` (ratified) animates any property through a JSON pointer. Khronos submitted `KHR_interactivity` for ratification in July 2026. Animation samples are in binary buffers, so diffs show only accessor metadata. Use glTF as an export target for web delivery, not as source.
- **Alembic** (1.8.12, July 2026) is a binary cache for baked geometry. It is stable and maintained, and USD increasingly replaces it as a container. Keep `.abc` files in LFS and reference them as USD payloads.
- **MaterialX** (1.39.5, May 2026) is an XML node-graph format for materials. It includes OpenPBR Surface, which is the default shader in Maya 2026+ and 3ds Max 2026. It is text with named nodes, so it diffs well. USD references `.mtlx` directly.
- **OpenColorIO** 2.5 is the CY2026 VFX Reference Platform version and ships built-in ACES 2.0 configs. `config.ocio` is YAML. Cograph must pin one OCIO config per project and record the working, display, and view color spaces in the project file. Otherwise, two render machines can make different pixels from the same source.
- **OpenEXR** (3.4.x in the 2026 platform; 3.5 is out) is the standard for linear HDR render output. It is an asset format. Store it in LFS or object storage, and compare images with `idiff` or with a perceptual metric, not with git diff.
- **OpenFX** (1.5.x) is a C plugin API, not a file format. It matters because an effect that a cograph file names as an OFX plugin ID can run in Resolve, Nuke, Natron, or Vegas. Effect parameters are host-specific, so cograph must define its own effect vocabulary and map it to OFX, AE effects, and shader code.

### 4.9 Audio

- **Reaper `.rpp`** is plain text: nested `<BLOCK ... >` sections. People keep Reaper sessions in git and merge them by hand with good results. Plugin state is base64 in the file, so plugin edits diff badly. Reaper renders headless from the command line. It is the best audio format for git, but only Reaper reads it.
- **DAWproject** is an open format from Bitwig and PreSonus (2023, MIT-licensed schema and reference library). It is a zip with `project.xml`, `metadata.xml`, and audio files. It holds tracks, channels, clips, notes, automation, and plugin state. In 2026, Bitwig, Studio One / Fender Studio Pro 8, Cubase 14, Nuendo 14, VST Live, Cubasis, and n-Track support it. Logic, Ableton Live, Pro Tools, and FL Studio do not. Store the XML unzipped in git and build the zip on export. This makes DAWproject the best open audio **interchange target**.
- **AAF / OMF** remain the only route into Pro Tools for audio post turnover. Export them through OTIO adapters.
- **MIDI** Standard MIDI Files are small binary files. Configure a git `textconv` driver that dumps events as text, so `git diff` shows note changes.
- **BWF** (Broadcast Wave) is WAV with a `bext` chunk (time reference, origination) and often iXML. It is the correct format for audio stems and for sync to picture. It is an asset; store it in LFS.

## 5. Adopt one format, compose several, or define our own?

### 5.1 Option A: adopt USD for everything

Advantages:

- An open, formally specified format (Core Spec 1.0) with ASWF-grade tools.
- Layer composition gives per-author merges with no text conflicts.
- A headless render path exists (`usdrecord`, Hydra delegates).
- Custom schemas can add 2D concepts.

Problems:

- USD has no 2D motion-graphics vocabulary. Cograph would need custom schemas for text, shapes, masks, mattes, blend modes, effects, and easings. No other tool would read these schemas, so the interchange benefit goes away for the 2D part, which is the core of motion graphics.
- USD has no editorial model (tracks, transitions, source ranges) and no audio model beyond simple spatial audio prims.
- `.usda` syntax is complex for agents (typed attributes, `timeSamples`, metadata blocks), and large arrays make long lines.

USD is correct for 3D. It is not sufficient alone.

### 5.2 Option B: compose existing formats with no cograph layer

Store `.usda` for 3D, `.otio` for editorial, Lottie for 2D, and DAWproject XML for audio, side by side. This fails because:

- No format can reference objects in another format at frame accuracy. For example, "this Lottie layer starts at the OTIO marker `hit_2`" has no representation.
- Lottie and OTIO serializations are not agent-friendly and are not merge-friendly (array positions, short keys, verbose time objects).
- The result has four identity schemes, four time models, and four validators.

### 5.3 Option C: a thin cograph format that compiles to and from the standards (recommended)

Define a small, strict source format that owns identity, time, and composition. Borrow semantics from the standards; do not invent them:

- composition and override rules from USD,
- the time model (rational time, source and target ranges) from OTIO,
- the 2D vocabulary (layers, shapes, transforms, easing) from the Lottie spec,
- the audio model (tracks, clips, automation) from DAWproject.

Then compile it to each standard. Where a standard is already a good text source, embed that standard as is. Do not wrap `.usda`, `.mtlx`, or `config.ocio`.

The risks of an own format are real: maintenance cost, lossy conversion, and a "standard number 15" problem. Three rules limit them:

1. Cograph does not compete as an interchange format. It is a **source format**, the way TypeScript is a source for JavaScript. Interchange always goes through standard exports.
2. Every cograph concept must map to at least one standard. If a concept has no target, it goes in an `ext.*` namespace, and exporters can drop it with a warning.
3. Importers must exist for the formats that people already have (Lottie, OTIO, FCPXML, `.usda`). Agents can then start from existing work.

## 6. Recommendation: the cograph project format

### 6.1 Layout

```
project.cograph.toml            # name, fps, resolution, color config, layer order
color/config.ocio               # pinned OCIO config (ACES 2.0 or sRGB studio)
comps/<comp-id>/comp.json       # composition: size, duration, background
comps/<comp-id>/layers/<layer-id>.json   # one file per layer
comps/<comp-id>/overrides/<author>.json  # USD-style override layers
timeline/edit.json              # editorial: tracks and clips that reference comps and media
audio/<track-id>.json           # audio tracks, clips, automation
scenes/<scene>.usda             # 3D, native USD layers (small, text)
materials/<name>.mtlx           # native MaterialX
assets.lock.json                # content hash -> path, size, media info
assets/                         # binary media in git LFS or object storage
```

### 6.2 Serialization rules

Enforce these rules with one formatter (`cograph fmt`) in a pre-commit hook and in CI. Reject a commit if `cograph fmt --check` fails.

- **One entity per file.** A layer, a clip, a track, or a material each has its own file. Two agents that edit different layers never touch the same file.
- **Stable IDs.** The file name is the ID, for example a slug plus a short random suffix (`logo-3fk2`). Never use array positions for identity. Store order as an explicit `order` list in the parent file, or as fractional index keys. With fractional keys, two concurrent inserts do not conflict.
- **Canonical JSON** (RFC 8785 JSON Canonicalization Scheme for key order and numbers), pretty-printed with two-space indent. Write one keyframe per line. Never minify. JSON is the safest choice for agents, schemas, and tools. TOML is acceptable only for the small project manifest.
- **Rational time.** Store times as integer frames at the project rate, or as `"1001/30000"` strings. Do not store floats for time.
- **Fixed float format.** Use the shortest round-trip form, with no trailing zeros, no `-0`, and a fixed precision per unit (for example 4 decimals for pixels and 6 for normalized values).
- **No derived data.** Do not store bounding boxes, caches, thumbnails, or editor UI state in source files. Put them in `.cograph/cache/` and add it to `.gitignore`.
- **Schema version per file** (`"schema": "cograph.layer/1"`), as OTIO does, so an old file can upgrade one object at a time.

### 6.3 Binary assets

- Each media reference uses a content hash: `"src": "sha256:9f2c..."`. `assets.lock.json` maps the hash to a path and to probe data (duration, rate, color space).
- Store the bytes in git LFS, or in a content-addressed object store with LFS as the transport.
- Add git `textconv` drivers for `.usdc` (`usdcat`), `.mid` (an event dump), `.exr` (`exrheader`), and `.wav` (`ffprobe`). Then `git diff` shows changes in metadata.

### 6.4 Merge model

- **Different files:** git merges them with no conflict. This is the usual case with one entity per file.
- **Same property, different authors:** each author writes an override file (`overrides/<author>.json`) with USD-style "opinions". The manifest lists the order of strength. A human resolves the decision in review, when one override moves into the base layer. This is the cograph version of USD sublayers.
- **3D:** use real USD sublayers, with one `.usda` file per author or per department.
- **Same file, same lines:** a custom git merge driver (`cograph merge`) parses both sides and merges per key. It reports a conflict only when the same key has two different values.

### 6.5 Compile targets

| Cograph part | Primary target | Secondary targets | Import from |
| --- | --- | --- | --- |
| 2D comps (shapes, text, images, transforms, easing) | Lottie 1.0.1 (validated with the LAC schema) | SVG for still frames; RML/Rive when it is stable; AE through ExtendScript | Lottie, SVG, AE through Bodymovin JSON |
| 3D scenes | USD (flattened `.usdc` or `.usdz` for delivery) | glTF 2.0 with `KHR_animation_pointer` for web | `.usda`, `.usdc`, glTF |
| Materials | MaterialX / OpenPBR (native) | glTF PBR | `.mtlx` |
| Editorial | OTIO | FCPXML, AAF, and EDL through OTIO adapters | OTIO, FCPXML |
| Audio | DAWproject | Reaper `.rpp`; AAF for Pro Tools; BWF stems | DAWproject, `.rpp` |
| Color | OCIO config + ACES 2.0 views | Resolve and Nuke through OCIO | `config.ocio` |
| Final frames | EXR (linear) and ProRes/H.264/H.265 review video | PNG sequence | n/a |

### 6.6 Render path for review

Do not let review depend on one vendor renderer:

1. The cograph compiler produces Lottie (2D), USD (3D), and OTIO (edit).
2. A headless 2D renderer (Skottie or ThorVG) renders the 2D parts. Blender `-b` or `usdrecord` with a pinned Hydra delegate renders the 3D parts.
3. A compositor step (OCIO-managed, for example OpenImageIO, or Blender's compositor in background mode) merges the passes. It follows the OTIO timeline.
4. CI writes a review video and a per-frame image hash. A human reviews the video. The image hash lets CI find renders that changed when nobody expected a change.

Pin the render toolchain versions in the project manifest. Changes in a renderer change pixels, and the review process must show that the change came from the tool and not from the edit.

### 6.7 First steps

1. Write JSON Schemas for `layer`, `comp`, `clip`, `track`, and `asset`. Base the 2D vocabulary on the Lottie 1.0.1 schema and the time vocabulary on OTIO.
2. Build `cograph fmt`, `cograph validate`, and the Lottie and OTIO exporters first. These give a full 2D motion-graphics loop.
3. Add USD sublayer support and a Blender headless render backend.
4. Add DAWproject export and BWF stem output.
5. Add importers (Lottie, OTIO, FCPXML), so agents can start from existing material.

## 7. Sources

OpenUSD and 3D:

- [AOUSD Core Specification 1.0 announcement](https://aousd.org/news/core-spec-announcement/)
- [AOUSD blog: Core Spec 1.0](https://aousd.org/blog/foundations-of-open-3d-development-introducing-aousd-core-specification-1-0/)
- [CG Channel: AOUSD releases the first OpenUSD Core Specification](https://www.cgchannel.com/2025/12/aousd-releases-the-first-openusd-core-specification/)
- [Linux Foundation: AOUSD milestones after Core Spec 1.0 (Mar 2026)](https://www.linuxfoundation.org/press/aousd_prmarch2026)
- [Announcing OpenUSD v26.11](https://aousd.org/blog/announcing-openusd-v26-11-key-features-and-improvements/)
- [OpenUSD v26.11.1 release](https://forum.aousd.org/t/openusd-v26-11-1-has-been-released/3063)
- [Announcing OpenUSD v26.08](https://aousd.org/blog/announcing-openusd-v26-08-key-features-and-improvements/)
- [OpenUSD v26.03 (Digital Production)](https://digitalproduction.com/2026/03/26/openusd-v26-03-gets-the-splats/)
- [USD toolset: usdrecord, usdcat, usddiff](https://openusd.org/release/toolset.html)
- [OpenUSD issue 1926: headless render](https://github.com/PixarAnimationStudios/OpenUSD/issues/1926)
- [KHR_animation_pointer](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_animation_pointer/README.md)
- [Khronos: KHR_interactivity submitted for ratification](https://www.khronos.org/news/press/gltf-interactivity-extension-submitted-for-ratification)
- [Alembic releases](https://github.com/alembic/alembic/releases)
- [MaterialX releases](https://github.com/AcademySoftwareFoundation/MaterialX/releases)
- [MaterialX third-party support](https://materialx.org/ThirdPartySupport.html)
- [OCIO 2.5 release notes](https://opencolorio.readthedocs.io/en/latest/releases/ocio_2_5.html)
- [VFX Reference Platform](https://vfxplatform.com/)
- [OpenEXR news](https://openexr.com/en/latest/news.html)
- [ASWF docker changelog (OpenFX, OpenEXR versions)](https://github.com/AcademySoftwareFoundation/aswf-docker/blob/main/CHANGELOG.md)
- [Blender 5.0 release notes](https://www.blender.org/download/releases/5-0/)
- [CG Channel: Blender 5.0 key features](https://www.cgchannel.com/2025/11/blender-5-0-is-out-check-out-its-5-key-features/)

Editorial:

- [OpenTimelineIO releases](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/releases)
- [OTIO file format specification](https://opentimelineio.readthedocs.io/en/stable/tutorials/otio-file-format-specification.html)
- [OTIO schema versions](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/main/docs/tutorials/versioning-schemas.md)
- [OTIO adapters](https://opentimelineio.readthedocs.io/en/latest/tutorials/adapters.html)
- [OpenTimelineIO GitHub organization (adapter repositories)](https://github.com/OpenTimelineIO)
- [otio-aaf-adapter on PyPI](https://pypi.org/project/otio-aaf-adapter/1.0.0/)
- [Adobe: OTIO import and export released](https://community.adobe.com/announcements-732/now-released-otio-import-and-export-311699)
- [Avid Media Composer 2024.6: OTIO export](https://resources.avid.com/SupportFiles/attach/WhatsNew_MediaComposer_v24.6.pdf)
- [Blender Studio: OpenTimelineIO in Blender](https://studio.blender.org/blog/opentimelineio-in-blender/)
- [Tools and projects that use OTIO](https://github-wiki-see.page/m/AcademySoftwareFoundation/OpenTimelineIO/wiki/Tools-and-Projects-Using-OpenTimelineIO)
- [Final Cut Pro release notes (FCPXML versions)](https://support.apple.com/en-us/102825)
- [FCP Cafe news](https://fcp.cafe/)

2D and motion graphics:

- [Linux Foundation: Lottie v1.0 specification](https://www.linuxfoundation.org/press/lottie-animation-community-announces-lottie-v1.0-specification)
- [Lottie 1.0.1 announcement](https://lottie.github.io/news/announcing-lottie-specification-1.0.1/)
- [Lottie spec: format](https://lottie.github.io/lottie-spec/dev/specs/format/)
- [lottie-specs-js validator](https://github.com/lottie/lottie-specs-js)
- [Google lottie-tools](https://github.com/google/lottie-tools)
- [Rive runtime format](https://help.rive.app/runtimes/advanced_topics/format)
- [rive-runtime (MIT)](https://github.com/rive-app/rive-runtime)
- [Rive: CLI and RML announcement](https://x.com/rive_app/status/2098199121777832119)
- [Remotion v5 terms](https://www.remotion.dev/docs/license/terms)
- [Remotion v5 migration](https://www.remotion.dev/docs/5-0-migration)
- [Motion Canvas status (Metavert)](https://metavert.io/motion-canvas)
- [Theatre.js repository](https://github.com/theatre-js/theatre)
- [Bodymovin / lottie-web](https://github.com/airbnb/lottie-web)
- [bodymovin-mcp](https://github.com/KnowAh-Noah/bodymovin-mcp)

Audio:

- [Bitwig: DAWproject announcement](https://www.bitwig.com/stories/bitwig-and-presonus-are-making-it-easy-to-share-projects-between-programs-271/)
- [Bitwig: transfer projects to other DAWs](https://www.bitwig.com/stories/transferring-projects-between-bitwig-studio-and-other-daws-333/)
- [DAWproject support in Logic and Ableton (2026)](https://doseedo.com/guides/dawproject-logic-ableton)
- [Production Expert: DAWproject](https://www.production-expert.com/production-expert-1/dawproject-is-it-the-fix-weve-been-waiting-for)
- [Trond Lossius: Reaper projects in git](https://trondlossius.no/articles/2014-10-14-versioning-reaper-projects-using-git.html)
- [What is an RPP file](https://doseedo.com/guides/what-is-an-rpp-file)

Some 2026 version facts come from secondary sources (news sites and guides). Confirm them against vendor release notes before you make a decision that depends on one version.
