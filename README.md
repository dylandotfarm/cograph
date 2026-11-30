# cograph

cograph is a system for motion-graphics work with many agents and many people. Agents work in threads, each in its own git worktree. A reviewer agent and then a person review each render, play it, and write notes on its frames.

![A logo image and a brief go into the text box, the hand-off mark animates, and a drawn note moves the key in toward the sparkle](https://github.com/user-attachments/assets/f7a2cde3-e627-412b-93ff-6d5480958133)

cograph is a fork of [covey](https://github.com/dylandotfarm/covey). cograph uses the MIT license. See [LICENSE](LICENSE).

- [docs/DESIGN.md](docs/DESIGN.md): the design and the plan.
- [docs/MVP.md](docs/MVP.md): what the MVP does, and how it differs from the design.
- [docs/research/](docs/research/): the research behind the design.

## Demo

A project starts from a still logo, and an agent animates it. Three agents then make three styles at the same time: 3D, neon and neo-brutalism. A person draws a note on the 3D shot, and the agent answers it. The video is sped up while the agents work.

https://github.com/user-attachments/assets/5b8de81b-e53a-47e3-a37d-94b38a3b04ab

## Start

You need Node 22.5 or later, git, ffmpeg and ffprobe. For agents, you need Claude Code, logged in (`claude` on the PATH).

```
npm install
npm run build
node bin/cograph demo
```

The server prints a login link, for example `http://127.0.0.1:4170/?token=cgu_…`. Open it in a browser. The first start makes a client for this machine, with the host name as its name, and `cograph demo` also makes a demo project: a 9-second sting with two shots, sound, a sequence and a board. Click your name at the bottom left to change it. Your past work then shows the new name.

To link the command onto your PATH: `ln -s "$PWD/bin/cograph" ~/.local/bin/cograph`.

## Things to try

The screen has three columns: the projects and threads, the conversation of the open thread, and the **space** of that thread. A thread is one agent on one branch for one task. The space is a free canvas of what that task needs you to look at. The agent and you decide what goes in it.

1. Press **+ new thread**. An empty thread opens. Write what you want; a small model names the thread from your first message. For example: "Make two style-frame options for the logo end card as stills, one warm and one cool." Or: "In shot logo, make the squares land with a bounce and add a whoosh before the first one. Render it."
2. Watch the agent work in the middle column. Its stills, renders, draft renders and boards appear in the space as cards.
3. Double-click a card to open it. A render or a video plays frame by frame with its sound: step with ← and →, loop with `i` and `o`, and compare with another version or a reference video (wipe, side by side, difference). **contact sheet** opens the contact sheet of a render for drawing too.
4. Draw: `s` pen, `h` highlight, `a` arrow, `r` rectangle, `d` oval, `t` text, `e` eraser (removes one shape), `z` undo. Then press **→ add to chat**: the frame with your drawing goes into the chat composer. Write your words there and send. The agent gets the image, and a JSON of each shape (its place in pixels, its colour, the text of a text shape). It can ask for a full-size crop of one shape with `cograph crop`.
5. Drop or paste files on the space (references, fonts, screenshots, videos, sound). Each file becomes part of the project, under `assets/`, so every agent of the project finds it with `cograph files`. They go into the composer too, so they reach the agent with your next message. The `→` button of a card puts any card into the composer.
6. When the thread is done, press **settle**. Its branch goes into the merge queue, which merges it into main. A branch that conflicts gets a merge thread.
7. Click the name of the project on the left to open the project view. The middle column is the chat of the project agent. It does the work of the project above one thread: it reads what each thread did and writes to its agent, reads the change log, makes threads, settles or archives a thread when you ask, says which branch waits in the merge queue and why a merge failed removes assets that no live branch uses, makes exports and artifacts from approved work, and sets up the fleet. It runs in the main checkout of the project and does not commit there; work reaches main only through the merge queue.
8. The tabs of the project view are on the right: **overview**, **main** (the server render of main, so each machine shows the same pixels), the asset store, the artifacts and the fleet. An artifact is a file in any format that a person asks an agent for: a PSD, an SVG, a zip of an After Effects collect, p5.js code, a script as text. It can deliver an approved item in another format.
9. Open **fleet** to bring in other machines. The invite box shows a QR code and one command at a time: for a browser, a terminal or a render worker. The network box sets how the server is served (localhost, lan or tailscale), and the join token is under "addresses and join token". Or ask the project agent in words, for example "serve this on tailscale".

## Update the fleet

To open the fleet page, click the **machines** title in the sidebar. The **update fleet** button of the fleet page updates cograph on the server and on each online render worker. The **update** button on the page of a machine updates that machine only. Each machine pulls its cograph checkout from GitHub with a fast-forward, builds it, and starts again. The fleet page shows the commit that each machine runs, and the state of its last update.

- `cograph serve`, `cograph demo` and `cograph worker` start again only when you start them with `bin/cograph`. That launcher starts cograph again after an update. Without it, the update builds the new commit, and you start cograph again yourself.
- The server stops the agent turns that run, and starts its renders again. A worker updates when it has no render.
- An update stops when the checkout has local changes. When the build fails, the checkout goes back to the commit before.
- A browser loads the new client when the server starts again. A machine that only joined from a browser or a terminal runs no cograph process, so it has nothing to update.
- A render worker on the server machine uses the checkout of the server, so the update of the server does not start it again. Start that worker again yourself after an update.
- A worker from before this change cannot update itself. Update it by hand one time: `git pull`, `npm run build`, and start the worker again.

## Extensions

People change cograph with extensions, not with changes to its code. Ask the project agent, for example "change my colors to this palette", "make me a panel where I add effects to a render", or "make a timeline editor for the team". The agent builds an extension, checks it, takes a picture of it, and fixes it. You keep the extension when cograph updates.

An extension is a folder with `extension.json`. It can add:

- **panels**: tabs in the right column. A panel is an HTML page in a sandboxed frame. It uses the SDK (`/ext-sdk/cograph.js`) to call the API as the person, to read and write the files of a thread, to run actions, and to write to the agents.
- **actions**: scripts that the server runs for a panel, a person or an agent, for example ffmpeg on a render.
- **skills**: instructions that let the agents use the extension too.
- **a theme**: the color tokens of the client, for each person who chooses it.

The scope says who sees an extension:

| Scope | Where it is | Who sees it |
| --- | --- | --- |
| user | `~/.cograph/extensions/` | the owner, and the people the owner shares it with |
| fleet | `~/.cograph/extensions/` | each person of the fleet |
| project | `extensions/` of the project | each person of the project. It lands through a thread and the merge queue. |

The **extensions** tab of the project view lists them, shows the log of each one, and sets your theme. Other people's user extensions are at the end of the list, so you can add one to yours. Or ask the project agent: "did somebody make a panel for X?"

[web/ext-sdk/GUIDE.md](web/ext-sdk/GUIDE.md) is the guide that agents read. It is the contract of API version 1. `web/ext-sdk/cograph.d.ts` has the types of the SDK.

## Commands

```
cograph serve [--port N] [--host H] [--home DIR] [--no-agents] [--no-review] [--model M]
cograph demo                         serve, and make the demo project on the first start
cograph fleet                        the address and the join token of the server on this machine
cograph join --server URL --token T      join a fleet from a terminal on another machine
cograph worker --server URL --token T    join a fleet as a render worker
cograph migrate to <ssh host>        move the server of this machine to another machine
cograph help                         all commands, also the ones that agents use
```

The data goes to `~/.cograph` (or `COGRAPH_HOME`): the database, the project repositories and worktrees, the asset store and the renders.

## Move the server to another machine

`cograph migrate` copies the data directory to another machine and changes each path in it to the new place. The copy holds the projects, the threads and their worktrees, the renders, the asset store, the secrets, the logins and the Claude session of each agent, so each thread continues its conversation on the new machine.

1. Stop the server on the old machine.
2. Install cograph on the new machine, and make sure that `ssh <host>` works without a password prompt.
3. On the old machine, run `cograph migrate to <host>`. If `cograph` is not on the PATH of a non-interactive shell there, add `--remote-cograph "node ~/cograph/bin/cograph"`.
4. On the new machine, run `cograph serve`.
5. On each other machine, run `cograph join` and `cograph worker` again with the new address. The join token did not change.

The data on the old machine does not change. Do not start the old server again: two servers with one history go apart. Without ssh, use `cograph migrate pack -o server.tar` on the old machine and `cograph migrate unpack server.tar` on the new one. When the new data directory holds projects already, `--force` moves them to a backup folder first. An open library change does not move, because its worktree is in the cograph checkout of the old machine. Approve it or drop it first.

## Security

Read this before you serve cograph on a network.

- By default, the server listens only on `127.0.0.1`. The `lan` and `tailscale` modes let other machines connect.
- Give the join token only to people that you trust with your machine. Each person who joins can start agents, and the agents run commands on the server with no permission prompts.
- In `lan` mode, the server uses plain HTTP. Another device on the network can read the token. Use `tailscale` mode when you can.
- An extension panel runs with the login of the person who opens it. Add an extension only from a source that you trust. This includes the `extensions/` folder of a project that you clone.
- An agent can read the files of the user that runs the server, and this includes `~/.cograph`. A file or a web page with hostile instructions can make an agent misuse them. Run the server as a separate user when the work uses files that you do not trust.

## Development

```
npm run build        compile the server and bundle the client
npm run typecheck
npm run check:code   every function in src/ is 80 lines or less, and no code uses any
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
| `src/server/ext/`, `src/extsdk/`, `web/ext-sdk/` | Extensions: the registry, the check, the actions and the panel files on the server; the SDK of the panels; the guide, the types and the base style of the panels. |
| `templates/` | The project template, the demo project, and the skills that each project ships to its agents. |
