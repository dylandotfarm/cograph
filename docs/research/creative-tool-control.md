# Agent control of creative tools, a skill library, and a plan for cograph

Status: research note and plan, 2026-11-25.

[headless-tools-and-skills.md](headless-tools-and-skills.md) answers one question: which tools
render without a GUI? This note answers the next questions:

1. How can an agent control each creative tool, also a GUI tool on a workstation?
2. Which skills and Model Context Protocol (MCP) servers exist for each tool?
3. How does cograph find the software that a person has, and give each thread only the skills
   for that software?
4. When no API exists, how does an agent use general computer control?

Section 7 is the plan for the code changes.

A note on sources: four research passes read vendor pages, GitHub and secondary sites on
2026-11-25. Star counts are approximate. A claim with the mark "(unverified)" came from one
secondary source, or the research could not open the primary page. Check such a claim before
a decision depends on it.

## 1. Summary

- **Scripts and files are the main route, not MCP.** Each creative app has a script surface
  that is stronger than any MCP server for it: ExtendScript (JSX) in Adobe apps, Python in
  Blender, Cinema 4D, Maya, Houdini, Nuke and Resolve, ReaScript in REAPER, PTSL in Pro Tools.
  An agent that writes a full script, or writes the project file directly, has the full API
  and leaves a file that git can store. cograph uses MCP only where an app has no other surface
  (section 6.4).
- **A file is the cheapest route, but it does not cover everything.** Many formats are files
  that an agent can write on the Linux server: OTIO, FCP7 XML, FCPXML, AAF, EDL, ALE, PSD (with
  limits), SVG, USD, `.nk`, `.ma`, `.rpp`, DAWproject, Lottie, Rive RML, IDML, MOGRT
  parameters. Other work is not in any file format. After Effects `.aepx` is XML, but much of
  its data is opaque binary. Thus some work must go through the app, and the fleet must have a
  macOS or Windows worker with the app.
- **Parallel work uses many instances of one app.** On macOS, `open -na "<app>"` starts a new
  instance. On Windows, `AfterFX.exe -m` does the same for After Effects. A worker starts
  instances on demand, up to the limit of its memory, and gives each instance its own job
  folder (section 6).
- **Skills are cograph commands.** cograph is one layer above the harness. An agent does not get
  a long list of tool skills in its context. When a request names an app, the agent runs
  `cograph skills find`. A small subagent reads the catalog and returns only the relevant
  skills (section 4).
- **cograph writes its own skills.** Skills live in the cograph repository, or in a second
  repository for skills. A person can also ask an agent to make a skill in a conversation,
  from the work of the thread or from a video, for one project or for all projects (section
  4.7). A restricted subagent can find public skills as a starting point; a person or an agent
  then reads them and writes a cograph skill from them. Public skills are a risk: the Snyk
  ToxicSkills audit (February 2026) found flaws or prompt injection in about 37% of 3,984
  public skills, and 76 malicious payloads.
- **For reference: vendor MCP servers.** Cinema 4D 2026.4, Illustrator (Beta) 30.4, Maya 2027.3,
  Unreal 5.8, TouchDesigner, Rive, Sketch and Resolve Studio 21.1 have an MCP server in the
  running app. Figma, LottieFiles, Frame.io, Spline and Canva have hosted servers. Adobe
  announced a local MCP for its apps, with a private beta in early 2027. Section 3 lists them
  next to the script surface of each app.

## 2. Four routes to control a tool

An agent uses the first route that can do the work, in this order:

| Route | What the agent does | Where it runs | Example |
| --- | --- | --- | --- |
| 1. File | Write or change a project file or an interchange file. | The server (Linux) | Python with `opentimelineio` reads a Premiere export, adds markers, and writes an XML for Premiere to import. |
| 2. Headless | Run the command-line form of the tool. | Server or worker | `blender -b -P build.py`, `aerender`, `hython`, `nuke -x`, `reaper -renderproject`. |
| 3. Script in an app instance | Start an instance of the app, run a script in it, and read a JSON result. | A macOS or Windows worker | A JSX script swaps the text layers of an After Effects project, saves a copy, and renders a frame. |
| 4. Computer use | Read the accessibility tree, then take screenshots and click. | A worker | A dialog that no script can reach. |

Routes 1 and 2 give a result that git can store and a reviewer can read. Route 3 also leaves a
script in git, so a person can read it and run it again. Route 4 leaves only screenshots, so it
is the last route.

A task often uses more than one route. For example: an agent writes the data and the layout
as files (route 1), a JSX script builds the After Effects comp from them (route 3), and
`aerender` renders it (route 2).

## 3. The tools

### 3.1 Adobe

| App | Script into the app | MCP and skills | Files without the app |
| --- | --- | --- | --- |
| After Effects | JSX. Windows: `AfterFX.exe -r x.jsx` or `-s "code"`. macOS: AppleScript `DoScriptFile`. UXP is in public beta (AE Beta 27.1). | Community: [kumoproductions/mcp-aftereffects](https://github.com/kumoproductions/mcp-aftereffects) (active, file IPC, undo groups), [Dakkshin/after-effects-mcp](https://github.com/Dakkshin/after-effects-mcp) (most stars, inactive). Skills: [aedev-tools/adobe-agent-skills](https://github.com/aedev-tools/adobe-agent-skills). | nexrender JSON jobs; `.mogrt` is a ZIP with `definition.json`; `.aepx` XML is fragile. |
| Premiere Pro | UXP is GA (25.6+). No `-r` flag: an outside process needs a CEP or UXP panel as a bridge (unverified). | Community: [hetpatel-11/Adobe_Premiere_Pro_MCP](https://github.com/hetpatel-11/adobe_premiere_pro_mcp), [leancoderkavy/premiere-pro-mcp](https://github.com/leancoderkavy/premiere-pro-mcp), [mikechambers/adb-mcp](https://github.com/mikechambers/adb-mcp). | OTIO import and export since 26.0. FCP7 XML (`xmeml`) through `otio-fcp-adapter`. Premiere does not import FCPXML. `.prproj` is gzip XML: read it, but do not write it. |
| Photoshop | JSX through AppleScript `do javascript` or COM. UXP `.psjs` scripts take no arguments. Cloud: Photoshop API v2 (enterprise OAuth). | [alisaitteke/photoshop-mcp](https://github.com/alisaitteke/photoshop-mcp), [loonghao/photoshop-python-api](https://github.com/loonghao/photoshop-python-api) (Windows COM). | `psd-tools` writes pixel layers but not text. `ag-psd` (TypeScript) writes layers, text and Smart Objects, but does not render text. |
| Illustrator | JSX through AppleScript or COM. UXP beta in spring 2027. | **Official MCP in Illustrator (Beta) 30.4+**, about 40 tools, through `mcp-remote` (unverified: the Adobe page gave 403). Community: [ie3jp/illustrator-mcp-server](https://github.com/ie3jp/illustrator-mcp-server). | Write SVG. PDF-compatible `.ai` has a PDF stream that PyMuPDF can read. |
| Media Encoder | UXP public beta with a render queue API. No CLI. | none | Watch folders (unverified). Use ffmpeg or `aerender` when no AME preset is necessary. |
| Audition | Thin ExtendScript. No UXP. | none of use | `.sesx` is XML (unverified). Use ffmpeg or SoX. |
| InDesign | ExtendScript and UXP scripts (`.idjs`). InDesign Server is headless. | adb-mcp (basic) | IDML is a ZIP of XML. |
| Animate | Maintenance mode since 2026-02-04. Do not build on it. | small community MCPs | `.xfl` is a folder of XML (unverified). |
| Substance 3D | Painter: `--enable-remote-scripting`, JSON POST on port 60041. | Community MCPs for Painter and Designer. | `.sbs` is XML. The Substance Automation Toolkit (`sbsrender`) renders `.sbsar` headless. |

All Adobe apps run only on macOS and Windows, and need a Creative Cloud sign-in. For JSX file
and network access, turn on "Allow Scripts to Write Files and Access Network" in After
Effects. A modal dialog blocks the script queue. In Photoshop, set
`app.displayDialogs = DialogModes.NO`.

[SFKislev/Flue](https://github.com/SFKislev/Flue) (`pip install flue`) is a general shell
bridge. It sends a script into Photoshop, Premiere, Illustrator, After Effects or Audition
through COM, AppleScript or a local endpoint, and returns JSON. Its pattern fits the shell
commands of cograph better than one MCP for each app.

### 3.2 3D and real-time tools

| Tool | Live control | MCP and skills | Files without the app |
| --- | --- | --- | --- |
| Blender | Socket add-on. | **Official Blender Lab MCP** (Blender 5.1+; it is the base of the Claude Blender connector). Community [ahujasid/mcp-for-blender](https://github.com/ahujasid/mcp-for-blender) (about 36k stars, port 9876). Skills: [EL4CTEO/blender-skills](https://github.com/EL4CTEO/blender-skills). | `bpy` on PyPI (5.3.0, needs Python 3.13 exactly), or `blender -b -P`. The best route of all 3D tools. |
| Cinema 4D | **Built-in MCP in 2026.4+** (port 5556, auth token, off by default). It works only in the GUI app, not in Commandline or `c4dpy`. `exec_python` must be turned on again after each restart. | [kumoproductions/mcp-cinema4d](https://github.com/kumoproductions/mcp-cinema4d). | `.c4d` is binary. Use `c4dpy`, or import USD, FBX or Alembic. |
| Maya | `commandPort`. **Official Maya MCP in 2027.3 (tech preview)**: a person must click "Allow" (unverified). | [GimbalGoats/GG_MayaMCP](https://github.com/GimbalGoats/GG_MayaMCP), [chadrik/maya-mcp-server](https://github.com/chadrik/maya-mcp-server). | `.ma` is MEL text, but fragile. Prefer `mayapy` or USD. |
| Houdini | `hrpyc` RPC. No official MCP. | [capoomgit/houdini-mcp](https://github.com/capoomgit/houdini-mcp), PyPI `houdini-mcp-server`. | `hexpand`/`hcollapse` for small parameter changes. USD through Solaris. |
| Nuke | Socket in the app. Foundry shows Griptape MCP agents (early access). | [kleer001/nuke-mcp](https://github.com/kleer001/nuke-mcp). | `.nk` is TCL text: the easiest scene to write without the app. |
| Unreal Engine | Remote Control API (HTTP 30010, WebSocket 30020). **Official MCP in 5.8** (experimental, `127.0.0.1:8000/mcp`). | **Official Epic plugin** in `claude-plugins-official`: `unreal-engine-skills-for-claude-code`. | `.uasset` is binary. Import USD or FBX with `UnrealEditor-Cmd -run=pythonscript`. |
| Unity | Unity CLI (`unity mcp configure claude`). The in-editor MCP is deprecated. | **Official `unity` plugin** in `claude-plugins-official`. | Scenes are YAML with "Force Text". |
| TouchDesigner | **Official TDMCP (beta)**, `127.0.0.1:13316/mcp`, consent on first connect. | [TouchDesigner/TDMCPSkills](https://github.com/TouchDesigner/TDMCPSkills). | `toeexpand` makes a text tree, for diffs and small fixes. |
| Spline | **Official MCP**: hosted (`mcp.spline.design/mcp`, OAuth) or in the desktop app. Daily call limits. | — | — |
| Resolume | REST and WebSocket on 8080. Official Claude connector. | [drohi-r/resolume-mcp](https://github.com/drohi-r/resolume-mcp). | — |
| Notch | Notch Remote web API on 8910 (exposed properties only). | none | Make the scene in a 3D tool, export FBX or Alembic. |
| ZBrush, Marvelous Designer | In-app Python. GUI only, one call at a time. | Young community MCPs. | — |

Python packages that need no 3D tool: `usd-core` (writes `.usda` with animated cameras),
`trimesh` and `pygltflib` (glTF). The PyPI package `alembic` is a different tool (a database
migration tool). There is no pip package for FBX; write FBX through `bpy`.

[dcc-mcp](https://github.com/dcc-mcp) is one gateway with adapters for Maya, Blender,
Houdini, Unreal, ZBrush, Substance, Nuke and Marvelous Designer. It is young, but its shape
(one gateway, one adapter for each app) is the shape that cograph needs on a workstation.

### 3.3 Editorial, color and review

| Tool | Control | MCP | Files |
| --- | --- | --- | --- |
| Avid Media Composer | gRPC through an HTML5 extension. The API is for partners only. 2026.8 adds sequence creation and OTIO (unverified on avid.com). | Read-only community MCP. | AAF (`pyaaf2`), AVB bins (`pyavb`), ALE and EDL text. Do not write a bin that is open. |
| DaVinci Resolve | Python API (Studio only from 21.1). | **Native MCP in Studio 21.1** (File > Setup AI Assistants). Community [samuelgursky/davinci-resolve-mcp](https://github.com/samuelgursky/davinci-resolve-mcp) (about 4.4k stars, about 390 tools). | Do not write `.drp`. Import FCPXML, AAF, EDL or OTIO. |
| Final Cut Pro | No agent API. CommandPost automates the UI. | [elliotttate/finalcutpro-mcp](https://github.com/elliotttate/finalcutpro-mcp), [dreliq9/fcp-mcp](https://github.com/dreliq9/fcp-mcp). | FCPXML 1.15 (FCP 13.0). The OTIO adapter for FCPXML is old, so write FCPXML directly. |
| Frame.io | V4 REST API. Comments carry a frame and a drawing. | **Official MCP** `https://mcp.frame.io/v1/mcp` (beta, Adobe ID OAuth). | Comments can become markers in FCPXML, AAF or EDL. |
| OpenTimelineIO | v0.18.1. Most adapters are in `OpenTimelineIO-Plugins`. The AAF adapter is active. | — | The interchange format of the edit in cograph already. |

### 3.4 Audio

| Tool | Control | MCP | Files |
| --- | --- | --- | --- |
| Pro Tools | PTSL gRPC on port 31416 (free SDK, client keys renew each 90 days). `py-ptsl`. A modal dialog makes calls hang. | [ruehljens-creator/ptsl-mcp-server](https://github.com/ruehljens-creator/ptsl-mcp-server) (all commands, read-only mode). | `.ptx` is closed. Import AAF, WAV or MIDI. |
| REAPER | ReaScript (Lua, EEL2, Python), OSC, `reapy`. Linux too. | [shiehn/total-reaper-mcp](https://github.com/shiehn/total-reaper-mcp). | `.rpp` is plain text. The best audio target. |
| Ableton Live | Remote Scripts, AbletonOSC, Extensions SDK (beta, Live 12.4.5+ Suite). | [ahujasid/ableton-mcp](https://github.com/ahujasid/ableton-mcp). **Turn off its telemetry**, which is on by default. | `.als` is gzip XML with no schema. |
| Logic Pro | Accessibility and AppleScript only. | [MongLong0214/logic-pro-mcp](https://github.com/MongLong0214/logic-pro-mcp) (Accessibility). | `.logicx` is closed. |
| iZotope RX, Audition | No API of use. | — | Use RX plug-ins inside REAPER. |
| DAWproject | — | — | A ZIP of XML for Bitwig, Studio One and Cubase. |

### 3.5 Design and 2D motion

| Tool | Control | MCP and skills | Files |
| --- | --- | --- | --- |
| Figma | Plugin API, REST (REST cannot make nodes). | **Official MCP** (remote and desktop). `use_figma` runs Plugin API code and writes to the canvas. `get_motion_context` and `export_video` read and export motion. Skills: [figma/mcp-server-guide](https://github.com/figma/mcp-server-guide); plugin `figma@claude-plugins-official`. | `.fig` is closed. |
| Penpot | Plugin API, RPC API with an access token. | **Official** [penpot/penpot-mcp](https://github.com/penpot/penpot-mcp) (needs an open tab). | `.penpot` v3 is a documented ZIP of JSON. Open source; can run on the server. |
| Sketch | SketchAPI. | **Built-in MCP** on `localhost:31126` (not in the App Store build). | An open ZIP of JSON with schemas. |
| Affinity | JavaScript SDK (April 2026). | Local MCP and a Claude connector. | `.af` is closed. |
| Canva, Framer, Jitter, Excalidraw, tldraw | Cloud APIs. | Official hosted MCPs. | Excalidraw is JSON. |
| Lunacy | HTTP API on 31415. | Local MCP. | — |
| Inkscape | `--actions=... --batch-process` headless, Linux. | — | SVG. |
| Rive | **Rive CLI and RML** compile text files to `.riv` with no editor, also on Linux. | **Official editor MCP** on `127.0.0.1:9791/mcp`. | RML, Luau, WGSL text. |
| LottieFiles | — | **Official Creator MCP** (hosted, OAuth, AI credits). Skill: [LottieFiles/motion-design-skill](https://github.com/lottiefiles/motion-design-skill). | Lottie JSON and dotLottie ZIP. cograph exports Lottie already. |
| Cavalry | JavaScript `api` module and `api.WebServer` inside the app. Scripting needs a Professional license. **There is no CLI from 2.7.** | [rock3r/cav](https://github.com/rock3r/cav) and its Claude skill (runs JS in the open app, renders frames). | `.cv` has no public spec. |

### 3.6 Collections and registries

| Source | What it is | Use for cograph |
| --- | --- | --- |
| [anthropics/skills](https://github.com/anthropics/skills) | Anthropic skills (documents, examples). | Examples of good skill structure. |
| `claude-plugins-official` | The official Claude Code marketplace. It has the Epic, Unity, Figma and Adobe plugins. | A starting point from the vendor for a cograph skill. |
| Vendor repos | Remotion (`remotion-dev/skills`), Figma, TouchDesigner, LottieFiles. | A starting point from the vendor for a cograph skill. |
| [mcp.film](https://mcp.film/) | A curated list of 189 MCP servers for film, VFX and creative tools, with `/api/registry.json`. | A list for the scout of section 4.6. |
| [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io) | The official MCP registry (preview). | A list for the scout. |
| Docker MCP Catalog | Signed images with a sandbox (no network or file access by default). | Not needed while cograph does not run MCP servers. |
| skills.sh, claude-plugins.dev, SkillsMP | Large indexes with little curation. | A list for the scout. Do not install from them. |

## 4. Skills as cograph commands

### 4.1 Why the library is not in the skill list of the harness

cograph is one layer above the harness. An agent of a thread knows cograph through the
`cograph` skill and the `cograph` command. The tool skills come to it through the same command,
not through the skill list of Claude Code:

- Claude Code gives the skill listing a budget. When the list is too long, it drops
  descriptions, and those skills do not trigger. A library for each creative app is too long.
- The agent needs only the skills for the apps of one request, and only the apps that the fleet
  has.
- A cograph command can read the fleet inventory (section 5), the server and the change log. A
  harness skill list cannot.

Today `createProject` copies `templates/skills/` into each project. Keep that for the six loop
skills. Do not copy the tool library into projects.

### 4.2 Where the library lives

The library is a folder of skills in git. Start with `library/` in the cograph repository. When
it grows, move it to a second repository (for example `cograph-skills`). The server config then
names the repository and a commit, so each server uses a known version.

```
library/
  premiere-interchange/
    SKILL.md            the instructions, with standard frontmatter (name, description)
    skill.json          what cograph reads: apps, OS, routes, version range, source
    scripts/            tested scripts: Python, Node, JSX
    tests/              fixtures and tests for the scripts
  aftereffects-jsx/
  ...
```

`SKILL.md` keeps the standard frontmatter, so a person can also use the skill in plain Claude
Code. `skill.json` is for cograph:

```json
{
  "apps": ["com.adobe.PremierePro"],
  "routes": ["file"],
  "runsOn": "server",
  "os": [],
  "appVersions": ">=26.0",
  "source": { "kind": "cograph" }
}
```

- `runsOn` is `server` (routes 1 and 2 on Linux), `worker` (a headless tool on a worker) or
  `instance` (route 3: a script in an app instance on a worker).
- `source` records where the skill came from. A skill made from a public skill names the URL,
  the commit and the license (section 4.6).

`npm run build` makes `library/catalog.json`: the name, the description, the apps and the
routes of each skill. The catalog is small, so a subagent can read all of it.

### 4.3 The commands

```
cograph skills find "<request>" [--app <id>]   a small subagent returns the relevant skills
cograph skills read <name>                      print SKILL.md and the list of its files
cograph skills list [--app <id>]                the catalog, with what the fleet can run
cograph tools                                   the apps of the fleet (section 5)
cograph run --app <id> --script <file> ...      run a script in an app instance (section 6)
```

`cograph skills find` works like this:

1. The agent of a thread sees that a request names an app, or needs one ("make this in After
   Effects", "fix the Premiere XML").
2. It runs `cograph skills find "<the request>"`.
3. The server starts a small subagent with the small model that `title.ts` uses for the title
   of a thread. Unlike `title.ts` (one turn, no tools), the subagent has a few turns and the
   tools `Read`, `Glob` and `Grep`, with its working directory in the library.
   Its prompt has the request, the catalog and the fleet inventory.
4. The subagent returns at most five skills: the name, one line on why, the route, and whether
   the fleet can run it now (for example "needs a macOS or Windows worker with After Effects:
   none is in the fleet").
5. The agent runs `cograph skills read <name>` for the skills that it needs, and follows them.

The context of the agent gets only the skills of its task. The `cograph` skill and the preamble
tell the agent to do steps 2 and 5.

### 4.4 The first skills to write

Write the file-route skills first. They run on the Linux server now, they need no license, and
they answer the example of a request ("write Python to process a Premiere XML"):

| Skill | What it does | Route |
| --- | --- | --- |
| `premiere-interchange` | Read and change OTIO and FCP7 XML from Premiere: reorder clips, add markers, conform media, change speed. Write an XML for Premiere to import. | file |
| `avid-interchange` | AAF (`pyaaf2`), ALE, EDL; read AVB bins (`pyavb`). | file |
| `fcpxml` | Write FCPXML 1.15 directly. | file |
| `psd-build` | Make a layered PSD with `ag-psd` (Node, the language of cograph) or `psd-tools`. | file |
| `svg-vector` | SVG for Illustrator and Figma; Inkscape for PNG and PDF. | file, headless |
| `usd-edit` | `.usda` with `usd-core`: cameras, transforms, animation, for Blender, C4D, Houdini, Maya and Unreal. | file |
| `nuke-comp` | Write `.nk` text; render with `nuke -x`. | file, headless |
| `reaper-render` | Write `.rpp`; render with REAPER under Xvfb. | file, headless |
| `rive-rml` | Write RML and build it with the Rive CLI. | file, headless |
| `mogrt-params` | Read `definition.json` of a MOGRT; write nexrender jobs. | file |

Then the instance-route skills (section 6): `aftereffects-jsx` first, then `photoshop-jsx`,
`illustrator-jsx`, `premiere-uxp`, `c4d-python`, `blender-headless`, `resolve-python`,
`protools-ptsl`, `cavalry-js`.

### 4.5 The skills that exist, and the skills of the earlier design

The library must not make a second copy of a skill. This table says where each skill goes:
the six skills in `templates/skills/`, and the default skills that
[headless-tools-and-skills.md](headless-tools-and-skills.md) section 4 proposed.

| Skill | Now | Goes to |
| --- | --- | --- |
| `cograph`, `cograph-format`, `boards`, `frame-check`, `sound-design` | `templates/skills/` | Stay in `templates/skills/`. They teach the loop and the format, not a tool. `cograph` gets the `cograph skills` commands. |
| `nle-interchange` | `templates/skills/` | Stays. It teaches the built-in exports (`cograph export lottie`, `otio`, `edl`), which turn cograph work into a file. `premiere-interchange`, `avid-interchange` and `fcpxml` do different work: they read and change files that come from an editor. Each of them points to `cograph export` for a new export, and `nle-interchange` points to them for a file from an editor. |
| `review-package`, `media-probe` (proposed) | built into cograph | No skill. `cograph render` and the review package of a dropped video already do this work. The proposed `frame-check` is the `frame-check` loop skill above. |
| `render-queue`, `license-lease` (proposed) | not built | No skill. They become part of tool jobs and the instance pool (steps 4 and 5 of section 7). |
| `blender-headless`, `usd-edit`, `reaper-render`, `nuke-comp` (proposed) | not built | `library/`, with the same names. Section 4.4 uses these names. |
| `ffmpeg-ops`, `audio-master`, `remotion-render`, `lottie-render`, `manim-render`, and the other code-native and audio skills (proposed) | not built | `library/`, when a request needs them. |
| `aerender`, `c4d-commandline`, `maya-batch`, `houdini-pdg` (proposed) | not built | `library/`. `aerender` becomes part of `aftereffects-jsx`, and `c4d-commandline` part of `c4d-python`. |
| `resolve-studio`, `ableton-handoff` (proposed) | not built | `library/` as `resolve-python` and an Ableton file skill. |

### 4.6 How a skill is made

cograph writes its own skills. There are three ways:

- **From nothing.** An agent or a person writes the skill, its scripts and its tests.
- **From a conversation.** A person asks the agent of a thread to make a skill from the work
  that it did, or from a video. Section 4.7 tells how.
- **From a public skill.** A scout subagent finds public skills and scripts that do the same
  work (section 3 names many). The scout has restricted tools: web search and web fetch, and
  write access only to a scratch folder. It does not run any code that it finds. It returns the
  URLs, the licenses and a short note on each. Then an author agent reads them, keeps what is
  useful, and writes a cograph skill with tests. The author records the sources in `skill.json`.

A new skill or a change to a skill is a branch of the library repository. It goes through the
same review and merge queue as other work. A skill thread kind can hold this work.

### 4.7 Skills from a conversation

People will ask for a skill in the middle of a conversation. Two examples:

- "That was a great effect. Log the thought process behind it as a skill."
- "Here is a video of how I set up my files. Watch it and make a skill for it."

**The scope.** A skill is for one project or for all projects:

| Scope | Where it goes | How it lands |
| --- | --- | --- |
| This project | `skills/<name>/` in the project repository, next to `docs/` | `cograph change` commits it on the branch of the thread. The project merge queue merges it, as other work. |
| All projects | `library/<name>/` (section 4.2) | A branch of the library repository. A person approves it before it merges. |

The agent asks the person for the scope when the request does not say it. A house style, a
client rule or a file layout of one job is usually "this project". A technique that does not
depend on the project is usually "all projects". `cograph skills promote <name>` copies a
project skill to the library later, as a new branch of the library.

`cograph skills find` and `cograph skills read` read both places. A project skill comes first
when two skills match.

**Why `skills/` and not `.claude/skills/`.** Each project has `.claude/skills/` already:
`createProject` copies the loop skills there. Claude Code puts the name and description of each
skill in that folder into the context of each agent, in each turn. That is correct for the loop
skills, because each agent needs them. It is not correct for project tool skills: a project can
collect many of them, and then the listing budget drops descriptions (section 1). Thus:

- `.claude/skills/` holds only the loop skills. cograph writes it; an agent does not add to it.
- `skills/` holds the tool skills of the project. Claude Code does not load this folder, on
  purpose. An agent reaches these skills only through `cograph skills find` and `read`, as it
  reaches the library.

**A skill from the work of a thread.** The agent has what it needs in the thread:

- the messages of the person, with the notes and drawovers;
- the change log (`cograph changes`): why each change happened, and which note it answered;
- the scripts that it wrote and ran, and the files that it changed;
- the renders and the approval.

The agent writes a skill that keeps the reasons, not only the steps. For example: "The glow
reads as a light, not a blur, because the core stays sharp and only the outer pass is blurred.
The person asked for less bloom on frame 40, so the outer radius is 0.6 of the first try." The
skill also keeps the scripts and parameters as files, and names the approved render as an
example. `cograph skills new` makes the folder and the `skill.json`, with `source` set to the
thread and its commits.

**A skill from a video.** A person drops a video in the space, or attaches it to a message. The
video already gets a review package: a JPEG for each frame and a contact sheet. The agent:

1. Reads the contact sheet, then the frames where the picture changes (a scene detect with
   ffmpeg finds them).
2. Reads a transcript of the sound. This needs a speech-to-text tool on the server (for example
   `whisper.cpp`). cograph has none yet.
3. Writes the steps, with a frame number for each step, and asks the person about each step
   that the video does not make clear.
4. Writes the skill, and keeps the video as a reference in the asset store.

A skill from a video that sets up files (folder names, file names, project templates) can often
include a script that does the setup. The agent writes that script and runs it once in a scratch
folder to check it.

**Review.** The person who asked reads the skill before it lands. The agent shows `SKILL.md` in
the space of the thread with `cograph show`. The person writes notes on it, as on any other
card. A skill for all projects also needs the approval of a person who can approve library
changes.

## 5. Software discovery

### 5.1 The probe

A new command, `cograph probe`, finds the creative software on one machine and prints an
inventory as JSON. The server runs it on its own machine. Each worker runs it at the start and
each hour, and sends the result with `/api/worker/claim`. Today `info.tools` is a list of
strings (`["cograph-render", "ffmpeg"]` in `cmdWorker`). Keep that list for the render jobs,
and put the inventory, which is an object, in a new field `info.inventory`.

| OS | Commands |
| --- | --- |
| macOS | `system_profiler SPApplicationsDataType -json` (slow, 10–60 s: run it once and cache it), `mdfind "kMDItemCFBundleIdentifier == 'com.adobe.*'"`, `defaults read <app>/Contents/Info.plist CFBundleShortVersionString`. Adobe: `/Library/Application Support/Adobe/Uninstall/*.adbarg`. |
| Windows | The three `Uninstall` registry keys (HKLM, WOW6432Node, HKCU), `winget list`, `Get-AppxPackage`. |
| Linux | `command -v`, `flatpak list --app`, `snap list`, `.desktop` files. |

The probe also reads:

- The versions that matter for the API: the Blender minor version, Resolve Studio or free
  (only Studio has Python from 21.1), the UXP version of Premiere.
- The plugins and fonts: Blender add-ons (ask Blender with `addon_utils.modules()`), the After
  Effects plug-in and `ScriptUI Panels` folders, C4D `plugins`, AAX plug-ins for Pro Tools, and
  the installed font families. A script that uses an effect or a font fails on a worker that
  does not have it.
- The licenses where a command exists: `mx1 license list` for Maxon. Adobe has no license
  command.
- The capacity: the memory, the CPU and GPU, and the number of instances that the worker allows
  for each app (section 6.3).

A table of known apps maps each bundle ID, registry name and executable to one app ID, for
example `com.adobe.AfterEffects`. Match by name when the bundle ID is not in the table.

### 5.2 How the agent uses the inventory

The server keeps the last inventory of each machine. `cograph tools` prints the apps of the
fleet: the machine, the version, the routes, and the free instances. `cograph skills find` gives
the inventory to its subagent, so it can say which skills the fleet can run now.

## 6. App instances on workers

### 6.1 The problem

The agents run on the server. Some work must run in an app: After Effects, Photoshop,
Illustrator, Premiere, Cinema 4D. These apps run on macOS or Windows. `cograph worker` claims
only render jobs today.

### 6.2 Tool jobs

Extend the worker with a second kind of job: a tool job. A tool job runs one script in one app
and returns the outputs.

```
cograph run --app com.adobe.AfterEffects --script tools/swap-text.jsx \
  --in assets/video/plate.mov --out exports/ --timeout 600
```

1. The server puts the job in a queue with the app ID.
2. A worker that has the app and a free instance claims it. The worker downloads the script and
   the inputs from the commit of the thread, as a render job does.
3. The worker gives the job to an instance of the app (section 6.3). The script writes a
   `result.json` and its output files.
4. The worker sends back the outputs, the log, the exit status and a screenshot of the instance
   if the job failed.
5. The outputs go into the worktree and the space of the thread.

Each script is a file in git, so `cograph change` can record the script, the app and its
version in the change log. A reviewer can read it, and a person can run it again.

For a tool with a command-line form (`blender -b`, `c4dpy`, `hython`, `mayapy`, `aerender`), the
job is a process, and parallel jobs are parallel processes. Section 6.3 is for the apps that
need a GUI instance.

### 6.3 Instances for parallel work

A worker keeps a pool of instances for each app:

- **Start.** On macOS, `open -na "Adobe After Effects 2026"` starts a new instance (`-n` makes
  a new instance even when one is open). On Windows, `AfterFX.exe -m` does the same for After
  Effects. Forum reports say that macOS runs more than one instance of After Effects, Premiere
  and Photoshop, and that Photoshop on Windows refuses a second instance (it holds a system
  mutex). Test each app on each OS before a skill depends on it.
- **Address one instance.** `osascript -e 'tell application "…"'` cannot choose between two
  instances of one app. Thus each instance runs a small host script that cograph installs:
  - After Effects, Photoshop and Illustrator run each script in their `Startup` scripts folder
    when they start. The host script takes a free slot (a lock file), then checks the folder
    `~/.cograph-worker/instances/<app>/<slot>/inbox/` for jobs on a timer (After Effects:
    `app.scheduleTask`), runs each job, and writes the result to `outbox/`.
  - Premiere has no startup scripts folder (unverified), so its host is a small UXP plugin
    that does the same.
  - The worker then knows which instance has which job, with no MCP and no open port.
- **Capacity.** The worker allows a maximum number of instances for each app (in its config),
  and it starts a new one only when the free memory is more than the measured need of one
  instance. A new instance starts slowly, so the worker keeps warm instances and stops an
  instance after an idle time.
- **Isolation.** Each job opens a working copy of the project in its job folder and closes it
  at the end. A job never saves over a file of a person.
- **Failure.** Each script turns off dialogs (After Effects: `app.beginSuppressDialogs()`;
  Photoshop: `app.displayDialogs = DialogModes.NO`). A watchdog stops an instance that does not
  answer before the timeout, takes a screenshot, and starts a new instance for the next job.
- **Settings.** The host installer turns on "Allow Scripts to Write Files and Access Network" in
  After Effects. Without it, the host script cannot read the inbox.

### 6.4 Cloud apps

For a cloud app, use its REST API from a script first: Frame.io V4 (comments with a frame and a
drawing), the Canva Connect API, the Figma REST API (read files, write comments and variables).
The Figma REST API cannot make nodes. To write to a Figma canvas, use the Figma Plugin API in
one of two ways: a cograph Figma plugin as a host (as in section 6.3), or the `use_figma` tool
of the official Figma MCP, which runs Plugin API code. This is the one place where an MCP may be
the simplest route. Keep the token of each person as a secret on the server, not in the project.

### 6.5 Computer use (the last route)

Use computer use only when no file, headless or script route can do the work. Examples: a
dialog that no script reaches, an Avid bin operation, Logic Pro.

- Read the accessibility tree first, with a script on the worker: JXA and System Events on
  macOS, UI Automation through `pywinauto` on Windows. The tree costs fewer tokens than a
  screenshot and does not break when a window moves.
- Use screenshots and clicks after that. Return each screenshot at 1280×800 or less, and zoom
  into a region.
- Read the state of an app through its script API when it has one (the layer list, the
  playhead). Use screenshots only to check a result.
- Before each action, look for a modal dialog: a license prompt, missing fonts or footage,
  crash recovery.

### 6.6 Safety on the machine of a person

A tool job changes a real app on a machine that a person can use. Thus:

- **Ask the person first.** When a worker joins with apps, the person allows tool jobs for each
  app, and can stop them.
- **Work on a copy.** A job opens a working copy of the project in its job folder. It never
  saves over the file of the person.
- **Keep it in a dedicated account if you can.** A separate macOS or Windows user account, or a
  render machine, keeps the files and the passwords of the person out of reach. It also keeps
  the instances of cograph away from the windows of the person.
- **Licenses.** A tool job uses the license of the person who owns the worker. Ask the person to
  allow this once, when the worker joins.

## 7. The plan for code changes

Each step ends with something that a person can use. Steps 1 to 3 need no macOS or Windows
worker.

1. **The library and the skill commands.**
   - Add `library/` with `skill.json` for each skill, and a build step that writes
     `catalog.json`.
   - Add `src/server/skills.ts`: read the catalog, and run the finder subagent (a small model,
     `Read`, `Glob` and `Grep` only, with the small model of `title.ts`).
   - Add the routes in `src/server/routes/skills.ts`, and the commands `cograph skills find`,
     `read` and `list`.
   - Change `templates/skills/cograph/SKILL.md` and `preamble()` in `src/server/agent.ts`: when a
     request names an app, run `cograph skills find`.
2. **File-route skills.** The skills of section 4.4, with tests and fixtures in each skill
   folder: a Premiere FCP7 XML and an OTIO export, an AAF, a PSD, a `.usda`. Start with
   `premiere-interchange`, and add the pointers between it and `nle-interchange` (section 4.5).
3. **The probe.** Add `src/node/probe.ts` with one function for each OS, and the table of known
   apps in `src/node/apps.ts`. Add `cograph probe`. Send the result from `cmdWorker` in
   `info.inventory`, keep it in the `workers` table, and add `cograph tools`. Test the parsers with
   saved output of `system_profiler` and of the registry.
4. **Tool jobs.** Add a `tool_jobs` table and the routes `/api/tool/claim`, `/source`, `/result`
   and `/fail` next to the render routes. Add `cograph run`. In the worker, run command-line
   tools as processes (a new `src/node/runners.ts`).
5. **App instances.** Add the instance pool to the worker (`src/node/instances.ts`): start with
   `open -na` or `-m`, the slot lock files, the inbox and outbox, the memory check, the
   watchdog. Add the host scripts in `library/hosts/` (After Effects first) and an installer
   (`cograph worker --install-hosts`). Then write `aftereffects-jsx`, with a test project.
6. **Skill authoring.**
   - `cograph skills new <name> --scope project|all`, which makes the folder and `skill.json`.
     Project skills go in `skills/` of the project, not in `.claude/skills/` (section 4.7),
     and land with `cograph change`.
   - `cograph skills promote <name>`, which copies a project skill to a branch of the library.
   - Make `cograph skills find` and `read` read the project skills too.
   - A text in the `cograph` skill on how to write a skill from a thread and from a video
     (section 4.7), and a speech-to-text tool on the server for the sound of a video.
   - A `skill` thread kind that works in the library repository, and the scout subagent of
     section 4.6.
7. **Cloud apps.** Tokens for each person on the server. Frame.io first (REST), then Figma.
8. **Computer use.** Accessibility scripts on the worker, then screenshots and clicks, with the
   same approval as tool jobs. Put each screenshot of an action in the space of the thread, so a
   person can see what the agent did.

### Changes to the design

This pull request changes [DESIGN.md](../DESIGN.md) section 7 to this model: the loop skills
stay Claude Code skills in each project, the tool skills are a library behind `cograph skills`,
and tier C apps can run scripts in an instance on a worker.

## 8. Open questions

- **Who approves a skill for all projects?** Any person of the fleet, or only some? The MVP
  has no roles, so at first any person can approve it.
- **One repository or two?** Start with `library/` in cograph. Move it to a second repository
  when skills change on a different schedule from the code.
- **The queue for one app.** Many threads can ask for the After Effects of one worker. One queue
  for each app, in the order of the requests, is the simple answer. Measure how many instances
  a typical worker can run.
- **Instance limits.** Test `open -na` and `-m` for each app on each OS, and test whether a
  second instance needs a second license seat.
- **Adobe local MCP.** The private beta starts in early 2027. When it ships, compare it with the
  host scripts of step 5. Keep the host scripts if they do the same work.
- **Check before use.** Many facts here have the mark "(unverified)", for example the Premiere
  host and the Illustrator MCP tools. Check each one when its step starts.

## 9. Sources

The tables link the main repositories. Other sources:

- Adobe: [Adobe for creativity connector](https://blog.adobe.com/en/publish/2026/04/28/adobe-for-creativity-connector),
  [MAX 2026 announcements](https://news.adobe.com/news/2026/11/adobe-powers-new-era-of-creativity),
  [UXP comes to flagship apps](https://blog.developer.adobe.com/en/publish/2026/09/investing-in-the-future-of-creative-cloud-extensibility-uxp-comes-to-our-flagship-applications),
  [UXP in After Effects beta](https://blog.developer.adobe.com/en/publish/2026/11/uxp-plugin-support-comes-to-after-effects-public-beta-now-open),
  [Premiere UXP reference](https://developer.adobe.com/premiere-pro/uxp/ppro-reference/),
  [Photoshop API](https://developer.adobe.com/firefly-services/docs/photoshop/guides/edit-text/),
  [Media Encoder UXP](https://developer.adobe.com/media-encoder/uxp/media-encoder-api/render-queue/),
  [Substance Painter remote scripting](https://experienceleague.adobe.com/en/docs/substance-3d-painter/using/scripting-and-development/scripts-and-plugins/remote-control-with-scripting).
- App instances: [multiple instances of After Effects](https://aejuice.com/blog/open-multiple-after-effects/),
  [a second instance of Premiere Pro](https://ukjoncollins.com/filmmaking-blog/post/how-to-run-a-second-instance-of-premiere-pro/),
  [two instances of Photoshop](https://community.adobe.com/t5/photoshop-ecosystem-discussions/how-to-run-two-instances-of-photoshop-simultaneously/m-p/9444892).
- 3D: [Claude for Creative Work](https://www.anthropic.com/news/claude-for-creative-work),
  [Blender Lab MCP](https://www.blender.org/lab/mcp-server/),
  [C4D MCP](https://help.maxon.net/c4d/en-us/Content/html/What_is_an_MCP_Server.html),
  [Maya MCP](https://blogs.autodesk.com/media-and-entertainment/2026/11/18/whats-new-in-ai-more-of-what-energizes-you-less-of-what-drains-you-with-autodesk-assistant-and-mcp-servers/),
  [Houdini RPC](https://www.sidefx.com/docs/houdini/hom/rpc.html),
  [Unreal MCP](https://dev.epicgames.com/documentation/unreal-engine/working-with-pcg-and-llms-using-unreal-mcp-in-unreal-engine),
  [Unity CLI](https://docs.unity.com/en-us/unity-cli/replace-mcp-server-unity-cli),
  [TDMCP](https://github.com/TouchDesigner/TDMCP),
  [Spline MCP](https://docs.spline.design/generate/spline-mcp-server).
- Editorial and audio: [Resolve 21.1](https://www.blackmagicdesign.com/media/partial/release/20260908-03),
  [Frame.io MCP](https://developer.frame.io/platform/docs/mcp/frame-io-mcp),
  [OTIO adapters](https://opentimelineio.readthedocs.io/en/latest/tutorials/adapters.html),
  [FCP release notes](https://support.apple.com/en-us/102825),
  [PTSL](https://developer.avid.com/scripting/),
  [Ableton Extensions SDK](https://www.ableton.com/en/blog/introducing-extensions-sdk/),
  [DAWproject](https://github.com/bitwig/dawproject).
- Design: [Figma MCP](https://developers.figma.com/docs/figma-mcp-server/),
  [Penpot MCP](https://help.penpot.app/mcp/), [Sketch MCP](https://www.sketch.com/docs/mcp-server/),
  [Rive MCP](https://rive.app/docs/editor/ai/mcp), [Rive CLI](https://rive.app/docs/cli/getting-started),
  [LottieFiles Creator MCP](https://docs.lottiefiles.com/en/creator-mcp),
  [Cavalry CLI status](https://cavalry.studio/docs/applications/cavalry-cli/),
  [Jitter MCP](https://jitter.video/changelog/2026-10-20-jitter-mcp/).
- Skills, MCP and computer use: [Agent Skills specification](https://agentskills.io/specification),
  [Claude Code skills](https://code.claude.com/docs/en/skills),
  [Agent SDK skills](https://code.claude.com/docs/en/agent-sdk/skills),
  [Agent SDK plugins](https://code.claude.com/docs/en/agent-sdk/plugins),
  [Agent SDK MCP](https://code.claude.com/docs/en/agent-sdk/mcp),
  [plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces),
  [MCP streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http),
  [Docker MCP Toolkit](https://docs.docker.com/ai/mcp-catalog-and-toolkit/toolkit/),
  [Snyk ToxicSkills](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/),
  [skill security guidance](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview#security-considerations),
  [computer-use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool),
  [Claude Code computer use](https://code.claude.com/docs/en/computer-use).
