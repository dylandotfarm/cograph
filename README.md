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

1. Open the **board** tab. The cograph renderer draws each frame of the board from its source. Click a frame, draw on it, and write a note.
2. Open the **preview** tab and press space. The browser plays the source of main, with its sound.
3. Start a thread (`+ new thread` on the left). For example: kind `shot`, prompt "In shot logo, make the squares land with a bounce and add a whoosh before the first one. Render it for review."
4. Watch the agent work in the middle column. When it renders, the render shows in the conversation. The automated checks run, then the reviewer agent reviews it.
5. Open the **review** tab. Step frames with ← and →, set a loop with `i` and `o`, compare versions (wipe, side by side, difference), draw on a frame (`p`, `a`, `b`, `e`, `t`), and write notes. Press **send notes to the agent**: the agent gets your notes with an image of each drawing, and makes a new version.
6. Press **approve**. The branch goes into the **merge queue**, and the queue merges it into main. A branch that conflicts gets a merge thread.
7. Drop a file (an image, a WAV, a font) into the composer of a thread, and ask the agent to use it. The agent imports it into the asset store, and `assets.json` names it by its hash.
8. Open the **export** tab for Lottie, OpenTimelineIO (OTIO) and EDL files.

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
