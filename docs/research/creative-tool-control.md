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

- **Vendors ship MCP servers now, but most of them need the GUI app.** Cinema 4D 2026.4,
  Illustrator (Beta) 30.4, Maya 2027.3 (tech preview), Unreal 5.8, TouchDesigner (TDMCP),
  Rive, Sketch, Affinity and Resolve Studio 21.1 have a local MCP in the running app. These
  servers are good for one agent that works live with a person. They do not scale to many
  parallel agents.
- **Hosted MCP servers need no local app.** Figma (`use_figma` writes to the canvas),
  LottieFiles Creator, Frame.io, Spline, Canva, Jitter and Excalidraw run in the cloud. They
  need OAuth tokens for each person, and some of them count credits or calls.
- **Adobe has no local MCP yet.** The Claude connector "Adobe for creativity" works at the
  level of Express and Firefly. Adobe announced a local MCP for Photoshop, Illustrator,
  Premiere and After Effects at MAX on 2026-11-10, with a private beta in early 2027. Until
  then, the most reliable route is an ExtendScript (JSX) file that an outside process sends
  into the app.
- **Many formats are files that an agent can write on the Linux server, with no app:** OTIO,
  FCP7 XML, FCPXML, AAF, EDL, ALE, PSD (with limits), SVG, USD, `.nk`, `.ma`, `.rpp`,
  DAWproject, Lottie, dotLottie, Rive RML, Sketch, Penpot, IDML, MOGRT parameters. This is the
  cheapest and safest route, and cograph can use it now.
- **Community skills are a security risk.** The Snyk ToxicSkills audit (February 2026) found
  flaws or prompt injection in about 37% of 3,984 public skills, and 76 malicious payloads.
  cograph runs agents with `bypassPermissions`. Thus cograph must not install a community
  skill or MCP that a person did not review and pin.
- **Too many skills hurt.** Claude Code gives the skill listing a budget. When the listing is
  too long, it drops descriptions, and those skills do not trigger. Thus give each thread only
  the skills for the software that the fleet has.

## 2. Five routes to control a tool

An agent uses the first route that works, in this order:

| Route | What the agent does | Where it runs | Example |
| --- | --- | --- | --- |
| 1. File | Write or change a project file or an interchange file. A person or a tool opens it. | The server (Linux) | Python with `opentimelineio` changes a Premiere OTIO export and adds markers. |
| 2. Headless | Run the command-line form of the tool. | Server or worker | `blender -b -P build.py`, `aerender`, `hython`, `nuke -x`, `reaper -renderproject`. |
| 3. Script into the app | Send a script into a running app and read a JSON result. | The workstation | `osascript -e 'tell application "Adobe After Effects 2026" to DoScriptFile "/x.jsx"'`, `AfterFX.exe -r x.jsx`, COM `Photoshop.Application.DoJavaScriptFile`. |
| 4. MCP | Call the tools of an MCP server in the app or in the cloud. | Workstation or cloud | C4D MCP on port 5556, `https://mcp.figma.com/mcp`, TDMCP on port 13316. |
| 5. Computer use | Read the accessibility tree, then take screenshots and click. | The workstation | Windows-MCP (UI Automation), MacOS-MCP (AX API), the Claude computer-use tool. |

Routes 1 and 2 give a result that git can store and a reviewer can read. Prefer them. Routes 3
to 5 change state in an app on the machine of a person, so they need a working copy of the
project and the approval of that person (section 6).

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
| [anthropics/skills](https://github.com/anthropics/skills) | Anthropic skills (documents, examples). | Trusted. |
| `claude-plugins-official` | The official Claude Code marketplace. It has the Epic, Unity, Figma and Adobe plugins. | Trusted vendor plugins. |
| Vendor repos | Remotion (`remotion-dev/skills`), Figma, TouchDesigner, LottieFiles. | Trusted after a review. |
| [mcp.film](https://mcp.film/) | A curated list of 189 MCP servers for film, VFX and creative tools, with `/api/registry.json`. | A data source for the catalog in section 4. |
| [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io) | The official MCP registry (preview). | Namespace check for a server. |
| Docker MCP Catalog | Signed images with a sandbox (no network or file access by default). | The safest way to run a community MCP on the server. |
| skills.sh, claude-plugins.dev, SkillsMP | Large indexes with little curation. | Discovery only. Do not install from them without a review. |

## 4. The skill library

### 4.1 One library for each server, not one copy for each project

Today, `createProject` copies `templates/skills/` into each project at `.claude/skills/`. That
is correct for the skills of the cograph loop. It is not correct for a library of a hundred
tool skills:

- The listing budget drops descriptions when there are too many skills.
- A copy in each project gets old.
- A person must review each skill once, not once for each project.

Put the tool skills in one library on the server, at `~/.cograph/library/`, in the Claude Code
marketplace format:

```
~/.cograph/library/
  .claude-plugin/marketplace.json      the catalog: one entry for each plugin, pinned by sha
  plugins/
    aftereffects/                       a plugin: skills/, scripts/, .mcp.json, cograph.json
      .claude-plugin/plugin.json
      skills/ae-jsx/SKILL.md
      skills/ae-render/SKILL.md
      cograph.json
    premiere-interchange/
    figma/
    ...
```

The marketplace format already has pins (`sha`, `sha256`), a validator
(`claude plugin validate`) and a person can open it in plain Claude Code. The Agent SDK takes
a local plugin with `plugins: [{ type: "local", path }]`, and it adds a plugin to a running
session with `q.reloadPlugins({ addPlugins: [...] })` (SDK 0.3.301 or later; cograph has
`^0.3.331`).

### 4.2 What cograph needs to know about each plugin

Claude Code does not read `cograph.json`. cograph reads it to match a plugin to the software
of the fleet:

```json
{
  "apps": ["com.adobe.AfterEffects"],
  "minVersion": "25.0",
  "os": ["darwin", "win32"],
  "routes": ["file", "headless", "script"],
  "runsOn": "workstation",
  "license": "seat",
  "trust": "reviewed",
  "source": { "repo": "aedev-tools/adobe-agent-skills", "sha": "<40 characters>" },
  "reviewedBy": "dylan",
  "reviewed": "2026-11-25"
}
```

- `runsOn` is `server` (file and headless routes on Linux), `worker` (headless on a worker of
  the right OS) or `workstation` (a running app on the machine of a person).
- `trust` is `cograph` (written here), `vendor`, `reviewed` or `unreviewed`. cograph gives a
  thread only `cograph`, `vendor` and `reviewed` plugins.

### 4.3 The first plugins to write

Write the file-route plugins first. They run on the Linux server now, they need no license,
and they answer the example in the request ("write Python to process a Premiere XML"):

| Plugin | Skills | Route |
| --- | --- | --- |
| `premiere-interchange` | Read and change OTIO and FCP7 XML from Premiere: reorder clips, add markers, conform media, change speed. Write an XML for Premiere to import. | file |
| `avid-interchange` | AAF (`pyaaf2`), ALE, EDL; read AVB bins (`pyavb`). | file |
| `fcpxml` | Write FCPXML 1.15 directly. | file |
| `psd-build` | Make a layered PSD with `ag-psd` (Node, the same language as cograph) or `psd-tools`. | file |
| `svg-vector` | SVG for Illustrator and Figma; Inkscape for PNG and PDF. | file, headless |
| `usd-scene` | `.usda` with `usd-core`: cameras, transforms, animation, for Blender, C4D, Houdini, Maya and Unreal. | file |
| `nuke-script` | Write `.nk` text. | file |
| `reaper-session` | Write `.rpp`; render with REAPER under Xvfb. | file, headless |
| `rive-rml` | Write RML and build with the Rive CLI. | file, headless |
| `mogrt-params` | Read `definition.json` of a MOGRT; write nexrender jobs. | file |

Then the script-route plugins (section 5): `aftereffects`, `photoshop`, `illustrator`,
`premiere-bridge`, `c4d`, `blender-live`, `resolve`, `protools`, `cavalry`. Then the hosted
MCP plugins: `figma`, `frameio`, `lottiefiles`, `spline`.

## 5. Software discovery

### 5.1 The probe

A new command, `cograph probe`, finds the creative software on one machine and prints an
inventory as JSON. The server runs it on its own machine. Each worker runs it at the start and
each hour, and sends the result with `/api/worker/claim` (the field `info.tools` exists
already).

| OS | Commands |
| --- | --- |
| macOS | `system_profiler SPApplicationsDataType -json` (slow, 10–60 s: run it once and cache it), `mdfind "kMDItemCFBundleIdentifier == 'com.adobe.*'"`, `defaults read <app>/Contents/Info.plist CFBundleShortVersionString`. Adobe: `/Library/Application Support/Adobe/Uninstall/*.adbarg`. |
| Windows | The three `Uninstall` registry keys (HKLM, WOW6432Node, HKCU), `winget list`, `Get-AppxPackage`. |
| Linux | `command -v`, `flatpak list --app`, `snap list`, `.desktop` files. |

The probe also reads:

- The versions that matter for the API: Blender minor version, C4D 2026.4 or later (for its
  MCP), Resolve Studio or free (Studio only has Python from 21.1), Illustrator Beta 30.4 or
  later.
- The plugins: Blender add-ons (ask Blender with `addon_utils.modules()`), After Effects
  plug-in and `ScriptUI Panels` folders, C4D `plugins`, AAX plug-ins for Pro Tools.
- The licenses where a command exists: `mx1 license list` for Maxon. Adobe has no license
  command.
- The open MCP ports on 127.0.0.1 (5556 C4D, 9876 Blender, 13316 TouchDesigner, 9791 Rive,
  31126 Sketch, 31416 PTSL, 8000 Unreal). An open port tells the agent that the live route is
  ready now.

A table of known apps maps each bundle ID, registry name and executable to one app ID, for
example `com.adobe.AfterEffects`. Match by name when the bundle ID is not in the table.

### 5.2 From the inventory to the skills of a thread

1. The server keeps the last inventory of each machine.
2. At the start of a session, the server matches the inventory against `cograph.json` of each
   plugin in the library. A plugin with `runsOn: server` is always on. A plugin with
   `runsOn: worker` or `workstation` is on when one machine of the fleet has the app.
3. The server gives the matched plugins to `query()` with `plugins`.
4. `cograph tools` lists the apps of the fleet, the machine of each app, its routes and its
   plugin. The preamble tells the agent to run it when a task names a tool.
5. `cograph skills add <plugin>` adds one plugin to the running session through
   `reloadPlugins`. The agent uses it when a person names a tool that is not on.

## 6. Work on a workstation

### 6.1 The problem

The agents run on the server. The GUI apps run on the machines of people, on macOS or Windows.
`cograph worker` claims only render jobs today.

### 6.2 Tool jobs (the first step)

Extend the worker with a second kind of job: a tool job. A tool job runs one script with one
app and returns the outputs.

```
cograph run --app com.adobe.AfterEffects --script tools/swap-text.jsx \
  --in assets/video/plate.mov --out exports/ --timeout 600
```

1. The server puts the job in a queue with the app ID.
2. A worker that has the app claims it. The worker downloads the script and the inputs from the
   commit of the thread, as a render job does.
3. The worker runs the script with the route of the app: `osascript` and `DoScriptFile` on
   macOS, `AfterFX.exe -r` or COM on Windows, `blender -b`, `c4dpy`, and so on. A script writes
   a `result.json` and its output files.
4. The worker sends back the outputs, the log, the exit code and a screenshot of the app if the
   job failed.
5. The outputs go into the worktree and the space of the thread.

Each job is a file in git, so `cograph change` can record the script, the app and its version
in the change log. A reviewer can read it, and a person can run it again.

### 6.3 An MCP relay (the second step)

Some work needs many small live calls: a vendor MCP in C4D, Illustrator Beta, Unreal or
TouchDesigner. For this work, the worker relays the MCP of the app to the server:

- The worker opens an outbound WebSocket to the server. No port opens on the workstation.
- The worker connects to the local MCP of the app (for example `127.0.0.1:5556`) with the
  token of the app, which stays on the workstation.
- On the server, an in-process SDK MCP server (`createSdkMcpServer`) gives the tools of the app
  to the thread as `mcp__<machine>_<app>__*`, and sends each call through the WebSocket.

This is safer than a public MCP port on the workstation. The MCP specification also requires a
server to check `Origin` and to take the token only in the `Authorization` header.

### 6.4 Hosted MCP servers

Figma, Frame.io, LottieFiles, Spline and Canva run in the cloud. The Agent SDK does not run an
OAuth flow, so cograph must:

1. Let a person connect an account in the client (an OAuth flow on the server).
2. Keep the token as a secret for that person, not in the project.
3. Give the server to a thread in `mcpServers` with the token in `headers`, only when the person
   who writes to the thread has connected that account.

### 6.5 Computer use (the last route)

Use computer use only when no file, headless, script or MCP route exists. Examples: a
dialog in Media Encoder, an Avid bin operation, Logic Pro.

- Run an accessibility MCP on the worker first: [Windows-MCP](https://github.com/CursorTouch/Windows-MCP)
  (UI Automation) or [MacOS-MCP](https://github.com/CursorTouch/MacOS-MCP) (AX API). The
  accessibility tree costs fewer tokens than a screenshot and does not break when a window
  moves.
- Use screenshots and clicks after that. Relay them as in section 6.3. Return each screenshot
  as MCP image content at 1280×800 or less, and zoom into a region.
- Read the state of an app through its script API when it has one (the layer list, the
  playhead). Use screenshots only to check a result.
- Before each action, look for a modal dialog in the accessibility tree: a license prompt,
  missing fonts or footage, crash recovery.

### 6.6 Safety on the machine of a person

A tool job or an MCP call changes a real app on a machine that a person uses. Thus:

- **Ask the person first.** The worker shows a prompt the first time a thread asks for live
  control of an app. The person allows it for that thread, and can stop it.
- **Work on a copy.** A script opens a working copy of the project in a folder of the job. It
  never saves over the file of the person.
- **One agent for each app instance.** The live routes run on the main thread of the app. Do
  not send two calls at the same time to one instance.
- **Keep it in a dedicated account if you can.** For computer use, a separate macOS or Windows
  user account, or a virtual machine, keeps the files and the passwords of the person out of
  reach.
- **Do not trust community code.** Install a community skill or MCP only after a review, and pin
  it by SHA. Turn off the telemetry of a server (ableton-mcp has it on by default). Run a
  community MCP on the server in a Docker sandbox when it does not need a GUI.

## 7. The plan for code changes

Each step ends with something that a person can use. Steps 1 and 2 need no workstation.

1. **File-route skills.** Add the plugins of section 4.3 to `templates/library/`. Each one has
   tested Python or Node scripts and a `cograph.json`. Add `test/` fixtures: a Premiere FCP7
   XML and an OTIO export, an AAF, a PSD, a `.usda`. Start with `premiere-interchange`, because
   it answers the example in the request.
2. **The library and skill selection.**
   - Add `src/server/library.ts`: read `marketplace.json` and each `cograph.json`, check the
     pins, and choose the plugins for a session.
   - In `src/server/agent.ts`, give the chosen plugins to `query()` with `plugins`.
   - Add the commands `cograph skills` (list) and `cograph skills add <plugin>`
     (`reloadPlugins`), with a route in `src/server/routes/`.
   - Add a line to `preamble()` that tells the agent to run `cograph tools` when a task names a
     tool.
   - Keep the six loop skills in `templates/skills/`, copied into each project as now.
3. **The probe.** Add `src/node/probe.ts` with one function for each OS and a table of known
   apps in `src/node/apps.ts`. Add `cograph probe`. Send the result from `cmdWorker` in
   `info.tools`, store it in the `workers` table, and add `cograph tools`. Test the parsers
   with saved output of `system_profiler` and of the registry.
4. **Tool jobs.** Add a `tool_jobs` table and the routes `/api/tool/claim`, `/source`,
   `/result` and `/fail`, next to the render routes in `src/server/routes/workers.ts`. Add
   `cograph run`. In the worker, add one runner for each route (`osascript`, `AfterFX -r`, COM,
   `blender -b`, `c4dpy`) in a new module `src/node/runners.ts`. Then write the script-route
   plugins of section 4.3 (After Effects first, then Photoshop, Illustrator and Blender).
5. **Hosted MCP servers.** Store OAuth tokens for each person on the server. Give `mcpServers`
   with the token to a thread. Start with Figma and Frame.io.
6. **The MCP relay.** A WebSocket from the worker, and an SDK MCP server for each relayed app.
   Start with the C4D MCP and the Blender Lab MCP. Add the approval prompt of section 6.6 in the
   worker.
7. **Computer use.** Relay Windows-MCP or MacOS-MCP through the same channel, with the same
   approval. Put each screenshot of an action in the space of the thread, so a person can see
   what the agent did.

### Changes to the design

- [DESIGN.md](../DESIGN.md) section 7 says "The default skills ship as a Claude Code plugin".
  This note keeps that idea and adds the library of section 4: a marketplace on the server, and
  plugins chosen by the probe.
- Tier C in DESIGN.md says "the agent writes an interchange file and a person opens it". With
  tool jobs and the MCP relay, many tier C apps (Premiere, Photoshop, Illustrator, Pro Tools)
  become "live on a workstation, with approval". The file route stays the default.
- The MVP runs agents with `bypassPermissions`. This is acceptable for the six cograph skills.
  It is not acceptable for community code. Step 2 gives only `cograph`, `vendor` and `reviewed`
  plugins to a thread. Later, consider a `canUseTool` callback for the tools of a relayed MCP.

## 8. Open questions

- **Who reviews a skill?** One person for each server, or each project? A review is a pin move
  in `marketplace.json`; it can go through the merge queue like other changes.
- **Where do workstation jobs queue?** Many threads can ask for the one After Effects of one
  person. One queue for each app instance, in the order of the requests, is the simple answer.
- **Adobe local MCP.** The private beta starts in early 2027. When it ships, test it against the
  JSX route of step 4, and keep the route that is more reliable.
- **Licenses.** A tool job on the machine of a person uses the license of that person. Ask the
  person to allow this once, when the worker joins.
- **Check before use.** Many facts here have the mark "(unverified)", for example the Premiere
  bridge, the Maya MCP approval, and the Illustrator MCP tools. Check each one when its step
  starts.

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
