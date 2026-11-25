# Headless motion-graphics tools and a default skill set for cograph

Status: research note, 2026-11-23.

The facts about each tool are still current. The skill model of sections 4 and 5 (`cograph.toml`,
a Claude Code plugin) is not. [creative-tool-control.md](creative-tool-control.md) section 4
replaces it.

Scope: cograph runs many Claude agents in parallel. Each agent works in its own git worktree on a
motion-graphics project and renders output without a GUI for human review. This note answers
four questions for each tool:

1. Can the tool render from a command line, and does it give a useful exit code?
2. Which scripting API and language does it have?
3. Does it run on Linux, and what do the licenses permit for parallel or headless use?
4. Can an agent read and edit the scene as text, and is there a Model Context Protocol (MCP)
   server or other AI integration?

Section 4 proposes a default set of Claude Code skills. Section 5 tells a user how to add a
skill to one project.

A note on sources: many 2026 facts come from vendor pages, but some come from secondary sites
(MCP directories, render-farm blogs). Section 6 lists all sources. Treat a claim with only a
secondary source as "check before you depend on it".

## 1. Summary table

Headless tier:

- **A** — fully headless on Linux, no seat limit that blocks parallel agents.
- **B** — headless, but Windows/macOS only, or a license limits the number of parallel renders.
- **C** — needs a running GUI application or a human.

| Tool | Headless entry point | Script API | Linux | Scene as text | MCP / AI | Tier |
| --- | --- | --- | --- | --- | --- | --- |
| After Effects | `aerender` | ExtendScript (ES3); UXP in beta | No (Wine only) | `.aepx` XML (partial); JSX | Many community MCPs (CEP bridge) | B |
| Blender | `blender -b -P` | Python `bpy` | Yes | Python script that builds the scene | Official Blender Lab MCP; `mcp-for-blender` | A |
| Maya | `mayapy`, `Render` | Python, MEL | Yes | `.ma` ASCII | Community MCPs (commandPort) | B |
| Cinema 4D | `Commandline`, `c4dpy` | Python | Commandline/Team Render client only | No (`.c4d` binary) | Built-in MCP in 2026.4+ (Win/mac) | B |
| Redshift | `redshiftCmdLine` (`.rs` proxies) | via host DCC | Yes | No | via host | B |
| Houdini | `hython`, `hbatch`, `husk`, PDG | Python `hou`, VEX | Yes | `.usda`; Python; HDA expand | Community MCPs; none official | B (A for USD+husk with a Karma license) |
| Nuke | `nuke -x`, `nuke -t` | Python, TCL | Yes | `.nk` TCL text | Community MCPs | B |
| Premiere Pro | none | UXP (GA), ExtendScript | No | `.prproj` gzip XML | Community MCPs | C |
| DaVinci Resolve | Studio `-nogui` (needs app) | Python, Lua | Yes (Studio) | No (database) | Native MCP in Studio 21.1 | C/B |
| Avid Media Composer | none | MC API/SDK | No | AAF/OTIO/ALE/EDL | Community MCP (read-only) | C |
| Final Cut Pro | none | none (FCPXML I/O) | No | FCPXML | `fcp-mcp-server` | C |
| Natron | `NatronRenderer` | Python | Yes | `.ntp` XML | none known | A |
| Unreal Engine | `UnrealEditor-Cmd` + Movie Render Queue | Python, Blueprint | Yes (needs GPU) | No (binary `.uasset`) | Official experimental MCP (5.8) | A/B |
| Remotion | `npx remotion render` | TypeScript/React | Yes | Yes (code) | Official Agent Skills | A (license at 4+ people) |
| Motion Canvas | (Vite + browser) | TypeScript | Yes | Yes (code) | none | A, but dormant |
| Revideo | `renderVideo()` / CLI | TypeScript | Yes | Yes (code) | none | A |
| Manim | `manim` CLI | Python | Yes | Yes (code) | community skills | A |
| Theatre.js | none (browser capture) | TypeScript | Yes | state JSON | none | A (with Puppeteer) |
| Lottie | skottie, rlottie, lottie-web+Puppeteer | JSON | Yes | Yes (JSON) | none | A |
| Rive | Rive CLI | text project + runtime | Yes | Yes (Rive CLI text project) | Rive CLI is agent-first | A (check limits) |
| ffmpeg / MLT / GStreamer | `ffmpeg`, `melt`, `ges-launch-1.0` | CLI, filtergraph, XML | Yes | Yes | n/a | A |
| Ableton Live | none | Remote Scripts, Max for Live | No | `.als` gzip XML | Community MCPs | C |
| Pro Tools | none (PTSL needs app) | PTSL gRPC | No | No | Community MCPs | C |
| Audacity | none (3.x pipe needs app) | mod-script-pipe (3.x only) | Yes | No | Community MCP (3.x) | C |
| REAPER | `reaper -renderproject` | ReaScript (Lua, EEL2, Python) | Yes | `.rpp` text | Community MCPs | A (honor license) |
| SoX, Csound, SuperCollider | CLI / NRT mode | CLI, Csound, sclang | Yes | Yes | n/a | A |
| DAWproject | file format only | XML | n/a | Yes | n/a | n/a |

## 2. Video, compositing and 3D tools

### After Effects

- **Headless:** `aerender` (`aerender.exe` on Windows, `aerender` in the app folder on macOS).
  Key flags: `-project`, `-comp` or `-rqindex`, `-output`, `-RStemplate`, `-OMtemplate`, `-s`/`-e`
  (frame range), `-mp` (multi-frame), `-reuse`, `-continueOnMissingFootage`. Without `-reuse`,
  each call starts a new After Effects (AE) instance and quits it at the end.
- **Exit codes:** `aerender` returns 0 or non-zero, but it does not report all failures.
  Parse the log for `ERROR` and check that the output file exists.
- **License:** Adobe allows render-only nodes. A file named `ae_render_only_node.txt` in the
  user Documents folder puts AE in render-only mode with no Creative Cloud sign-in. nexrender
  writes this file by default (`addLicense`). Many parallel instances on one host fail with a
  "multiple instance" error. Use separate user accounts or `-reuse` with one queue per host.
- **Script API:** ExtendScript (ES3 JavaScript). ExtendScript is not affected by the CEP-to-UXP
  move. UXP for AE is in public beta from AE Beta 27.1 (UXP 9.4). AE stops accepting new
  CEP panels in December 2028. CEP leaves all flagship apps from December 2029.
- **Linux:** not supported. The NuxFX project runs AE 2024 and 2026 under Wine. Do not use that
  for production renders.
- **Scene as text:** `.aep` is binary. `.aepx` is XML but most of the data is opaque binary
  blobs. The practical method is: the agent writes a JSX script that builds or patches the
  comp, and the repo stores the script. nexrender gives a JSON job format (template + asset
  swaps + actions) that is easy to diff.
- **MCP:** several community servers (LiamcKerr, a-y-ibrahim, After-Effects-mcp-pro). All need
  a running AE with a CEP bridge panel. None of them is headless.
- **Gotchas:** modal dialogs block `aerender`. Missing fonts or effects fail silently.
  The `-mp` flag is a no-op in recent versions. AE 2026 is version 26.5 (September 2026).

### Blender

- **Headless:** `blender -b scene.blend -P build.py -o //renders/frame_#### -F PNG -a`, or
  `-f N` for one frame. Add `--python-exit-code 1` so that a Python exception gives a
  non-zero exit. Without it, Blender exits 0 after a script error.
- **API:** Python `bpy`. A script can build the full scene from nothing.
- **Linux and license:** first-class on Linux. GPL. No seat limit, so this is the best
  general 3D tool for cograph.
- **Scene as text:** `.blend` is binary. Keep a `build.py` that makes the scene, and treat the
  `.blend` as a build artifact. To inspect a `.blend`, run a script that dumps objects,
  materials, and keyframes to JSON.
- **MCP:** the Blender Foundation released an official experimental MCP server under Blender
  Lab (v1.0.3, September 2026, Blender 5.1+). It runs code, summarizes data-blocks, searches
  the API reference, and takes screenshots. The community `blender-mcp` (now `mcp-for-blender`)
  has about 28k GitHub stars. Both talk to a running Blender through a socket add-on. For
  cograph, use `blender -b` directly and keep MCP for interactive sessions.
- **Gotchas:** Cycles renders on CPU anywhere. EEVEE needs a GPU context, so a Linux host
  without a GPU must use Cycles or software GL. Pin the Blender version per project, because
  `bpy` changes between versions.

### Maya

- **Headless:** `mayapy` with `maya.standalone.initialize()`, and `Render -r arnold scene.ma`.
- **Linux and license:** supported. Autodesk says every farm node needs a license.
  Arnold renders in batch with a watermark when no Arnold license is present. Autodesk reports
  that Maya 2027 can exit with status 255 on a headless Linux node before the license check.
  `mayapy` + `maya.standalone` still works.
- **Scene as text:** `.ma` (Maya ASCII) is MEL text. An agent can read it and diff it.
- **MCP:** community servers (GG_MayaMCP, maya-mcp) that use `commandPort`, so they need a GUI.

### Cinema 4D and Redshift

- **Headless:** `Commandline` (`Commandline.exe -render scene.c4d -frame 0 100 -oimage ...`)
  and `c4dpy` (a Python interpreter with the C4D modules).
- **License:** each C4D or Maxon One license includes 5 Team Render clients and 1 Team Render
  server. Commandline needs its own license type. Teams licenses include 2 Commandline
  licenses per seat. Without one, Commandline takes a GUI license.
- **Linux:** Team Render client and Commandline have Linux builds. The GUI does not.
- **Scene as text:** no. `.c4d` is binary. Keep a `c4dpy` build script.
- **MCP:** Maxon ships a built-in MCP server in Cinema 4D 2026.4+ (Windows/macOS). It has
  access tokens, permissions, and audit logs. Community servers also exist.
- **Redshift:** `redshiftCmdLine` renders `.rs` proxy files (one file per frame, with camera,
  settings, AOVs). It runs on Linux. One license covers one machine. Redshift CPU is included
  with Team Render client and Commandline. A host DCC (Maya, C4D, Houdini) must export the
  `.rs` files first.

### Houdini (most relevant 3D tool for cograph)

- **Headless:** `hython` (Python with `hou`), `hbatch` (HScript), `husk` (renders a USD stage
  with Karma), and PDG/TOPs. To cook a TOP network without a GUI, call
  `hou.node('/tasks/topnet1').cookWorkItems(block=True)` in `hython`.
- **Why PDG matters:** PDG is a task graph with dependencies, caches, and work items. It
  already does wedges (parameter variations), which is what a reviewer wants: "render these
  five variants". An agent can make a wedge TOP and get a contact sheet.
- **Linux:** first-class.
- **License:** any `hython`/`hbatch` session takes a license. Houdini Engine is the license
  type for batch work. Houdini Indie costs about $299/year with a maximum of 3 licenses and
  3 Engine Indie licenses per studio, so a maximum of 3 parallel batch jobs. Core/FX studios
  buy Engine and Karma render licenses. Apprentice output is non-commercial and watermarked.
  This is the main limit for parallel agents. cograph needs a license lease (see Section 4).
- **Scene as text:** `.hip` is a cpio archive of node files. `hexpand` turns it into a folder of
  text files and `hcollapse` makes it again. USD `.usda` is plain text and ideal for agents.
  HDAs expand with `hotl -x`.
- **MCP:** no official SideFX MCP. Community servers: fxhoudinimcp (166 tools, can start a
  headless `hython`), JTCHE/houdini-mcp, NodeArchitect, houdini-mcp-server on PyPI.

### Nuke and Natron

- **Nuke:** `nuke -x script.nk -F 1-100` renders all Write nodes. `nuke -t script.py` runs
  Python with no GUI. Both use a `nuke_r` render license by default. The `-xi`/`-ti` forms use
  an interactive license instead. Linux is supported. `.nk` is TCL text, so an agent can read,
  edit, and diff it directly. This is the best "scene as text" format among commercial tools.
  Community MCP: `nuke-mcp` (57 tools). Gotcha: Nuke Non-commercial and Nuke Indie restrict
  command-line rendering and Python. Check the edition before you plan on it.
- **Natron:** open source (GPL), `NatronRenderer` for headless render, Python scripting, `.ntp`
  XML project. Active forks publish Natron 2.6 builds for Linux and Windows (October–November
  2026), and NatronGitHub has a 2.6.0 release tracking issue. Tier A, but feature depth is
  below Nuke.

### Editors: Premiere Pro, DaVinci Resolve, Avid, Final Cut Pro

- **Premiere Pro:** no headless render. UXP plugins are GA (25.6+). CEP stops accepting new
  submissions in December 2027. ExtendScript still works. Community MCPs (premiere-pro-mcp,
  PremiereProMCP) need a running Premiere. `.prproj` is gzipped XML; it is readable but not
  safe to edit by hand. Use Adobe Media Encoder watch folders for semi-automatic export.
- **DaVinci Resolve:** Resolve 21.1 (September 2026) adds a native MCP server in Resolve
  Studio (File > Setup AI Assistants writes the MCP config for Claude Code). Resolve 21.1
  also moved external scripting, Workflow Integrations, and UIManager to Studio only. The
  console API stays in the free edition. Studio on Linux accepts `-nogui`, but the app still
  runs and needs a GPU. Projects live in a database, not in text files. Minimum Linux host:
  Rocky Linux 8.6, 32 GB RAM. Tier C for edits, tier B for unattended Studio renders.
- **Avid Media Composer:** 2026.8 extends the MC API/SDK (sequence creation, OTIO import and
  export, transcript access). Windows/macOS, needs a running app. A community MCP reads AVB,
  AAF, ALE, and EDL files. For cograph, write OTIO or AAF and let a human conform.
- **Final Cut Pro:** macOS only, no headless render. FCPXML is the text interface.
  `fcp-mcp-server` reads, edits, and makes FCPXML (FCP 10.4 through 12.4).

### Unreal Engine

- **Headless:** `UnrealEditor-Cmd Project.uproject /Game/Maps/Map -game
  -MoviePipelineConfig=/Game/Cinematics/Preset -windowed -RenderOffscreen -log`. Movie Render
  Queue (MRQ) also takes a Python executor for custom queues.
- **Linux:** supported, but it needs a Vulkan GPU. `-RenderOffscreen` removes the window.
- **License:** free below the Epic revenue limit. No seat limit on render nodes.
- **Scene as text:** no; `.uasset` and `.umap` are binary. Use Python scripts.
- **MCP:** Unreal Engine 5.8 (June 2026) ships an official experimental MCP plugin that runs an
  HTTP server in the editor (`127.0.0.1:8000/mcp`).
- **Gotchas:** shader compile on first run takes a long time. Cache the DerivedDataCache per
  host, not per worktree. MRQ can exit with code 0 even when the render fails; check the files.

## 3. Code-native motion graphics, formats, and audio

### Code-native motion graphics (best fit for cograph)

- **Remotion:** React/TypeScript. `npx remotion render src/index.ts Comp out.mp4`, or
  `renderMedia()` from Node. It uses headless Chrome, so it works on Linux. The source is
  available under the Remotion License: free for teams of 1–3 people. A company of 4+ people
  needs a Company License ($25/seat/month for creators, or $0.01/render with a $100/month
  minimum for automation). Remotion publishes official Agent Skills (`npx remotion skills add`,
  router skill `remotion-best-practices`). Gotchas: fonts and assets must load before the
  frame renders (`delayRender`). Chrome needs `--disable-dev-shm-usage` in containers.
- **Motion Canvas:** TypeScript generators. Last release v3.17.2 (December 2024). The core is
  dormant. Do not start new projects on it.
- **Revideo:** a Motion Canvas fork with a headless `renderVideo()` API, CLI, render endpoint,
  and parallel render (v0.11.0, July 2026, MIT). The team now works mainly on Midrender, and
  some changes are not upstream yet. Tier A; pin the version.
- **Manim (Community Edition):** Python. `manim -qh scene.py SceneName`. MIT, Linux, Cairo or
  OpenGL renderer. Very good for diagrams, math, and explainers. Needs LaTeX for `Tex`.
- **Theatre.js:** a keyframe editor for web scenes. The animation state is JSON, which is good
  for agents. It has no renderer, so cograph must capture frames with Puppeteer or Playwright.
  Development is slow; check the status before you depend on it.
- **Lottie:** JSON format. Headless options: Skia `skottie` tools (C++), Samsung `rlottie`,
  `lottie-web` + Puppeteer (`puppeteer-lottie-cli`, `lottie-to-video`). Use one renderer for
  review and for the final target, because renderers differ on expressions and effects.
- **Rive:** in 2026 Rive released the Rive CLI. It builds Rive files from a text project
  folder, checks that the scene compiles, renders frames without a window, and exports. It
  runs on macOS, Linux, and Windows. The open-source `rive-runtime` and the community
  `rive-render` (Vulkan/SwiftShader on Linux) also render to MP4/WebM. Check the CLI license
  for commercial or bulk use.

### Media plumbing

- **ffmpeg:** encode, transcode, concatenate, overlay, make contact sheets (`tile` filter),
  make proxies, measure loudness (`loudnorm`, `ebur128`). Every pipeline needs it.
- **MLT / `melt`:** renders MLT XML. Kdenlive and Shotcut projects are MLT XML, so an agent can
  write an edit as text and render it with `melt project.mlt -consumer avformat:out.mp4`.
- **GStreamer:** `ges-launch-1.0` renders GES timelines (`.xges` XML). Useful for live or
  streaming outputs; harder to debug than ffmpeg.

### Audio

- **REAPER (best headless DAW):** `reaper -renderproject project.rpp` renders with the settings
  in the project, then exits. `-batchconvert list.txt` transcodes files. ReaScript supports Lua,
  EEL2, and Python. `.rpp` is plain text, so an agent can write tracks, items, and FX chains
  directly. Linux builds exist (x86_64 and ARM). REAPER still opens a window, so run it under
  Xvfb on a server. The license is honor-based ($60 discounted / $225 commercial). Linux has
  fewer plugins (use LV2, CLAP, or Linux VST builds). Community MCPs exist.
- **Ableton Live:** no headless mode, Windows/macOS only. `.als` is gzipped XML; an agent can
  read it (`gunzip -c`) and make small edits. Community MCPs (ahujasid/ableton-mcp,
  AbletonOSC-based servers) control a running Live through a Remote Script. Export needs the GUI.
- **Pro Tools:** PTSL is a gRPC API on `localhost:31416` (Pro Tools 2022.12+). It needs a
  running Pro Tools on macOS/Windows. Community MCPs (ptsl-mcp-server, protools-mcp) expose all
  PTSL commands. Tier C.
- **Audacity:** Audacity 3.x has `mod-script-pipe` (named pipe; needs a running app).
  Audacity 4.0 removed it and has no replacement yet; a CLI and MCP are planned. Tier C.
- **SoX:** fast CLI effects and conversion. Tier A.
- **Csound / SuperCollider:** `csound -o out.wav piece.csd` renders offline. SuperCollider
  renders in non-real-time mode (`Score.recordNRT` / `scsynth -N`). Both are text, open source,
  and tier A. They are good for generative sound design that follows the motion.
- **DAWproject:** an open XML exchange format from Bitwig, now also in Studio One and Cubase.
  An agent can write a DAWproject file and a human opens it in a supported DAW.

## 4. Proposed default skill set for cograph

Each skill is a folder with a `SKILL.md` (frontmatter `name` and `description`) plus scripts.
Each render skill obeys one contract:

1. Write outputs to `renders/<agent-id>/<shot>/` in the worktree.
2. Return a non-zero exit code on any failure. Do not trust the exit code of the tool; check
   that the expected files exist and are not empty.
3. Write a `manifest.json` with: tool, version, command, frame range, duration, output paths,
   and log path.
4. Make a review package with the `review-package` skill.

Put tool facts that Claude Code does not read (binary path, tier, license pool) in a
`cograph.toml` file in the skill folder. Keep the `SKILL.md` frontmatter to the standard
fields, so the skill also works in plain Claude Code.

### Core skills (always installed)

| Skill name | Description | Wraps | Tier |
| --- | --- | --- | --- |
| `review-package` | Make a review package: proxy MP4, contact sheet, first/middle/last frames, loudness report, manifest. | ffmpeg, ffprobe | A |
| `media-probe` | Inspect any media file and report codec, size, frame rate, duration, and audio loudness as JSON. | ffprobe, ffmpeg `ebur128` | A |
| `ffmpeg-ops` | Transcode, concatenate, trim, overlay, add audio, and encode deliverables from presets. | ffmpeg | A |
| `frame-check` | Compare two renders frame by frame and report changed frames and black or blank frames. | ffmpeg `ssim`/`blackdetect`, ImageMagick | A |
| `license-lease` | Get and release a lease from a license pool before a license-bound render starts. | cograph lock service | A |
| `render-queue` | Send a render job to the shared cograph queue and wait for the result. | cograph queue | A |

### Code-native motion skills

| Skill name | Description | Wraps | Tier |
| --- | --- | --- | --- |
| `remotion-render` | Render a Remotion composition, a still, or a frame range to the review folder. | `npx remotion render/still` | A |
| `revideo-render` | Render a Revideo project headless, with optional parallel workers. | `@revideo/renderer` | A |
| `manim-render` | Render a Manim scene at draft or final quality. | `manim` CLI | A |
| `lottie-render` | Render a Lottie JSON file to frames or MP4, and validate the JSON. | skottie or `lottie-web` + Puppeteer | A |
| `rive-build` | Build, check, and render a Rive text project. | Rive CLI | A |
| `web-capture` | Capture a deterministic frame sequence from a web page (Theatre.js, three.js, GSAP). | Playwright + ffmpeg | A |
| `mlt-edit` | Write an MLT XML edit and render it. | `melt` | A |

### 3D and compositing skills

| Skill name | Description | Wraps | Tier |
| --- | --- | --- | --- |
| `blender-headless` | Build a scene from `build.py`, render frames, and dump the scene to JSON. | `blender -b -P --python-exit-code 1` | A |
| `houdini-pdg` | Cook a TOP network or a wedge and collect the outputs. | `hython`, PDG | B (license) |
| `houdini-husk` | Render a USD stage with Karma. | `husk` | B (license) |
| `usd-edit` | Read, edit, flatten, and validate USD stages as `.usda` text. | `usdcat`, `usdchecker`, `pxr` Python | A |
| `nuke-comp` | Edit a `.nk` script as text and render its Write nodes. | `nuke -x`, `nuke -t` | B |
| `natron-comp` | Render a Natron project headless. | `NatronRenderer` | A |
| `unreal-mrq` | Render a level sequence with a Movie Render Queue preset. | `UnrealEditor-Cmd` | A/B (GPU) |
| `aerender` | Render an AE comp, or apply a JSX patch first, on a Windows/macOS render host. | `aerender`, nexrender | B |
| `c4d-commandline` | Render a C4D scene, or run a `c4dpy` script. | `Commandline`, `c4dpy` | B |
| `maya-batch` | Run a `mayapy` script or batch-render a `.ma` scene. | `mayapy`, `Render` | B |

### Audio skills

| Skill name | Description | Wraps | Tier |
| --- | --- | --- | --- |
| `reaper-render` | Write or patch an `.rpp` project and render it headless. | `reaper -renderproject` (Xvfb) | A |
| `sox-audio` | Apply effects, trim, normalize, and convert audio files. | SoX | A |
| `audio-synth` | Render a Csound or SuperCollider score offline to WAV. | `csound`, `scsynth -N` | A |
| `audio-master` | Normalize loudness to a target (for example −14 LUFS) and check true peak. | ffmpeg `loudnorm` | A |

### Handoff skills (GUI apps; the output is a file for a human)

| Skill name | Description | Wraps | Tier |
| --- | --- | --- | --- |
| `nle-interchange` | Write an edit as OTIO, FCPXML, EDL, or AAF for Premiere, Resolve, Avid, or Final Cut. | OpenTimelineIO + adapters | A (to write) / C (to open) |
| `resolve-studio` | Drive a running Resolve Studio through its native MCP or Python API. | Resolve 21.1 MCP | C |
| `ableton-handoff` | Read an `.als` file and write a DAWproject or stems for a human. | gzip XML, DAWproject | C |

Default install: core skills + code-native skills + `blender-headless`, `usd-edit`,
`reaper-render`, `sox-audio`, `audio-master`, `nle-interchange`. Install the tier B skills
only when the host has the tool and a license pool in `license-lease`.

### Rules for parallel agents

- Give each agent its own temporary folder and cache folder. Blender, Houdini, Nuke, and
  Chrome write caches to the home folder by default, and parallel writes collide.
- Share read-only caches per host (Unreal DerivedDataCache, Houdini shader cache).
- Put license-bound tools behind `license-lease`. Houdini Indie allows 3 parallel Engine jobs.
  Nuke uses one `nuke_r` per render. C4D Commandline uses one Commandline license per job.
- Start with a draft render (low resolution, every Nth frame). Do the full render only after
  a review.
- Pin each tool version in the project (for example `cograph.toml` at the repo root), and let
  the skill refuse to run on a different version.

## 5. How a user adds a skill to one project

Claude Code loads project skills from `.claude/skills/<skill-name>/SKILL.md`. It searches the
start folder and each parent folder up to the repository root. In a linked worktree, it stops
at the worktree root. From v2.1.277, if the worktree has no `.claude/skills/`, Claude Code loads
the skills of the main checkout.

Use this procedure:

1. Make a folder in the project repo: `.claude/skills/<skill-name>/`.
2. Add `SKILL.md` with frontmatter, then the instructions:

   ```markdown
   ---
   name: brand-lower-thirds
   description: Render the client lower-third template with new names. Use when the user asks for name titles or lower thirds.
   allowed-tools: Bash(npx remotion *) Bash(ffmpeg *)
   ---

   1. Read names from `data/names.csv`.
   2. Run `${CLAUDE_SKILL_DIR}/scripts/render.sh <csv>`.
   3. Run the `review-package` skill on the output folder.
   ```

3. Put helper scripts in `scripts/`, and long reference text in other `.md` files that
   `SKILL.md` links to. Keep `SKILL.md` below 500 lines.
4. Optional: add `cograph.toml` with the tier, the binaries the skill needs, and the license pool.
5. Commit the folder. Every new worktree gets the skill from git, so all agents see the same
   version.

Other useful frontmatter fields: `paths` (glob patterns that activate the skill),
`disable-model-invocation: true` (only a user can start it), and `context: fork` (run in a
subagent).

Recommendation: use `.claude/skills/` as the one source of truth. Do not make a separate
`.cograph/skills/` folder, because Claude Code does not load it. If cograph needs its own
data, read `cograph.toml` from each skill folder in `.claude/skills/`. To share skills across
projects, ship the default set as a Claude Code plugin, and let project skills add to it.

## 6. Sources

Adobe and After Effects
- [Adobe: UXP comes to flagship applications (September 2026)](https://blog.developer.adobe.com/en/publish/2026/09/investing-in-the-future-of-creative-cloud-extensibility-uxp-comes-to-our-flagship-applications)
- [After Effects UXP status note](https://github.com/pushREC/after-effects-sdk-kb/blob/main/scripting/UXP-STATUS-NOTE.md)
- [nexrender](https://github.com/inlife/nexrender)
- [Reduce render times with aerender](https://gfxhacks.com/reduce-render-times-with-aerender/)
- [aerender multiple instance error](https://community.adobe.com/questions-529/aerender-multiple-instance-error-command-line-33738)
- [After Effects MCP (LiamcKerr)](https://github.com/LiamcKerr/after-effects-mcp), [a-y-ibrahim/after-effects-mcp](https://github.com/a-y-ibrahim/after-effects-mcp)
- [NuxFX: After Effects on Linux via Wine](https://github.com/BuggingDev/NuxFX)
- [premiere-pro-mcp](https://github.com/leancoderkavy/premiere-pro-mcp), [PremiereProMCP](https://github.com/CaYatur/PremiereProMCP)

Blender, Maya, Cinema 4D, Redshift
- [Blender Lab MCP comparison](https://voyager.so/blog/blender-mcp), [mcp.film: Blender MCP servers](https://mcp.film/apps/blender/)
- [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp/blob/main/README.md)
- [Autodesk: Maya 2027 exits with status 255 on headless Linux](https://www.autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/Maya-2027-silently-exits-with-status-255-on-a-headless-Linux-render-node-before-the-license-check.html)
- [Royal Render: Autodesk licensing](https://www.royalrender.de/help/AutodeskLicensing.html)
- [GG_MayaMCP](https://github.com/GimbalGoats/GG_MayaMCP)
- [Maxon: Command Line render license](https://support.maxon.net/hc/en-us/articles/15340240145180-When-do-I-need-and-how-do-I-purchase-a-Command-Line-render-license)
- [Maxon: Team Render licenses for a farm](https://support.maxon.net/hc/en-us/articles/23861599379740-Can-I-use-my-Team-Render-licenses-to-set-up-a-render-farm)
- [Maxon: Team Render vs Commandline](https://support.maxon.net/hc/en-us/articles/23860937559708-What-is-the-difference-between-Team-Render-and-Commandline)
- [DEVELOP3D: Cinema 4D MCP server](https://develop3d.com/visualisation/cinema-4d-mcp-server/)
- [Redshift: redshiftCmdLine](https://help.maxon.net/r3d/maya/en-us/Content/html/The%2BredshiftCmdLine%2Btool.html)
- [Maxon: Redshift licenses on render nodes](https://support.maxon.net/hc/en-us/articles/23810462477852-Understanding-how-Redshift-GPU-CPU-licenses-work-with-your-personal-workstation-and-render-farm-nodes)

Houdini, Nuke, Natron, Unreal
- [SideFX Indie FAQ](https://www.sidefx.com/faq/indie-new/), [SideFX store](https://www.sidefx.com/buy/)
- [Houdini Engine licenses for batch rendering](https://irendering.net/houdini-engine-licenses-for-batch-rendering-when-you-need-them/)
- [fxhoudinimcp](https://github.com/healkeiser/fxhoudinimcp), [JTCHE/houdini-mcp](https://github.com/JTCHE/houdini-mcp), [NodeArchitect](https://www.sidefx.com/forum/topic/103890/)
- [Foundry: Nuke command line operations](https://learn.foundry.com/nuke/content/comp_environment/configuring_nuke/command_line_operations.html)
- [Foundry: How Nuke licensing works](https://support.foundry.com/hc/en-us/articles/208678945-Q100106-How-does-Nuke-licensing-work)
- [nuke-mcp](https://github.com/kleer001/nuke-mcp)
- [Natron 2.6.0 release tracking](https://github.com/NatronGitHub/Natron/issues/1454), [Natron 2.6 fork build](https://github.com/Niik-l/Natron/releases/tag/natron-2.6-2026.10.30)
- [Epic: command line rendering with MRQ](https://dev.epicgames.com/community/learning/tutorials/nZ2e/command-line-rendering-with-unreal-engine-movie-render-queue)
- [Epic official MCP plugin in UE 5.8](https://www.strayspark.studio/blog/epic-official-mcp-plugin-ue5-8-vs-third-party)

Editors
- [CineD: DaVinci Resolve 21.1 released](https://www.cined.com/davinci-resolve-21-1-released-ai-assistant-integration-via-mcp-individual-hdr-trims-and-python-scripting-moves-to-studio/)
- [Digital Production: Resolve 21.1 adds MCP](https://digitalproduction.com/2026/09/08/resolve-21-1-adds-mcp-and-finally-gets-presets/)
- [lordhoell/davinci-resolve-mcp](https://github.com/lordhoell/davinci-resolve-mcp)
- [Avid: What's new in Media Composer 2026.8](https://www.avid.com/resource-center/whats-new-avid-media-composer-2026-8)
- [avid-media-composer-mcp](https://github.com/leancoderkavy/avid-media-composer-mcp)
- [fcp-mcp-server](https://github.com/DareDev256/fcp-mcp-server)

Code-native
- [Remotion licensing (wireflow)](https://www.wireflow.ai/blog/remotion-pricing), [Remotion Lambda](https://www.remotion.dev/lambda)
- [Remotion Agent Skills with Claude Code](https://orshot.com/blog/remotion-claude-code)
- [Remotion vs Revideo](https://rendercomp.com/blog/remotion-vs-revideo-comparison/), [The next chapter of Revideo](https://midrender.com/revideo)
- [Motion Canvas status](https://metavert.io/motion-canvas)
- [Rive downloads and Rive CLI](https://rive.app/downloads), [rive-runtime](https://github.com/rive-app/rive-runtime), [rive-render](https://github.com/breakawaydata/rive-render)
- [puppeteer-lottie-cli](https://github.com/transitive-bullshit/puppeteer-lottie-cli), [lottie-to-video](https://github.com/followLemmi/lottie-to-video)

Audio
- [REAPER command line parameters](https://github.com/ReaTeam/Doc/blob/master/REAPER-CLI.md), [REAPER about](https://www.reaper.fm/about.php)
- [Audacity scripting manual](https://manual.audacityteam.org/man/scripting.html), [Audacity 4 CLI discussion](https://github.com/audacity/audacity/discussions/10482)
- [ptsl-mcp-server](https://github.com/ruehljens-creator/ptsl-mcp-server), [protools-mcp](https://github.com/vbrzek/protools-mcp)
- [Ableton MCP comparison](https://voyager.so/blog/ableton-mcp), [ableton-osc-mcp](https://github.com/nozomi-koborinai/ableton-osc-mcp)
- [Music and audio MCP servers review](https://chatforest.com/reviews/music-audio-production-mcp-servers/)

Claude Code skills
- [Claude Code: Skills](https://code.claude.com/docs/en/skills)
