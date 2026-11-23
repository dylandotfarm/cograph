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
  │ web (later)  │◄─┼─► media store (by hash)      │   ┌──────────────┐
  └──────────────┘  │ ► render queue, license pool │◄─►│ worker ...   │
                    └──────────────────────────────┘   └──────────────┘
```

- **`cograph --serve`** starts the server for a studio or a team. It holds the projects, the
  threads, the user accounts, the media store and the render queue. It runs the agent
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
| Agent sessions (`claude.ts`, `sessionStore.ts`, `auth.ts`) | Keep | Resume, approvals and token recovery are hard to write again |
| Secrets, redaction, timers, skill plugin delivery | Keep | No change is necessary |
| Pull request watch and automated reviewer | Change | The events are "render done" and "review note", not only CI results |
| Machine resource probe (`resources.ts`) | Change | It becomes the worker probe for GPUs, tools and licenses |
| Upload and file routes | Change | Renders are larger than the covey limits; media goes to a store by hash |
| Tailscale `whois` auth, fleets, thread moves | Replace | Covey has one owner. cograph has users, roles and one server |
| TUI | Remove at first | A terminal cannot play video (see section 6) |
| Rust desktop client | Change | Keep the egui shell and the protocol crate; replace the media layer |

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
| Project | One git repository and its media store |
| Thread | One agent session on one branch in one worktree, for one task |
| Board | An infinite canvas of frames: storyboards, style frames, references |
| Shot | A short piece of animation with its own source and its own render |
| Sequence | An ordered list of shots, with sound |
| Edit | The full timeline: sequences, sound and titles |
| Render | The media that one commit of a thread makes |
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

An approval merges the branch of the thread into the main branch of the project. The rule
from covey stays: no agent merges unless a person said so.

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
- A binary asset (an image, a `.blend`, an EXR sequence, a WAV) is not in git. The source
  refers to it by its content hash, and the media store holds it.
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

The recommended stack:

- **egui on wgpu** for the UI. Covey's desktop client already uses egui, so the shell, the
  sidebar and the conversation pane come from the fork.
- **FFmpeg in the process** (`rsmpeg` or `ffmpeg-next`) to decode video, and **cpal** to play
  sound. The sound clock drives the picture.
- **Intra-only proxies** (ProRes Proxy, DNxHR LB or MJPEG) for review. Each frame decodes
  alone, so a step or a scrub always shows the correct frame.
- A frame cache, waveform peaks that the worker calculates, and A/B compare (side by side or
  a wipe) in one shader pass.

The fallback stack is Tauri with a web UI. Use it if the egui media layer fails the proof of
concept in section 9.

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

Each tool comes to the agents as a Claude Code skill. The research puts each tool in a tier:

- **Tier A:** headless on Linux. Blender, REAPER, Natron, ffmpeg, SoX, Remotion, Revideo,
  Manim, Lottie renderers, USD tools.
- **Tier B:** headless, but only on Windows or macOS, or limited by licenses. After Effects
  (`aerender`), Cinema 4D, Maya, Nuke, Houdini, Redshift, Unreal.
- **Tier C:** needs a GUI and a person. Premiere, Avid, Final Cut, Ableton, Pro Tools,
  Audacity. For these, the agent writes an interchange file and a person opens it.

The default skills include `review-package`, `media-probe`, `ffmpeg-ops`, `frame-check`,
`render-queue`, `license-lease`, `blender-headless`, `usd-edit`, `remotion-render`,
`lottie-render`, `reaper-render`, `audio-master` and `nle-interchange`. The full list of 30
skills is in [headless-tools-and-skills.md](research/headless-tools-and-skills.md) section 4.

Each render skill obeys one contract:

1. Write the output to `renders/<thread-id>/<shot>/`.
2. Check that the expected files exist. Do not trust the exit code of the tool alone.
3. Write a `manifest.json` with the tool, the version, the command, the frames and the log.
4. Make a review package.

To add a skill to one project, commit a folder to `.claude/skills/<name>/` in the project
repository. Each worktree then has the skill, and each agent sees the same version. Data that
only cograph reads (the tier, the binaries, the license pool) goes in a `cograph.toml` file in
the skill folder. The default skills ship as a Claude Code plugin, as covey ships `/covey`.

### Parallel agents and licenses

- Give each agent its own temporary folder and cache folder. Blender, Houdini, Nuke and
  Chrome write to the home folder, and parallel writes collide.
- Put each license-bound tool behind `license-lease`. For example, Houdini Indie allows three
  Engine jobs at the same time.
- Render a draft first: a low resolution, or every Nth frame. Render in full only after a
  review.
- Pin the version of each tool in the project. A skill refuses to run on a different version.

## 8. The media store

Renders, proxies and binary assets do not go into git. The server keeps them in a store by
content hash (SHA-256), with metadata in SQLite. The client fetches a proxy with HTTP range
requests. A project can move old full-resolution renders to cold storage and keep the proxies.

Git LFS is an option for binary source assets that people edit in a GUI, such as a `.blend`
or an `.aep`. Section 10 lists this as an open question.

## 9. The plan

Each phase ends with something a person can use.

1. **Fork.** Copy the covey daemon, protocol, CLI, plugin and desktop crates into this
   repository. Rename covey to cograph. Keep the covey MIT license notice. The result runs as
   covey does, with one user.
2. **Media proof of concept.** In the desktop client: open a ProRes proxy, play it with sound
   in sync, step frames, scrub, compare A/B. This is the largest risk, so do it early.
3. **Render loop.** `cograph render`, one worker on the server machine, review packages, the
   automated checks, and the render result as a message to the thread.
4. **Notes.** Draw on frames, write notes, send them to the thread, and export them to ORI.
5. **Users and `--serve`.** Accounts, roles, one queue of messages for each thread, and remote
   workers with `cograph --worker`.
6. **Boards.** The board format, the canvas in the client, passes and approval, and threads
   made from the frames of a board.
7. **The project format.** `cograph fmt`, `cograph validate`, and the Lottie and OTIO
   exporters.
8. **Skills.** The default skill set, tier A first.

Phases 2, 6 and 7 do not depend on each other after phase 1. Different threads can do them
at the same time.

## 10. Open questions

- **Accounts.** Which login do we use? A Tailscale identity per user, an identity provider,
  or local accounts on the server?
- **Binary source in git.** Do we use Git LFS for `.blend` and `.aep` files, or only the media
  store?
- **Licenses.** Who owns the license pool for each tool? Is it per server or per worker?
- **Model review of media.** How good is a vision model at a review of a contact sheet against
  a board frame? Measure this before the reviewer agent depends on it.
- **Covey updates.** How do we take later fixes from covey? Do we merge them, or copy single
  changes by hand?
- **Dates and prices.** Some 2026 facts in the research come from secondary sources, for
  example the Houdini Indie and Remotion prices. Check them before a decision depends on them.
