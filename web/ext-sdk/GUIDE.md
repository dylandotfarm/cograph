# Write a cograph extension

An extension changes cograph for the people who use it, without a change to the code of cograph. cograph keeps the extension when it updates. An extension is a folder with `extension.json`, and it can add four things:

| What | What it does |
| --- | --- |
| Panels | Tabs in the right column of the client, in the project view, the thread view, or both. A panel is an HTML page. Panels can be real time: the people in a room see each other's cursors and edits. |
| Actions | Scripts that the server runs for a panel, a person or an agent. For work that a browser cannot do: ffmpeg, Python, a file on disk. |
| Skills | Instructions for the agents of cograph. With a skill, an agent can use the extension too. |
| Theme | The colors of the client, for the people who choose the theme. |

Use only what this guide describes. It is the contract of API version 1. An extension that uses only this contract works after an update. Do not change the files of cograph. Do not read or change the page of the client from a panel.

## The scope

The scope says who sees an extension.

| Scope | Where the folder is | Who sees it |
| --- | --- | --- |
| `user` | the folder of the server (`cograph ext new` prints it) | the owner, and the people that the owner shares it with |
| `fleet` | the folder of the server | each person of the fleet |
| `project` | `extensions/<name>/` of the project | each person of the project; it lands through the merge queue |

A thread sees the version of a project extension in its own worktree. The other views see the version in main.

## The loop

1. Make the folder: `cograph ext new <name> --scope user|fleet|project --description "<one line>"`. The project agent uses the tool `extension_new`. You get a skeleton: a manifest and one panel.
2. Write the files in the folder that the command prints.
3. Check: `cograph ext check <name>`. It reads the manifest and the files, and it parses each script with `node --check`. Then each browser loads the panels of the extension again.
4. Look: `cograph ext shot <name> [--panel <id>]` writes a PNG of the panel as a person sees it. Read the PNG. Fix what is wrong, and go to step 3.
5. Read the log: `cograph ext logs <name>`. It has the errors of the panel in the browsers of people, the lines that the panel logs, and the output of each action.
6. A project extension is part of the worktree: commit it with `cograph change -m "<why>"`.

A person also sees an error of a panel in a bar above it, with a button that sends the error to the agent.

## extension.json

```json
{
  "name": "render-fx",
  "title": "render fx",
  "description": "Add color, blur and grain to a render, and show the result in the space",
  "apiVersion": 1,
  "panels": [
    { "id": "main", "title": "fx", "entry": "panel.html", "where": ["thread", "project"] }
  ],
  "actions": {
    "apply": { "run": ["node", "actions/apply.mjs"], "description": "Apply the effects to a render", "timeout": 300 }
  },
  "skills": "skills",
  "theme": { "title": "night", "tokens": { "--accent": "#7aa2ff" } }
}
```

- `name` is the name of the folder: lower-case letters, digits and `-`.
- `description` is one line. Agents and people find the extension by it. Say what it does and when to use it.
- `apiVersion` is `1`.
- Each field after `apiVersion` is optional.
- `panels[].title` is the label of the tab: 24 characters or less. Keep it short.
- `panels[].where`: `project`, `thread`, or both. Both when it is not given.

## A panel

A panel is an HTML page in a sandboxed frame. The frame has no origin, so the page cannot call the API with `fetch`. It uses the SDK, and the client calls the API for it with the login of the person.

```html
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/ext-sdk/cograph.css">
<script src="/ext-sdk/cograph.js"></script>
</head>
<body>
<div class="box">
  <div class="box-title">renders</div>
  <div id="list" class="list"></div>
</div>
<script src="panel.js"></script>
</body>
</html>
```

```js
// @ts-check
/// <reference path="<the path that the skeleton gives>" />
(async () => {
  const ctx = await cograph.ready;
  const list = document.getElementById("list");
  const renders = /** @type {{ id: string, target: string, version: number | null, status: string }[]} */ (await cograph.renders.list());
  for (const r of renders.filter((x) => x.status === "done")) {
    const row = document.createElement("div");
    row.className = "row";
    const img = document.createElement("img");
    img.src = cograph.renders.frameUrl(r.id, 0);
    img.width = 160;
    img.className = "stage";
    row.append(img, `v${r.version} ${r.target}`);
    list?.append(row);
  }
  cograph.on("render", () => location.reload());
})();
```

Rules for a panel:

- Load `/ext-sdk/cograph.css` and `/ext-sdk/cograph.js` with these absolute paths. Do not copy them: cograph serves the version that matches it.
- Put the code in a `.js` file, not in the page. `cograph ext check` parses each `.js`, `.mjs` and `.cjs` file.
- Wait for `cograph.ready` before you call the SDK.
- Use the color tokens (`var(--accent)`) and the classes of `cograph.css`. Do not set colors of your own: the panel then follows the theme of the person.
- For the `src` of an `<img>`, a `<video>` or a link, use `cograph.url(path)` or the helpers of `cograph.renders`. A plain path of the API does not work in the frame.
- Keep each file of a library that you need in the folder of the extension. The machines of the fleet can be offline.
- The frame can use `alert`, forms, downloads and pop-ups. It cannot use the storage of the browser in a reliable way: use `cograph.data`.
- Several people can use a panel at the same time. Listen to the events of the server (`cograph.on`) to show what changes.

## The SDK

`/ext-sdk/cograph.d.ts` has each type. The most used calls:

| Call | What it does |
| --- | --- |
| `await cograph.ready` | The context: `me`, `project`, `thread` (or null in the project view), `extension`, `panel`, `view`, `tokens`. |
| `cograph.api.get(path)`, `post(path, body)`, `request(method, path, body)` | The HTTP API of cograph, as the person. A path starts with `/api/`. |
| `cograph.url(path)` | An absolute address of the API with the login, for `src` and `href`. |
| `cograph.bytes(path)` | The bytes of a file of the API. |
| `cograph.renders.list()` | The renders of the open thread (in the project view: of the project). Each has `id`, `target`, `version`, `status`, `info`. |
| `cograph.renders.videoUrl(id)`, `frameUrl(id, n)`, `contactUrl(id)` | The video, one frame (a JPEG), the contact sheet. |
| `cograph.files.list()`, `read(path)`, `readJson(path)` | The files of the project: the worktree of the thread, or main (`{ from: "main" }`). |
| `cograph.files.write(path, text, { message })` | Write a text file in the worktree of the open thread. With a message, it is a commit with a change record in the name of the person. |
| `cograph.project.source()` | The project, parsed: the shots, the sequences, the boards, the edit. |
| `cograph.space.add(blob, name, { title, note })` | Put a file in the space of the open thread. |
| `cograph.action(id, input)` | Run an action of this extension on the server. The answer has `ok`, `result`, `files` and `url(file)`. |
| `cograph.agent.send(text)` | Write to the agent of the open thread, or to the project agent in the project view. |
| `cograph.data.get()`, `set(value)` | One JSON value for each person: settings and presets. |
| `cograph.on(type, f)` | The events of the server for this project: `render`, `thread`, `item`, `space`, `note`, `change`, `merge`, `assets`, `artifacts`, `theme`, or `*`. |
| `cograph.toast(text)`, `cograph.open.render(id)`, `open.thread(id)`, `open.tab(id)` | The client shows a message, or opens something. |
| `cograph.log(...)`, `warn(...)`, `error(...)` | Lines for the log of the extension. An error of the page goes there by itself. |

A render, as `cograph.renders.list()` and `GET /api/renders/<id>` give it:

```ts
{
  id: string; project_id: string; thread_id: string | null;
  target: string;            // shot:<id>, sequence:<id>, edit, or file:<name> for a file in a space
  version: number | null;    // null for a draft
  draft: boolean;
  status: "queued" | "rendering" | "done" | "failed" | "cancelled";
  review: "none" | "pending" | "agent-review" | "agent-changes" | "changes" | "ready" | "approved";
  info: { frames: number; width: number; height: number; rate: [number, number]; hasAudio: boolean; seconds: number } | null;
  created: string; finished: string | null;
}
```

The files of a done render: `video.mp4` (H.264 with sound), `frames/00000.jpg` and on (one JPEG for each frame, numbered from 0), `contact.png`.

The API paths that a panel uses most:

```
GET  /api/projects/<project>/renders[?thread=<id>]   the renders
GET  /api/renders/<id>                               one render: status, info (frames, width, height, fps), checks
GET  /api/projects/<project>/source[?thread=<id>]    the project, parsed
GET  /api/projects/<project>/files[?path=<p>&thread=<id>]   the list of files, or the text of one
GET  /api/projects/<project>/threads                 the threads
GET  /api/threads/<id>/items                         the chat of a thread
GET  /api/threads/<id>/space                         the cards of the space
GET  /api/projects/<project>/notes                   the review notes
GET  /api/projects/<project>/assets                  the asset store
```

## Real time: rooms and shared documents

A **room** belongs to one extension in one project, and has a name: one document, one board. Each person with the panel open in the room sees the others at once. The rooms of a project extension are the same in main and in each thread: a document that a person makes in a thread is there after the merge, and in each other thread.

```js
const room = await cograph.room("board-main");
room.self;                       // { id, name, color }: you
room.peers;                      // Map of the others: { id, name, color, presence }
room.presence({ x: 120, y: 40 }); // your cursor: the others get a "presence" event
room.send({ ping: 1 });           // a message for the others now; it is not kept
room.append({ op: "add", ... });  // an entry of the log: the others get it now, and a person who comes later reads it
room.on("presence", (peer) => drawCursor(peer));
room.on("append", (entry, peer) => applyOp(entry.data));
room.on("join", (peer) => {}); room.on("leave", (peer) => {});
await cograph.rooms.list();       // the rooms of the extension in the project: the documents, the boards
```

For a document that several people edit at the same time, use a **shared document**: a [Yjs](https://docs.yjs.dev) document that the room keeps. Load `/ext-sdk/yjs.js` before `/ext-sdk/cograph.js`; it sets the global `Y`.

```html
<script src="/ext-sdk/yjs.js"></script>
<script src="/ext-sdk/cograph.js"></script>
```

```js
const { doc, room, Y } = await cograph.sharedDoc("doc-plan");
const text = doc.getText("body");        // a Y.Text; a board uses a Y.Map or a Y.Array
text.observe(() => render(text.toString()));
text.insert(0, "hello");                 // each person in the room gets it
room.presence({ cursor: Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, 5)) });
```

- Use the presence of the room for cursors, selections and the tool of each person. Use `peer.color` for the cursor of a person.
- Keep the presence small, and send it at most about 20 times a second.
- The log keeps each update. The first person in the room compacts the log into the state of the document when the log is long.
- For an editor library that binds to Yjs (for example `y-codemirror.next`, `y-prosemirror`), install it in the folder of the extension with npm, and bundle it with `cograph ext bundle <name> <entry.js>`. The bundle uses the `Y` of `/ext-sdk/yjs.js`, so the library and `cograph.sharedDoc` share one Yjs.

**Agents and actions write to rooms too**, so the chat can add work to a panel that people have open:

- `cograph ext room <name>` lists the rooms; `cograph ext room <name> <room>` prints the log and the people in it.
- `cograph ext room <name> <room> --append '<json>'` appends an entry. Each person with the room open gets it at once. `--send` sends a message that is not kept.
- An action or a script reads and writes the same over HTTP: `GET /api/extensions/<key>/rooms/<room>?project=<id>`, `POST …/append { data }`, `POST …/send { data }`, `POST …/compact { data, upto }`.
- To change a shared document in a script, import Yjs from `process.env.COGRAPH_YJS`. Read the log, apply each `{ y }` entry with `Y.applyUpdate`, change the document, and append `{ y: <base64 of Y.encodeStateAsUpdate(doc, stateVectorBefore)> }`.

Give your extension a skill that says how an agent adds to a room: the format of the entries, or the action that does it.

## The chat: send to chat, and @ items

A panel can put things into the chat of the view, so a person can show them to the agent:

- `cograph.chat.attach(blob, "region.png")` puts a file into the composer of the open thread. The agent gets the image with the next message. Use it for a "send to chat" button on a selection or a region.
- `cograph.chat.insert("@[frame 2] ")` puts words into the composer.

A panel can also give **items to the @ menu** of the chat. A person types `@` and sees them next to the renders and the assets:

```js
const shot = await cograph.assets.upload(pngBlob, "frame-2.png");   // { hash }
await cograph.mentions.set([{
  id: "frame-2", label: "frame 2", detail: "board main",
  text: "Frame 2 of the board in room board-main of the extension board: 1920x1080, 6 shapes. Add to it with `cograph ext room board board-main --append '{...}'` (see the board skill).",
  image: shot.hash,
}]);
```

When a person names an item, the agent reads its `text`, and sees its `image`. Write the text for the agent: what the item is, where its data is, and how to change it.

## Sites: a zip artifact as a website

An artifact that is a zip of a website (an `index.html` at the top, or in the one folder of the zip) can show as the website itself:

```js
const list = await cograph.artifacts.list();      // the newest first
const site = await cograph.artifacts.site(list[0].id);
frame.src = site.url;                             // an <iframe> in the panel
```

- The site has no origin, as a panel does. Its scripts, CSS animations, videos and relative links work. A link that starts with `/` does not: use relative paths in the site.
- `cograph.artifacts.fileUrl(id)` is the zip itself, for a download link.
- Each version that an agent delivers (`cograph artifact site.zip`) is one more artifact, so a panel can list the versions and switch between them.

## npm packages

Install a package in the folder of the extension (`npm install <package>`; the folder of an extension can have `package.json` and `node_modules`). Then make one script for the panel:

```
cograph ext bundle <name> src/panel.js -o panel.bundle.js
```

The page loads `panel.bundle.js`. `cograph ext check` does not read `node_modules`.

## An action

An action is a command. The server runs it in the folder of the extension, and waits for it.

- **stdin** has one JSON object: `{ "input": <what the panel gave>, "context": { "projectId", "threadId", "root", "out", "ext", "by" } }`. `root` is the worktree of the thread, or main.
- **The environment** has the variables of the `cograph` command: `COGRAPH_URL`, `COGRAPH_TOKEN` (the login of the person or the agent that ran it), `COGRAPH_PROJECT_ID`, `COGRAPH_THREAD_ID`, and also `COGRAPH_OUT` (the folder for its files), `COGRAPH_EXT_DIR` and `COGRAPH_ROOT`. The `cograph` command is on the `PATH`, so a script can run `cograph show <file>` to put a file in the space.
- **Tools**: `COGRAPH_YJS` is the path of Yjs for a script (`await import(process.env.COGRAPH_YJS)`). `COGRAPH_CHROME`, when the server has one, is a headless Chrome: `"$COGRAPH_CHROME" --headless=new --no-pdf-header-footer --print-to-pdf=out.pdf file.html` makes a PDF of a page. ffmpeg and Python are on the server too. For a file format with no tool on the server (for example `.docx`, which is a zip of XML files), write the file with Python or Node.
- **The output**: print the result as JSON on the last line. Write the files in `COGRAPH_OUT`. The panel gets `run.files`, and `run.url(file)` for each one.
- **The exit code** is 0 when it worked. On an error, write the reason on stderr. The log of the extension gets it.
- An action stops after `timeout` seconds (300 when not given).

```js
// actions/apply.mjs
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const { input } = JSON.parse(readFileSync(0, "utf8"));
const api = async (path) => (await fetch(process.env.COGRAPH_URL + path, { headers: { authorization: `Bearer ${process.env.COGRAPH_TOKEN}` } })).json();
const render = await api(`/api/renders/${input.render}`);
const src = `${process.env.COGRAPH_URL}/api/renders/${render.id}/file/video.mp4?token=${process.env.COGRAPH_TOKEN}`;
const out = join(process.env.COGRAPH_OUT, "fx.mp4");
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", `eq=saturation=${input.saturation ?? 1}`, "-c:a", "copy", out]);
console.log(JSON.stringify({ file: "fx.mp4" }));
```

An agent runs the same action with `cograph ext run <name> <action> --input '<json>'`.

## Skills

`"skills": "skills"` names a folder of skills, one folder for each skill, with `SKILL.md`:

```
skills/
  render-fx/
    SKILL.md
```

```markdown
---
name: render-fx
description: Add color, blur or grain to a render with the render-fx extension
---

# render-fx

Run `cograph ext run render-fx apply --input '{"render":"<id>","saturation":1.4}'`.
The result names a file in COGRAPH_OUT; show it with `cograph show <file>`.
```

The agents of the people who see the extension find the skill with `cograph skills find` and read it with `cograph skills read`. `skill.json` is optional for the skill of an extension.

## A theme

`theme.tokens` sets the color tokens of the client. Give a color for each token that you change; the others keep the colors of cograph. A person chooses the theme in the extensions tab, or the agent sets it (`cograph ext theme <name>`, or the tool `extension_theme`). A theme does not change a person who did not choose it.

The tokens:

| Token | Where |
| --- | --- |
| `--bg` | the page |
| `--surface`, `--surface-alt` | cards, buttons, raised parts |
| `--sunken` | text boxes, logs |
| `--canvas` | the space behind the cards |
| `--stage` | behind a video or a frame |
| `--grid` | the dots of the space |
| `--border`, `--line` | borders and lines |
| `--text`, `--muted`, `--subtle`, `--faint` | text, from strong to weak |
| `--accent`, `--accent-dim` | the main color, and its dark form for a background |
| `--success`, `--success-dim`, `--info`, `--warning`, `--warning-dim`, `--danger`, `--danger-text` | states |
| `--working` | an agent that works |
| `--code` | code in the chat |
| `--user-bg` | the messages of people |

For a theme from a palette of a person: keep the contrast of `--text` on `--bg` at 7:1 or more, and of `--muted` on `--bg` at 4.5:1 or more. Use the strongest color of the palette for `--accent`. Make `--surface`, `--surface-alt` and `--sunken` small steps from `--bg`.

## What to do when the contract is not enough

Some requests need a part of cograph that this contract does not give: a new kind of item in the chat, or a hook into the renderer. Do not change the code of cograph, and do not reach into the page of the client. Tell the person which part is missing, and build the part that the contract allows.
