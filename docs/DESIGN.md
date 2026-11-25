# cograph design

cograph is a system for motion-graphics (mograph) work with many agents and many people.
Agents do the work in threads. Each thread has its own git worktree. A second agent reviews
each result, and then a person reviews it in a media viewer. Then the person approves it or
writes notes on the frames.

cograph is a fork of [covey](https://github.com/dylandotfarm/covey). Covey does this loop for
code: thread, branch, pull request, automated review, merge. cograph does the same loop for
boards, shots, sequences, sound and edits. The artifact of a covey thread is a diff. The
artifact of a cograph thread is a diff plus the media that the diff renders.

This document is a first proposal. The research behind it is in `docs/research/`:

| Report | Question |
| --- | --- |
| [covey-architecture.md](research/covey-architecture.md) | Which parts of covey to keep, change, or replace |
| [interchange-formats.md](research/interchange-formats.md) | Which open formats to use, and whether to make our own |
| [headless-tools-and-skills.md](research/headless-tools-and-skills.md) | Which tools run headless, and the default skill set |
| [review-ui.md](research/review-ui.md) | The desktop UI, video playback, annotation and boards |
| [version-control.md](research/version-control.md) | How to track versions of the source: snapshots, a change log, or both |

## 1. Goals

- Run many agents at the same time on one project. Each agent works on one task in one
  worktree, and renders without a GUI where possible.
- Keep the project source in git as text, so that each change by an agent is a readable diff.
- Make review the center of the product. A person can play, scrub, step, compare and draw on
  every render, and each note goes back to the agent as a message.
- Let several people work on one project at the same time. One person makes reference files
  in After Effects, one edits the script with an agent, and one uploads reference sound.
- Let a user add tools to a project as skills, with no change to cograph.

Non-goals for the first version:

- A replacement for After Effects, Blender or an editor. cograph drives these tools; it does
  not edit pixels itself.
- A public product. The repository is private, and it stays private until the owner decides.

## 2. The shape of the system

```
                    ┌──────────────────────────────┐
  cograph (client)  │  cograph --serve (server)    │   render workers
  ┌──────────────┐  │                              │   ┌──────────────┐
  │ desktop app  │◄─┼─► daemon: projects, threads, │◄─►│ worker: GPU, │
  │ egui + wgpu  │  │   users, reviews, notes      │   │ licensed DCC │
  └──────────────┘  │ ► agent sessions (Agent SDK) │   │ tools, caches│
  ┌──────────────┐  │ ► git: repos and worktrees   │   └──────────────┘
  │ web (later)  │◄─┼─► asset store (by hash)      │   ┌──────────────┐
  └──────────────┘  │ ► render queue, license pool │◄─►│ worker ...   │
                    └──────────────────────────────┘   └──────────────┘
```

- **`cograph --serve`** starts the server for a studio or a team. It holds the projects, the
  threads, the user accounts, the asset store and the render queue. It runs the agent
  sessions, as the covey daemon does.
- **`cograph`** starts the client. The client connects to one or more servers. It shows the
  projects on the left, the threads of each project below the project, and the conversation
  and the media of the open thread on the right.
- **`cograph --worker <server>`** starts a render worker. A worker tells the server which
  tools, licenses and GPUs it has. The server sends render jobs only to a worker that can do
  them. This is how a Windows machine with After Effects joins a Linux server.

### What changes from covey

| Part of covey | In cograph | Why |
| --- | --- | --- |
| Protocol: JSON on one WebSocket, replay on reconnect | Keep | It works, and the Rust client already speaks it |
| Agent sessions (`claude.ts`, `sessionStore.ts`, `auth.ts`) | Keep, with small changes | Resume, approvals and token recovery are hard to write again |
| Daemon engine (`engine.ts`) | Replace, with parts copied | It is one file of 4,400 lines for one user and GitHub pull requests. Copy its session, timer and approval logic into smaller modules |
| Secrets, redaction, timers, skill plugin delivery | Keep | No change is necessary |
| Pull request watch and automated reviewer | Change | The events are "render done" and "review note", not only CI results |
| Machine resource probe (`resources.ts`) | Change | It becomes the worker probe for GPUs, tools and licenses |
| Upload and file routes | Change | Renders are larger than the covey limits; media goes to a store by hash |
| Tailscale `whois` auth, fleets, thread moves | Replace | Covey has one owner. cograph has users, roles and one server |
| TUI in the terminal | Remove in option A, keep in option B | A terminal cannot play video. Option B keeps the TUI and opens media in a separate window (see section 6) |
| Rust desktop client | Change | Keep `covey-client` and `covey-protocol`. Keep `covey-grid` for the TUI look. Write a new app crate on egui with wgpu, with pixel panes for media (see section 6) |

[covey-architecture.md](research/covey-architecture.md) section 5 lists the files to copy
first.

### Users

A project has members. Each member has a role:

- **Owner:** manages members, skills, workers and the license pool.
- **Artist:** starts threads, talks to agents, uploads references, writes notes.
- **Reviewer:** writes notes and approves. A reviewer starts no threads.

A thread has one person who started it, but every member can read it, and an artist can
write to it. Covey never tested many writers on one agent session. The server must put the
messages of all writers into one queue per thread, and must show the name of the writer on
each message.

## 3. Concepts

| Term | Meaning |
| --- | --- |
| Project | One git repository and its asset store |
| Thread | One agent session on one branch in one worktree, for one task |
| Board | An infinite canvas of frames: storyboards, style frames, references |
| Shot | A short piece of animation with its own source and its own render |
| Sequence | An ordered list of shots, with sound |
| Edit | The full timeline: sequences, sound and titles |
| Version | A numbered save point of the source, like "Increment and Save" in After Effects |
| Change | One recorded change to the source: who made it, why, and which files it read and wrote |
| Render | The media that one version makes. A render is not under version control |
| Review package | A render plus its proxy, contact sheet, waveform and manifest |
| Note | A comment on a frame or a frame range, with an optional drawing |
| Pass | One round of notes and the answer of the agent to them |
| Approval | The decision that a render or a board is final for now |

## 4. The workflow

The workflow follows the order of a usual mograph job. Each step is one or more threads.

1. **Brief and script.** A person writes the brief. An agent helps with the script and with a
   shot list. The output is text in git.
2. **Boards.** An agent makes a board: one frame for each shot, with notes on motion and
   timing. A person reviews the board, draws on the frames and writes notes. The agent does
   a new pass. The person approves the board.
3. **Shots.** cograph makes one thread for each approved frame of the board. Each agent
   builds its shot with the skills of the project, and renders a draft. The automated
   reviewer checks the draft. A person reviews it.
4. **Sequences and sound.** An agent assembles approved shots into a sequence. Other threads
   make or place sound: music, effects, voice.
5. **Edit and delivery.** An agent assembles the edit and renders the deliverables. It also
   writes OTIO, FCPXML or AAF files, so that an editor can finish the work in Premiere,
   Resolve or Avid.

Each step can start again. A note on a sequence can open a new pass on a shot.

### The review loop

The covey loop is: open a pull request, the checks run, a reviewer agent reads the diff, a
person merges. The cograph loop adds media to each step:

1. The agent commits and asks for a render with `cograph render`.
2. The server sends the job to a worker. The worker renders and makes a review package.
3. The **automated checks** run on the package: black frames, frozen frames, the frame count,
   the frame rate, loudness and true peak, and a frame comparison with the last approved
   render.
4. The **reviewer agent** reads the diff, the contact sheet, the board frame for the shot and
   all open notes. It approves, or it writes notes on frames, as a person does.
5. A **person** reviews the render in the client and approves it or writes notes.
6. Each note goes to the thread as a message, with the frame number and an image of the
   drawing on the frame. The agent answers with a new commit. This starts the next pass.

An approval puts the branch of the thread into the merge queue of the project (see section
8). The rule from covey stays: no agent merges unless a person said so. The approval of a
person is that permission.

## 5. The project format

The research recommends a thin source format of our own that compiles to the open standards.
No single standard covers mograph. USD has no model for 2D layers, text, masks or edits.
Lottie, OTIO and DAWproject each cover one area. The binary formats of the big tools
(`.aep`, `.blend`, `.c4d`) do not give useful diffs.
See [interchange-formats.md](research/interchange-formats.md).

The rules of the format:

- One file for each entity (a shot, a layer, a clip, a cue). The file name is a stable ID.
- Canonical JSON: a fixed key order, a fixed number format, and one keyframe on each line.
  `cograph fmt` writes this form, so two agents never make a diff from formatting alone.
- Time is a rational number (frames over a rate), as in OTIO.
- A binary asset (an image, a `.blend`, an EXR sequence, a WAV) is not in git. The asset
  manifest in git names it by its content hash (see section 8).
- Each author can write a layer of overrides, as in USD. An explicit layer order decides which
  value wins. This removes many merge conflicts between people.
- A git merge driver and `textconv` drivers make merges and diffs readable.

The compile targets:

| Area | Target |
| --- | --- |
| 2D motion | Lottie |
| 3D | USD (`.usda`), glTF |
| Edit | OTIO, then FCPXML, AAF or EDL through the OTIO adapters |
| Sound | DAWproject, REAPER `.rpp` |
| Color | OpenColorIO config |

Not every shot needs this format. A shot can also be a Blender `build.py`, a Remotion
composition or a `.nk` script. The format is the source for what cograph itself assembles:
boards, sequences, the edit and sound placement. Tool-specific source stays in the form of
the tool.

## 6. The client and the review UI

A terminal cannot do this work. Kitty graphics gives about 28 frames each second on a local
machine, less on SSH, and no sound. The mouse reports cells, not pixels. So cograph has a
desktop client. See [review-ui.md](research/review-ui.md).

There are two options for the client. Both use the same media viewer, so phase 2 of the plan
is the same for both.

### Option A: one window with the look of a TUI

cograph has no TUI in a terminal, but the visual design of the desktop client is a TUI. The
client draws a grid of monospace character cells in a window, with box-drawing lines, as
covey's desktop client does. The sidebar, the conversation, the control panel, the file
explorer and the queues are all cells.

Media cannot be cells. A video, a frame with drawings, a waveform and a board need pixels,
zoom and pan. So the grid gives each of them a **pixel pane**: a rectangle of cells that the
media owns. Inside the pane, wgpu draws at the full resolution of the screen. The frame of the
pane, its title, the timecode and the controls round it stay cells. `covey-grid` already has
this idea: a rectangle of cells that a picture owns.

Rules for the look:

- Each pixel pane aligns to the cell grid. Its edges are cell edges.
- Text in a pixel pane (a note, a label on a board) uses the font of the grid.
- The mouse reports pixels in a pixel pane, and cells outside it.

### Option B: a TUI in the terminal, with a window for media

cograph forks the covey TUI and runs it in the terminal. The TUI shows the projects, the
threads, the conversation, the queues and the control panel, as covey does. A row for a render
or a board shows a thumbnail where the terminal can draw one.

When the user clicks a video, a frame or a board, the TUI starts the **media viewer**: a
borderless window with the same egui and wgpu code as the pixel panes of option A. The viewer
connects to the same server, and it shows the media, the notes and the drawing tools. A note
that the user writes in the viewer goes to the thread, and the TUI shows it at once.

Rules for option B:

- The TUI starts the viewer as a separate process, and gives it the server, the project, the
  version and the frame. One viewer can hold several pieces of media in tabs.
- The viewer has the look of the TUI: the same font, the same colors and the same box-drawing
  frame.
- The viewer opens on the screen of the machine that runs the TUI. If the TUI runs over SSH,
  there is no local screen. Then the TUI prints a `cograph view` command that the user runs on
  their own machine.

| | Option A: one window | Option B: TUI and a viewer |
| --- | --- | --- |
| Where it runs | A desktop app | Any terminal, plus a window for media |
| Code from covey | `covey-grid`, the desktop crates | The TUI (TypeScript) and the desktop crates |
| Media and the conversation | Side by side in one window | In two windows, which the user arranges |
| Over SSH | No | Yes, for all but the media |
| Work for us | One client | Two clients that must agree on state |

The recommended stack:

- **egui on wgpu** for the UI. Covey's desktop client uses egui 0.32 with the default `glow`
  renderer. cograph turns on the `wgpu` feature of eframe, because the video textures and
  the compare shader need wgpu.
- **FFmpeg in the process** (`rsmpeg` or `ffmpeg-next`) to decode video, and **cpal** to play
  sound. The sound clock drives the picture.
- **Intra-only proxies** (ProRes Proxy, DNxHR LB or MJPEG) for review. Each frame decodes
  alone, so a step or a scrub always shows the correct frame.
- A frame cache, waveform peaks that the worker calculates, and A/B compare (side by side or
  a wipe) in one shader pass.

The fallback stack is Tauri with a web UI. Use it if the egui media layer fails the proof of
concept in section 9.

### Why not a browser client first

The two research reports do not agree here. [covey-architecture.md](research/covey-architecture.md)
section 4.3 recommends a browser client first. [review-ui.md](research/review-ui.md) recommends
egui on wgpu. This design selects egui, for these reasons:

- The browser `<video>` element does not step to an exact frame. `currentTime` seeks to the
  nearest frame that the browser selects. Exact frames in a browser need WebCodecs and a
  decoder written in JavaScript, which is the same work as FFmpeg in Rust.
- Browsers do not play ProRes or DNxHR, and they do not read EXR. These are the usual review
  and source formats in mograph.
- Color management with OpenColorIO, and A/B compare at full resolution, need control of the
  GPU pipeline.
- A native client reads large local media files with no upload.

The browser stays useful for a quick look from a phone. Covey's web client can do that later,
with H.264 proxies.

### What the fork keeps from the covey desktop client

- **Keep:** `covey-client` (the WebSocket connection, reconnect and replay) and
  `covey-protocol` (the serde types).
- **Copy parts of:** `covey-app`, for the connection to the daemon, the queue of events into
  the UI, and the HTTP client for media (`http.rs`).
- **Keep and extend:** `covey-grid` and the cell layout, for the TUI look. Extend its media
  placements into pixel panes that draw with wgpu and take mouse input in pixels. A pixel
  pane holds the canvas, the zoom, the pan and the vector shapes that review and boards
  need.
- **Do not keep:** the video code in `media.rs`. It runs the `ffmpeg` command at 480 pixels
  and 12 frames each second, with no sound and no seek.

### Notes and drawings

A note has a frame or a frame range, a text, an author, a thread of replies, and an optional
drawing. A drawing is a list of shapes (pen strokes, arrows, boxes, ellipses, text) in
coordinates from 0 to 1 of the frame. This is the Frame.io model. cograph stores the notes as
a log of operations in its own JSON, and exports them to ORI Annotations on OTIO, the open
format of the Academy Software Foundation. OpenRV and xStudio can open that format.

### Boards

A board is an infinite canvas with frames, images, text and arrows, like a Figma file. Agents
write boards as files in the project format, and the client draws them. The first version
uses `egui::Scene`. Do not use tldraw: it needs a paid license for commercial use.

## 7. Skills and tools

[creative-tool-control.md](research/creative-tool-control.md) has the research and the plan
for this section. [headless-tools-and-skills.md](research/headless-tools-and-skills.md) has the
facts about each headless tool.

There are two kinds of skill:

- **The loop skills** are Claude Code skills. `createProject` copies them from
  `templates/skills/` into `.claude/skills/` of each project: `cograph`, `cograph-format`,
  `boards`, `frame-check`, `sound-design` and `nle-interchange`. They teach the cograph loop,
  the project format and the built-in exports.
- **The tool skills** are a library that agents reach through the `cograph` command, not
  through the skill list of the harness. When a request names an app, the agent runs
  `cograph skills find`. A small subagent reads the catalog and the software of the fleet, and
  returns only the relevant skills. The agent reads each one with `cograph skills read`. The
  library is `library/` in this repository. A skill for one project is in `skills/` of that
  project. cograph writes its own skills; a public skill is only a starting point.

An agent controls a tool by the first route that can do the work:

1. **File.** Write a project file or an interchange file on the server: OTIO, FCP7 XML,
   FCPXML, AAF, PSD, SVG, USD, `.nk`, `.rpp`, Lottie.
2. **Headless.** Run the command-line form of the tool: `blender -b`, `aerender`, `hython`,
   `nuke -x`, `reaper -renderproject`.
3. **Script in an app instance.** A macOS or Windows worker runs the script in an instance of
   the app (`cograph run`). The worker starts instances on demand (`open -na`, `AfterFX -m`)
   for parallel work. This route covers the work that no file format holds, for example most
   of an After Effects project.
4. **Computer use.** The accessibility tree, then screenshots and clicks. Only when no other
   route can do the work.

cograph does not depend on MCP servers. It uses an MCP only where an app has no other surface.

Licenses and platforms still put each tool in a tier:

- **Tier A:** headless on Linux. Blender, REAPER, Natron, ffmpeg, SoX, Remotion, Revideo,
  Manim, Lottie renderers, USD tools.
- **Tier B:** headless, but only on Windows or macOS, or limited by licenses. After Effects
  (`aerender`), Cinema 4D, Maya, Nuke, Houdini, Redshift, Unreal.
- **Tier C:** needs a GUI. Premiere, Photoshop, Illustrator, Avid, Final Cut, Ableton, Pro
  Tools. The agent writes an interchange file (route 1), or runs a script in an instance on a
  worker (route 3) with the approval of the person who owns the worker.

Each render skill obeys one contract:

1. Write the output to `renders/<thread-id>/<shot>/`.
2. Check that the expected files exist. Do not trust the exit code of the tool alone.
3. Write a `manifest.json` with the tool, the version, the command, the frames and the log.
4. Make a review package.

Data that only cograph reads (the apps, the routes, the OS, the source of the skill) goes in a
`skill.json` file in the skill folder.

### Parallel agents and licenses

- Give each agent its own temporary folder and cache folder. Blender, Houdini, Nuke and
  Chrome write to the home folder, and parallel writes collide.
- Put each license-bound tool behind `license-lease`. For example, Houdini Indie allows three
  Engine jobs at the same time.
- Render a draft first: a low resolution, or every Nth frame. Render in full only after a
  review.
- Pin the version of each tool in the project. A skill refuses to run on a different version.

## 8. Version control and the asset store

Version control covers the **text source** only: scene files, scripts and the asset manifest.
It does not cover binary assets or renders. A
version is like a new save of an After Effects project. Two renders of one version can be
different, for example from an effect with random values, and that is correct.
See [version-control.md](research/version-control.md).

cograph uses three parts together:

- **Git** holds the text source. Git is the source of truth for the state of the project.
- **A change log** records how the source changed. Each `change` record names the person or
  agent, the reason (often a note), the script that ran, the source files that it read and
  wrote by hash, and the commits before and after. Each commit carries a
  `Cograph-Change:` trailer that links it to its record. The server keeps the log in SQLite.
  Records never change, so the logs of two branches merge as a plain union.
- **An asset manifest** in git lists each binary asset that the project uses: its path in the
  worktree, its content hash (SHA-256) and its kind (working or reference). UDIM tiles and
  footage frames are one entry with a list of hashes. The manifest is text, so it diffs and
  merges as text.
- **A project asset store** on the server keeps one copy of each asset, by hash. It is a local
  cache of what the users supplied, not version control. The users keep their own masters in
  their own systems.

The log does not replace git. Git holds the final state of each branch, and the log holds
the intent of each change. The merge queue uses both (see "Approval and the merge queue").

### Binary assets

Users keep their binary assets (textures, footage, audio, `.aep` and `.blend` files) in their
own systems. They give cograph a copy when a thread needs it. For example: "here is a new
version of the background image; use it in shots 2 and 3". Then:

1. cograph hashes the file and puts a copy in the project asset store.
2. The thread writes the new hash into the asset manifest on its own branch.
3. cograph puts the file into the worktree of that thread. How it does this depends on the kind
   of the file.

There are two kinds of binary asset:

- **A working file** is a file that the thread changes and saves, for example an `.aep` or a
  `.blend`. cograph copies it into the worktree. When the thread saves it, cograph hashes the
  new file, puts it in the store, and writes the new hash into the manifest. Each save is thus
  a new version, and the copy in the store never changes.
- **A reference file** is a file that a working file uses but does not change, for example an
  image that is a layer in an After Effects project. cograph links it into the worktree from
  the store, read-only. It does not copy it.

Each worktree thus has the files of the manifest on its branch. A new asset in one thread does
not change the other threads. Another thread gets the asset only when it merges the branch
that changed the manifest. If two branches change the hash of one path, the merge conflicts
in the manifest, and a person selects one of the two versions.

Rules:

- An agent runs an edit script through `cograph change`. The command hashes the source before
  and after, runs the script, writes the record and adds the trailer. The automated reviewer
  checks that each agent commit has a trailer.
- A person or an agent brings a binary asset in with `cograph import`. The command writes the
  manifest entry and a change record with the person who supplied the file.
- `cograph version` tags a commit as a numbered version. A note points to a version and a frame
  range.

### Old asset versions

An asset stays in the project store until a user removes it. cograph never removes an asset by
itself. To remove assets, the user has three tools:

- **Cleanup** in the control panel of the project. It lists the assets that no manifest on a
  live branch uses, and removes the ones that the user selects.
- **A slash command** (`/cleanup`) that does the same from a thread.
- **A file explorer** of the project store. It shows each asset, its versions, its size and the
  branches that use it. The user decides what to delete.

### Approval and the merge queue

An approval does not merge a branch directly. It puts the branch into the **merge queue** of
the project. The queue takes one branch at a time, in the order of approval.

For each branch, the queue starts a **merge thread**. The merge thread reads:

- the final state of the worktree of the approved branch,
- the change log of that branch, with the reason for each change,
- the changes that reached `main` after the branch started.

If git merges the branch with no conflict, the merge thread checks the result and merges it.
Most merges are like this, because people seldom work on the same artifact at the same time.
For example, one person works on the boards while another works on the After Effects project.

If the branches conflict, the merge thread does not select one side. It applies the intent of
both. Example: thread A scaled all layers, and thread B added a layer. A merge of the two
states gives a new layer that is not scaled. The merge thread reads in the log that A wanted
all layers scaled, and scales the new layer too.

Rules:

- The merge thread records its own `change` with the kind `merge`, and a reason that names the
  changes that it combined.
- If the merge thread cannot find one result that satisfies both requests, it stops. It asks
  the people who approved the two branches, and the branch stays in the queue.
- After a merge with a conflict, cograph renders the result. The automated checks and a person
  review it as a new version before it is final.

### Renders and review media

A render carries the label of its version and its commit. It is not a tracked artifact. The
server keeps the review package of a render (the proxy, the contact sheet and the waveform)
as a cache, so that the client can play it with HTTP range requests. The project decides where
full-resolution renders go and how long they stay.

The review UI shows, for each version, the changes since the last approved version: who made
each change, why, the script and the diff. It also shows the assets that changed, and a blame
of each layer that links to the change records.

## 9. The plan

Each phase ends with something a person can use.

1. **Fork.** Copy the files in [covey-architecture.md](research/covey-architecture.md)
   section 5 into this repository, and rename covey to cograph. Do not copy the daemon
   whole. Split the parts of `engine.ts` that cograph needs into smaller modules. The result
   runs threads for one user, as covey does.
2. **Media proof of concept.** Build the media viewer as a crate that both client options can
   use: open a ProRes proxy, play it with sound in sync, step frames, scrub, compare A/B. This
   is the largest risk, so do it early.
3. **Source versions.** The asset manifest, the project asset store, the change log,
   `cograph change`, `cograph import` and `cograph version`.
4. **Render loop.** `cograph render`, one worker on the server machine, review packages, the
   automated checks, and the render result as a message to the thread.
5. **Notes and approval.** Draw on frames, write notes on a version, send them to the thread,
   and export them to ORI. Show the changes since the last approved version. Approval puts a
   branch into the merge queue, and a merge thread merges it.
6. **Users and `--serve`.** Accounts, roles, one queue of messages for each thread, and remote
   workers with `cograph --worker`.
7. **The core of the project format.** The canonical JSON rules, one file for each entity,
   rational time, `cograph fmt` and `cograph validate`.
8. **Boards.** The board schema on the core format, the canvas in the client, passes and
   approval, and threads made from the frames of a board.
9. **Exporters.** Lottie and OTIO first, then USD, DAWproject and the NLE formats.
10. **Skills.** The default skill set, tier A first.

After phase 1, phases 2, 3 and 7 do not depend on each other, and different threads can do
them at the same time. Phase 4 needs phase 3, because a render carries a version label.
Phase 5 needs phases 2 and 3. Phase 8 needs phase 7, because a board is a set of files in the
project format. Phase 9 needs phase 7.

## 10. Open questions

- **Accounts.** Which login do we use? A Tailscale identity per user, an identity provider,
  or local accounts on the server?
- **Read-only links.** A reference file is a read-only link into the store. Some tools
  (for example After Effects on a network drive) may not open a file through a link. Test each
  tier B tool.
- **Client option.** Option A or option B in section 6, or both? Decide after the media proof of
  concept in phase 2, because both options use its viewer.
- **Merge quality.** How often does a merge thread combine two intents correctly? Measure it on
  real conflicts before a merge with a conflict goes to `main` with only the automated checks.
- **Licenses.** Who owns the license pool for each tool? Is it per server or per worker?
- **Model review of media.** How good is a vision model at a review of a contact sheet against
  a board frame? Measure this before the reviewer agent depends on it.
- **Many writers on one thread.** Covey never tested messages from many people to one agent
  session. Test it before phase 6 depends on it.
- **Covey updates.** How do we take later fixes from covey? Do we merge them, or copy single
  changes by hand?
- **Dates and prices.** Some 2026 facts in the research come from secondary sources, for
  example the Houdini Indie and Remotion prices. Check them before a decision depends on them.
