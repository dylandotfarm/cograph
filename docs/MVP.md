# The cograph MVP

This document says what the MVP does, and where it differs from [DESIGN.md](DESIGN.md). The MVP has no proprietary tools: its video comes from cograph's own renderer and synthesizer.

## What it does

| Part of the design | In the MVP |
| --- | --- |
| `cograph serve` with projects, threads and clients | Yes. SQLite in WAL mode through `node:sqlite`. A machine joins the fleet with the join token, and the server gives it a login token. The host name of the machine identifies it. There are no roles. |
| A thread is one agent on one branch in one worktree | Yes. Claude Agent SDK sessions. Each message shows its writer, and the messages of all writers go into one queue for each thread. A session closes after ten idle minutes and resumes on the next message. |
| Skills for agents | Each new project has `.claude/skills/`: `cograph` (the loop), `cograph-format`, `boards`, `sound-design`, `frame-check`, `nle-interchange`. |
| The project format (section 5) | Yes: one file for each entity, canonical JSON (`cograph fmt`), validation (`cograph validate`), time in frames at a rational rate. Shots, layers, sound cues, sequences, the edit, boards and the asset manifest. |
| Renders and review packages | `cograph render` renders a commit (`git archive`), so a render is repeatable. The package: H.264 MP4 with AAC, a JPEG for each frame, the WAV mix, waveform peaks, a brightness grid for each frame, a contact sheet, the checks and a manifest. `--draft` renders the worktree at half size. |
| Automated checks | Frame count, frame rate, black frames, frozen frames, loudness and peak (EBU R128 through ffmpeg), missing assets, and a compare with the last approved render of the same target. |
| The reviewer agent | Yes. It reads the brief, the board frame, the contact sheet, the checks, the diff, the change log and the open notes, and gives a verdict with notes on frames. It sends its notes to the thread for at most two rounds; then a person decides. |
| Notes and drawings | Pen, arrow, box, ellipse and text, in coordinates from 0 to 1 of the frame. A note has a frame range and replies. The agent gets each note with an image of the drawing on the frame. Export as OTIO markers. |
| Approval and the merge queue | Yes. One branch at a time, in the order of approval. A branch that conflicts leaves the queue for its merge thread, so a later approval can merge before it. A conflict starts a merge thread that reads the change log of both sides; a person approves its result, and that approval merges it. |
| The change log | `cograph change` formats, validates, stores new versions of working assets, commits with a `Cograph-Change:` trailer and records who, why, which notes, which script and which files (by git blob hash). The reviewer flags a commit with no trailer. |
| The asset store | One copy of each file by SHA-256. A file that a person drops into the space of a thread or attaches to a message goes into the store and into `assets.json` of that thread, under `assets/fonts`, `assets/images`, `assets/video`, `assets/sound` or `assets/files`, and the server commits the manifest. `cograph import` adds a file of the agent. A reference file is a read-only link into the store; a working file is a copy. Cleanup removes only files that no live branch uses. |
| The space of a thread | Not in the design; it replaces a fixed order of review, board and preview. Each thread has a free canvas of cards: renders, files (images, videos, sound, any file), boards, draft renders and texts. The agent adds cards with `cograph show`, and a render adds its own card. A video or a sound file gets a review package, so it plays frame by frame like a render. |
| Feedback | All feedback goes through the chat. A drawing on a frame, an image, a contact sheet or a board frame becomes a drawover in the composer; the agent gets its image and a JSON of its shapes, and can ask for a full-size crop of one shape (`cograph drawover`, `cograph crop`). Files and cards of the space go with a message too. |
| Threads | A new thread starts empty; a small model names it from the first message. **Settle** puts the branch of a thread into the merge queue. |
| Boards | An infinite canvas. The renderer draws each frame from a small scene in its file. Notes and drawings on frames, approval, and one shot thread for each frame of an approved board. |
| Artifacts | A file in any format that a person asks an agent for, delivered with `cograph artifact`: a PSD, an SVG, a zip of an After Effects collect, p5.js code, a script as text. An artifact can deliver an approved item in another format. The artifacts tab lists the artifacts next to the approved items. |
| Project files | `cograph files` lists the notes of the agents (`docs/`), the assets with the family inside each font file, the artifacts and the source. Agents keep what the project must remember in `docs/`, for example a style guide. |
| Built-in converters | Lottie for a shot. OTIO and EDL for a sequence or the edit. Notes as OTIO markers. An agent can use them to make an artifact. |
| Remote render workers | `cograph worker --server URL --token T` claims jobs, downloads the source and the assets, renders, and uploads the package. |

## Where the MVP differs from the design

- **No fixed pipeline in the client.** The design names steps (script, boards, shots, sequences, edit). The MVP keeps the project format for them, but the client does not order them: each thread shows its work in its own space, in whatever form the task needs.
- **The client is a browser page, not an egui app.** The design selects egui on wgpu (section 6). The MVP serves a web client with the look of a terminal UI, because it is the fastest way to a client that a person can use now. It answers the frame-accuracy reasons of section 6 in this way: the player shows the JPEG proxy frame for each frame number, never a `<video>` seek, and the sound clock of Web Audio drives the picture. The egui client stays the plan after the MVP.
- **Renders come from cograph's own renderer.** There is no After Effects, Blender or other tool in the MVP. The renderer draws the cograph format on a 2D canvas (Skia through `@napi-rs/canvas` on the server, the HTML canvas in the browser). The same code draws the render and the board. A person looks at renders that the server made, not at a drawing in the browser, so each machine shows the same pixels; only a board draws in the browser.
- **One server process renders.** The server renders on its own machine by default. A remote worker can join, but there is no license pool and no tool probe.
- **No project members and no roles.** Each client of the fleet can do all the work in each project. The design gives each project its own members.
- **No layer of overrides for each author** (section 5) and **no git merge driver.** Canonical JSON keeps diffs small; conflicts go to a merge thread.
- **Agents run with permission checks off** (`bypassPermissions`), inside their own worktree. Run the server only for people that you trust.
- **ORI.** The notes export uses OTIO markers with the drawing in the metadata. It is not the ORI annotation schema.
