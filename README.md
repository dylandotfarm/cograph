# cograph

cograph is a system for motion-graphics work with many agents and many people. Agents work in threads, each in its own git worktree. A reviewer agent and then a person review each render, play it, and write notes on its frames.

cograph is a fork of [covey](https://github.com/dylandotfarm/covey). This repository is private.

- [docs/DESIGN.md](docs/DESIGN.md): the design and the plan.
- [docs/MVP.md](docs/MVP.md): what the MVP does, and how it differs from the design.
- [docs/research/](docs/research/): the research behind the design.

## Start

You need Node 22.5 or later, git, ffmpeg and ffprobe. For agents, you need Claude Code, logged in (`claude` on the PATH).

```
npm install
npm run build
node bin/cograph demo
```

The server prints a login link, for example `http://127.0.0.1:4170/?token=cgu_…`. Open it in a browser. The first start makes an owner account with your user name, and `cograph demo` also makes a demo project: a 9-second sting with two shots, sound, a sequence and a board.

To link the command onto your PATH: `ln -s "$PWD/bin/cograph" ~/.local/bin/cograph`.

## Things to try

The screen has three columns: the projects and threads, the conversation of the open thread, and the **space** of that thread. A thread is one agent on one branch for one task. The space is a free canvas of what that task needs you to look at. The agent and you decide what goes in it.

1. Start a thread (`+ new thread`). For example: "Make two style-frame options for the logo end card as stills, one warm and one cool, and put both in the space." Or: "In shot logo, make the squares land with a bounce and add a whoosh before the first one. Render it."
2. Watch the agent work in the middle column. Its stills, renders, boards and live previews appear in the space as cards. A render also runs the automated checks and the reviewer agent.
3. Double-click a card to open it. A render or a video plays frame by frame with its sound: step with ← and →, set a loop with `i` and `o`, and compare with another version or with a reference video (wipe, side by side, difference). An image opens for drawing. A board opens as a canvas. Draw (`p`, `a`, `b`, `e`, `t`) and write notes. `esc` goes back to the space.
4. Drop your own files on the space: reference images, screenshots, drawovers, videos, sound, anything. A video or a sound file becomes playable frame by frame too.
5. Press **send feedback**. The agent gets one message with each note, an image of each drawing, each file that you added, and your text. It answers with a new version in the space.
6. When the work is right, press **approve thread** (or approve one version of a render). The branch goes into the merge queue, which merges it into main. A branch that conflicts gets a merge thread.
7. The project views are on the left: **main** (a live preview of main), changes, the merge queue, the asset store, exports (Lottie, OTIO, EDL) and the team.

## Commands

```
cograph serve [--port N] [--host H] [--home DIR] [--no-agents] [--no-review] [--model M]
cograph demo                         serve, and make the demo project on the first start
cograph user add <name> --role owner|artist|reviewer
cograph user list | cograph user token <name>
cograph worker --server URL --token T    render jobs of a server on another machine
cograph help                         all commands, also the ones that agents use
```

The data goes to `~/.cograph` (or `COGRAPH_HOME`): the database, the project repositories and worktrees, the asset store and the renders.

## Development

```
npm run build        compile the server and bundle the client
npm run typecheck
npm test             the format, the renderer, the exporters, and the server loop with agents off
```

The code:

| Path | What it holds |
| --- | --- |
| `src/format/` | The project format: types, canonical JSON, validation, keyframes, the renderer, the synthesizer, timelines, exporters. The browser and the server share this code. |
| `src/node/` | The project loader, the render pipeline (frames through ffmpeg into a review package), ffmpeg helpers. |
| `src/server/` | The server: database, threads and agent sessions, renders, review and the reviewer agent, change log, merge queue, asset store, HTTP and WebSocket. |
| `src/cli/` | The `cograph` command. |
| `src/web/` | The browser client. |
| `templates/` | The project template, the demo project, and the skills that each project ships to its agents. |
