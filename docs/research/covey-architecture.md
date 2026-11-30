# Covey architecture, and what cograph can take from it

Source: a checkout of [covey](https://github.com/dylandotfarm/covey) (MIT licence, `LICENSE`). Paths below are relative to that
checkout. This report reads `README.md`, `CLAUDE.md`, `docs/DESIGN.md`, `docs/DESKTOP.md`,
the `packages/` tree, the `desktop/crates/` tree and `plugin/skills/covey/SKILL.md`. Where
this report gives an opinion and not a fact, it says so.

## 1. Summary of covey

Covey is a multi-agent client for Claude Code. One person runs many Claude Agent SDK
sessions ("threads") on many machines, and sees them all in one sidebar. The core rules:

- One daemon per machine owns all state and all agent processes.
- Clients are thin. They send commands and receive events.
- The daemons never talk to each other. A client brokers every cross-machine action.
- All identity is "the owner of this tailnet". There is one human user.

Code size (approximate line counts): `packages/daemon/src` about 30,700 lines (with tests),
`packages/tui/src` about 29,100, `packages/protocol/src/index.ts` 3,798, `packages/client/src`
about 6,000, `packages/web/src` about 5,300, `packages/cli/src` about 3,100, and
`desktop/crates` about 7,000 lines of Rust. Two files are very large:
`packages/daemon/src/engine.ts` (4,382 lines) and `packages/tui/src/store.ts` (3,578 lines).

## 2. The parts of covey

### 2.1 The daemon (`packages/daemon`)

- One long-lived Node 22+ process per machine (`packages/daemon/src/main.ts`). It listens on
  port 3790 (`DEFAULT_PORT` in `packages/protocol/src/index.ts`).
- Storage is `node:sqlite` in WAL mode (`db.ts`). The tables are `projects`, `threads`,
  `items` (the timeline), `shell_events` and `thread_events` (bounded replay logs with a
  `seq`), `command_receipts`, `transcripts` and `runs` (`docs/DESIGN.md`, "Persistence").
- `engine.ts` holds almost all behaviour: sessions, worktrees, watches, timers, reviews.
- `server.ts` is the WebSocket and HTTP server. It also serves `/health`, `/file`,
  `/upload`, `/media` and the web client (`web.ts`).
- Zero native dependencies. Runtime dependencies are `@anthropic-ai/claude-agent-sdk` and
  `ws` (`packages/daemon/package.json`).

### 2.2 The protocol (`packages/protocol/src/index.ts`)

- Transport: JSON over one WebSocket per client per daemon. Plain `ws://`, no TLS.
- Envelope: requests `{id, method, params}`, responses `{id, ok, result | error:{code,
  message}}`, pushes `{push, subscriptionId, event}` (`RpcRequest`, `RpcResponse`,
  `PushMessage`, near line 3488).
- Mutations go through one `command` method. A `Command` is a tagged union on `type`
  (`project.create`, `turn.send`, and so on, from line 2588). Each one carries a
  client-minted `commandId`, and the daemon keeps receipts, so a retry is idempotent.
- Reads are subscriptions. A subscription starts with a snapshot, replays events after a
  client-supplied `seq`, then sends `synchronized`. A reconnect fills the gap; it does not
  refetch.
- Two event streams: the "shell" stream (a light projection of all projects, threads, runs)
  and one "thread" stream (the timeline of the open thread). Timeline items are re-sent
  whole under a stable id (`item.upserted`). There is no delta channel.
- Versioning: `PROTOCOL_VERSION = 1`. The daemon refuses a `hello` with a different number
  (`server.ts`, `case "hello"`). In practice the version never moved. Covey grows the
  protocol with optional fields and capability flags on `MachineInfo`
  (`MachineCapabilities`), not with version bumps. The Rust mirror reads loosely: every
  optional field is `#[serde(default)]` and every union has an `Unknown` variant
  (`docs/DESKTOP.md`, "Reading the protocol").
- Liveness: the daemon pings every 20 s; the client sends a `ping` request every 10 s on an
  idle socket (`docs/DESIGN.md`, "Both ends ask whether the socket is alive").

### 2.3 Clients

- `packages/client`: the one `MachineClient` (`client.ts`). It owns reconnect, the shell
  subscription and at most one thread subscription. It imports no Node module, so it runs
  in Node, in a browser and in React Native.
- `packages/tui`: Ink 7 (React) terminal client. Timeline items become styled lines in pure
  code (`lines.ts`), and the transcript is a virtual window over that array.
- `packages/web`: a phone client with no framework and no bundler. `tsc -b` emits ES modules;
  an import map names the shared packages. `state.ts` folds events; `render.ts` paints DOM.
- `packages/cli`: the `covey` command. It opens the TUI, starts a local daemon, and gives
  an agent in a thread its tools (`loop.ts`, `show.ts`, `timer.ts`, `threads.ts`, `env.ts`).
- `desktop/`: an experimental Rust client (section 4).
- `mobile/` (Android) and `firmware/` also exist. This report did not read them in detail.

### 2.4 Projects, threads and worktrees

- A project is a bare clone, `~/.covey/projects/<host>/<owner>/<repo>/repo.git`
  (`docs/DESIGN.md`, "Projects").
- Each thread gets `git worktree add --no-track -b covey/<id> … origin/<base>` after a
  bounded fetch of the base branch (`git.ts`; "Where a new thread works"). This worktree is
  an example: `.../cograph/0251dd4a`.
- A "local project" is a plain directory with no git (`~/.covey/projects/local/<name>`).

### 2.5 Agent sessions (Claude Agent SDK)

`packages/daemon/src/claude.ts`, `sessionStore.ts`, `plugin.ts`:

- One SDK `query()` per thread with a streamed input iterable, so later turns reuse the
  subprocess.
- The transcript lives in covey's own SDK `SessionStore`, keyed by thread id, so a resume
  works on any machine.
- `canUseTool` writes an `approval` or `question` timeline item and waits for a later
  `approval.respond` command. Approvals are durable rows, not in-flight RPC state.
- `settingSources: ["user","project","local"]`, the `claude_code` system prompt preset, plus
  `systemPrompt.append` with a short preamble, and the `plugins` option for `plugin/`.
- A session costs 250-390 MB. An idle timer (120 min) and a memory budget release sessions;
  a later message resumes them ("Session lifetime").
- `auth.ts` and the engine handle OAuth token rotation and expiry across many sessions
  ("Credentials"). This is a lot of hard-won logic.

### 2.6 The loop: PR watch and automated review

- `covey pr open` makes the daemon push, run `gh pr create`, and start a watch
  (`engine.ts`, `integrate/gh.ts`).
- The watch polls GitHub (30 s, backing off to 5 min). `integrate/news.ts` is pure: it turns
  facts plus a cursor into new events. Each event reaches the thread as a new turn that
  starts with `covey watch:`. A budget (`maxRounds`, default 3) limits turns that ask for
  work.
- Opening a PR starts a reviewer thread (`origin.by = "agent"`, `Thread.reviewOf`) in a
  worktree of the PR branch. The verdict is covey's own record (`ReviewRequirement`), because
  GitHub refuses self-approval. Covey signs each comment with the thread id
  (`integrate/sign.ts`) so that a thread does not hear its own comments.
- `integrate/` also holds runs: gate, merge queue, audit, evidence (`gate.ts`, `queue.ts`,
  `merge.ts`, `audit.ts`, `evidence.ts`).

### 2.7 Fleets and Tailscale auth

`server.ts` `authenticate()` and `tailscale.ts`:

1. Loopback: accept.
2. `?token=` or bearer equal to the daemon token: accept.
3. Tailnet address: run `tailscale whois --json`, accept if the peer's user id equals the
   daemon host's user id.

A fleet is a name on `MachineSettings.fleet` that partitions machines
(`packages/client/src/fleets.ts`). There are no roles, no user accounts and no per-command
identity. `hello` carries a client name only.

### 2.8 Moving a thread between machines

The client calls `thread.export` on the source, `thread.import` on the destination (which
rewrites `cwd` in the transcript), then `thread.markMoved` on the source, which leaves a
tombstone ("Moving a thread between machines"). Secrets do not move.

### 2.9 Attachments and `covey show`

- Client to agent: small files go inline as base64 in `turn.send` (cap 32 MB). Larger files
  stream to `POST /upload` (`threadUpload.ts`, cap 512 MB). Files land in
  `<worktree>/.covey/threads/<id>/files`.
- Agent to person: `covey show f.png --text …` calls `thread.showFiles` (loopback only),
  which copies the file into the same store (128 MB cap). A `note` item carries `files`.
- Clients load bytes from `GET /file?thread=…&path=…` (`threadFiles.ts`). That route serves
  byte ranges (`byteRange`), so a browser can seek in a video.

### 2.10 Secrets

Per-project and per-thread values go into the session's `options.env`. `redact.ts` replaces
each value in every stored item and transcript line. `secrets.env` answers loopback only, for
`covey env exec`.

### 2.11 Timers

`covey timer 10m --note …` writes `Thread.timer`. The watch tick (15 s) fires due timers on
idle threads as a turn that starts `covey timer:`. Bounds are 1 min to 6 h; one timer per
thread (`packages/daemon/src/timer.ts`, `packages/cli/src/timer.ts`).

### 2.12 The skills plugin

`plugin/skills/covey/SKILL.md` (576 lines) teaches the loop. The daemon passes `plugin/` to
every session with the SDK `plugins` option, because a skill in `~/.claude/skills` does not
reach a resumed session (`plugin.ts`). `COVEY_PREAMBLE` points the model at the skill.

## 3. Verdicts for cograph

Cograph differs from covey in six ways:

- The artifacts are large binary media (video, image, audio, renders), not text diffs.
- Many people work on one project. Covey has one owner.
- One server (`cograph --serve`) with many clients (`cograph`), not a daemon per machine.
- Render jobs are long, GPU-bound, and must be queued and scheduled.
- Review is of media, with comments pinned to frames and regions.
- Boards are a shared, Figma-style canvas.

| Covey part | Verdict | Reason |
| --- | --- | --- |
| Protocol envelope, `commandId` receipts, snapshot + `seq` replay, whole-item upsert | Reuse as-is (the pattern) | It suits many clients on one server even better than one. Add a user id to every command and every event. |
| `packages/protocol` types | Fork and adapt | Keep `Thread`, `TimelineItem`, `Command` shapes. Add `User`, `Asset`, `AssetVersion`, `RenderJob`, `Annotation`, `Board`. Drop runs and fleet types at first. |
| `packages/client` (`MachineClient`) | Fork and adapt | Reconnect and replay are sound. Cograph has one server, so the multi-machine fan-out is not needed. |
| Daemon engine (`engine.ts`) | Replace, with parts copied | It is one 4,400-line file built round one user and GitHub PRs. Copy its session, timer and approval logic into smaller modules. |
| SQLite in WAL mode | Reuse at first, maybe replace | Good for one server. Many writers and media metadata may later need Postgres. This is an opinion. |
| Claude SDK session handling (`claude.ts`, `sessionStore.ts`, `auth.ts`) | Fork and adapt | This is the most valuable code. Session store keyed by thread id, durable approvals and token recovery all apply unchanged. |
| Worktrees per thread (`git.ts`) | Fork and adapt | Code (scene scripts, Remotion, Blender Python) still wants a branch per agent. Media outputs must stay out of git; use an asset store, not `.covey/threads/<id>/files`. |
| Transport auth (Tailscale whois + token) | Replace | `whois` proves "the same person". Cograph needs user accounts and roles per project. Tailscale can stay as the network layer. |
| Fleets | Replace | Cograph has one server per studio. Render workers replace "machines". |
| Thread move between machines | Drop at first | With one server, threads do not move. The export/import format is still a good backup format. |
| Runs and placement (`resources.ts`, "Runs") | Fork and adapt for render jobs | The placement rule ("fastest machine with room") and per-member resources map well to a GPU job queue. Render jobs need priority, cancel, progress and retries, which runs do not have. |
| PR watch (`integrate/news.ts`, `gh.ts`) | Fork and adapt | The pure "facts + cursor → new events" design and "event arrives as a turn" fit render completion and review verdicts. GitHub specifics are secondary for cograph. |
| Automated reviewer thread | Fork and adapt | Keep "a reviewer is a thread". The reviewer must read frames (`ffmpeg` stills) and write frame-pinned annotations, not PR comments. |
| Attachments, `/upload`, `/file` with ranges | Fork and adapt | The streaming upload and range route are a good start. Caps (512 MB, 128 MB) are too low for renders. Add content-addressed storage, proxies and thumbnails. |
| `covey show` | Reuse the idea | `cograph show` becomes "publish an asset version". |
| Secrets and redactor | Reuse as-is | No change needed. Add per-user visibility of names. |
| Timers | Reuse as-is | Long renders make this more useful, not less. A render completion event is better than a timer when available. |
| Skills plugin and preamble | Fork and adapt | Same delivery (`plugins` option). New skill text for render, publish and review. |
| TUI (Ink) | Drop or defer | A mograph tool must show pixels. Keep only a small CLI for agents. |
| Web client | Fork and adapt as the main client | A browser already plays video with seek, draws on canvas, and needs no install for many users. See section 4. |
| Dependency 7-day rule (`pnpm-workspace.yaml`, `scripts/crate-age.mjs`) | Reuse as-is | Cheap and useful. |

## 4. The desktop Rust client

### 4.1 Stack

- Workspace: `desktop/Cargo.toml`, four crates, Rust 1.85, about 440 crates in
  `Cargo.lock`.
- `covey-app` uses `eframe` 0.32 and `egui` 0.32 (immediate mode). Both `egui_glow` and
  `egui-wgpu` (wgpu 25) are in the lock file, on `winit` 0.30. `covey-app` uses eframe with
  its default features, so the renderer is `glow`. The `wgpu` feature is not on.
- `covey-grid` is a styled cell grid with "media placements": a rectangle of cells that a
  picture owns (`covey-grid/src/lib.rs`). `paint.rs` draws the grid with egui; `render.rs`
  draws the same grid to a PNG with `ab_glyph` for headless tests.
- Images decode with the `image` crate into egui textures (`media.rs`).

### 4.2 How it talks to the daemon

- `covey-client/src/lib.rs` ports `MachineClient` to `tokio` + `tokio-tungstenite` 0.24.
  Each connection is a tokio task. Events go to the UI through a queue that the UI drains
  once per frame. There are no callbacks into UI state.
- `covey-protocol/src/lib.rs` mirrors the TypeScript protocol with serde, camelCase names
  and `Unknown` fallbacks.
- Media bytes come from `GET /file` through a hand-written HTTP/1.1 client
  (`covey-app/src/http.rs`), with no TLS.

### 4.3 Is it a good base for a video UI?

Short answer: the client and protocol crates are a good base. The app and grid crates are
not.

- Video playback is a spike. `media.rs` runs the `ffmpeg` binary, reads raw RGBA frames at
  480 px wide and 12 fps into a 4-frame channel, and uploads each frame as a texture. It
  downloads the whole file first. There is no audio, no seek, no frame-accurate step, no
  clock, and no hardware decode (`docs/DESKTOP.md`, "Video").
- The layout model is a character grid on purpose. Frame annotation, a timeline scrubber,
  and a free-form board need a pixel canvas, zoom and pan, and vector shapes. The grid
  fights all three.
- Text selection, approvals, file attach, and thread creation are not done ("What the first
  cut does, and does not").
- egui itself can do custom painting (`egui::Painter`, meshes, wgpu callbacks), so drawing on
  a frame is possible. But frame-accurate playback with audio sync needs a real decoder
  (for example GStreamer or libmpv bindings, or `ffmpeg` libraries). Covey's rule of "no
  native dependency" excludes those. This part is my assessment, not something covey tried.

Note: `docs/DESIGN.md` section 6 does not follow this recommendation. It selects egui on
wgpu, and it gives the reasons.

Recommendation (opinion): build the first cograph client in the browser. `<video>` with
`requestVideoFrameCallback`, a `<canvas>` overlay for annotations, and a board canvas cover
the needs with no install for each new user. Keep `covey-client` and `covey-protocol` as the
pattern for a later native client, for example a Tauri shell or a wgpu app with a real
decoder, if browser playback is not good enough for pro review.

## 5. Files to copy first

Protocol and client:

- `packages/protocol/src/index.ts` (envelope, `Command`, `ShellEvent`, `ThreadEvent`,
  `TimelineItem`)
- `packages/client/src/client.ts`, `timeline.ts`, `upload.ts`, `timer.ts`

Daemon, agent sessions:

- `packages/daemon/src/claude.ts`
- `packages/daemon/src/sessionStore.ts`
- `packages/daemon/src/auth.ts` (and the credential recovery in `engine.ts`)
- `packages/daemon/src/plugin.ts`
- `packages/daemon/src/db.ts` (schema and the `seq` replay logs)
- `packages/daemon/src/server.ts` (dispatch, subscriptions, ping; replace `authenticate`)

Daemon, files and features:

- `packages/daemon/src/threadUpload.ts`, `threadFiles.ts` (streamed upload, range reads)
- `packages/daemon/src/attachments.ts` (safe names, store layout)
- `packages/daemon/src/redact.ts`, `secrets.ts`
- `packages/daemon/src/timer.ts`, `packages/cli/src/timer.ts`
- `packages/daemon/src/git.ts` (worktree creation and fetch rules)
- `packages/daemon/src/integrate/news.ts`, `sign.ts`, `review.ts` (pattern for event news
  and reviewer verdicts)
- `packages/daemon/src/resources.ts` (machine probe; base for GPU worker probe)

CLI, skill and policy:

- `packages/cli/src/loop.ts`, `show.ts` (how an agent talks to its daemon over loopback)
- `plugin/skills/covey/SKILL.md` and `plugin/.claude-plugin/plugin.json` (structure only)
- `pnpm-workspace.yaml`, `scripts/pkg-age.mjs`, `scripts/crate-age.mjs`

Web client:

- `packages/web/src/state.ts` (event fold, tested in Node)
- `packages/daemon/src/web.ts` (static serving with an import map, no bundler)

Rust, only if a native client follows:

- `desktop/crates/covey-protocol/src/lib.rs`, `desktop/crates/covey-client/src/lib.rs`

## 6. Open questions

- How `mobile/` and `firmware/` relate to the rest. Not read.
- Whether the SDK session store handles many concurrent users who write to one thread. Covey
  never tested this, because it has one user.
