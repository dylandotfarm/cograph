---
name: cograph
description: The cograph work loop for an agent in a cograph thread — check, look, commit with a change record, render for review, answer review notes, find the tool skills for an app, make a skill from the work of a thread or from a video, and deliver artifacts in the format that a person asks for. Use at the start of every cograph task and whenever review notes arrive.
---

# The cograph loop

You work in a cograph thread: a git worktree on its own branch, with a server that renders, checks and collects review notes. The `cograph` command talks to that server. `COGRAPH_THREAD_ID` and `COGRAPH_PROJECT_ID` are set for you.

## 1. Know the project and the task

- `cograph files` lists everything in the project: the notes in `docs/`, the brief and the script, the assets that people supplied (with the family inside each font file), the artifacts, and the source. Run it first, as you would list the files of a new repository.
- Read `brief.md`, `script.md` and each file in `docs/`. They hold what earlier agents and people decided.
- `cograph status` shows the thread, its renders and the open notes.
- `cograph tools` shows the apps of the fleet: the machine, the version, the routes and the free instances of each app. Run it when a request names an app, such as After Effects or Blender, to see if a machine of the fleet has it.
- Read the `cograph-format` skill before you write a project file.

## Find the file that a person means

People name things loosely: "use Some Font", "the purple from the brand", "the logo I sent". Match the words to the files yourself:

- A font: `cograph files` shows the family inside each font file. `assets/fonts/someFont.ttf` can hold the family "Some Font". A text layer can name either the family or the file name.
- An image, a sound or a reference: look at the names and the folders under `assets/`, and read an image to check it.
- A fact: look in `docs/`, `brief.md` and `script.md`.

If two files could match, or none does, ask. Do not guess silently.

## Keep what the project must remember

When a person tells you something that a later agent must know, write it in `docs/` and commit it: the brand colours, the type rules, a decision about the tone, the name of the font to use. For example `docs/style-guide.md` or `docs/decisions.md`. One topic in one file, with a heading on the first line, so `cograph files` shows what each file is about. Update a file that exists before you start a new one.

The project keeps three kinds of files apart:

- `assets/`: the files that people supply. A file that a person drops into the space or attaches to a message is in the project already, under `assets/fonts/`, `assets/images/`, `assets/video/`, `assets/sound/` or `assets/files/`.
- `docs/`: the notes that agents keep.
- Artifacts: the files that you deliver with `cograph artifact`. They are not in git.

A project can grow its own folders as the work needs them, for example `tools/` for scripts. Keep these three apart.

## Find the skills for an app

The skills for creative tools (Premiere, After Effects, Blender, Nuke and others) are in a library on the server, not in your skill list. When a request names an app, or needs one ("fix the Premiere XML", "make this in After Effects"):

1. Find the skills for the request:

   ```
   cograph skills find "fix the markers in the Premiere XML that the editor sent"
   cograph skills find "build the comp" --app com.adobe.AfterEffects
   ```

   You get at most five skills. For each skill: its name, why it fits, its route (`file`, `headless`, `instance` or `computer`), and where it runs.

2. Read each skill that you need, and follow it:

   ```
   cograph skills read premiere-interchange
   ```

   This prints `SKILL.md` and the files of the skill (scripts and tests), with the folder that holds them.

`cograph skills list [--app <id>]` prints the whole catalog. If no skill fits, do the work with the tools that you have, and say that the library has no skill for it.

`find`, `read` and `list` also see the skills of this project, in `skills/`. A project skill comes first, and it hides a library skill with the same name.

## Make a skill

A person can ask for a skill in the conversation: "That was a great effect. Log the thought process behind it as a skill." "Here is a video of how I set up my files. Watch it and make a skill for it."

### 1. Get the scope

A skill is for this project or for all projects. If the request does not say which, ask the person.

- **This project**: a house style, a rule of the client, the file layout of this job. The skill goes in `skills/<name>/` of your worktree, and lands with `cograph change`, as other work.
- **All projects**: a technique that does not depend on the project. The skill goes on a branch of the library. A person approves it before it merges.

Do not put a skill in `.claude/skills/`. That folder holds only the loop skills, and Claude Code lists each of them in each turn.

### 2. Make the folder

```
cograph skills new warm-glow --scope project --description "A glow that reads as a light: a sharp core and a soft outer pass"
cograph skills new lens-flare --scope all
```

The command prints the folder. It holds `SKILL.md` with headings to fill in, `skill.json` with `source` set to this thread and its commits, `scripts/` and `tests/`. Write the description on one line: the finder reads it to choose a skill. In `skill.json`, set `apps` (the IDs of the apps, as `cograph tools` names them; empty when the skill needs no app), `routes` (`file`, `headless`, `instance` or `computer`) and `runsOn` (`server`, `worker` or `instance`). A skill for all projects is in a folder outside your worktree; write it there.

### 3. Write the skill from the work of this thread

You have what you need in the thread:

- the messages of the person, with the notes and the drawovers;
- the change log (`cograph changes`): why each change happened, and which note it answered;
- the scripts that you wrote and ran, and the files that you changed;
- the renders, and the approval.

Keep the reasons, not only the steps. For example: "The glow reads as a light, not a blur, because the core stays sharp and only the outer pass is blurred. The person asked for less bloom on frame 40, so the outer radius is 0.6 of the first try." Put the scripts and the parameters in `scripts/` as files. Name the approved render as the example of the result.

### 4. Write the skill from a video

A video that a person drops gets a review package: a JPEG for each frame and a contact sheet.

1. Read the contact sheet. Then find the frames where the picture changes, and read them:

   ```
   mkdir -p .cograph/scenes
   ffmpeg -i talk.mp4 -vf "select='gt(scene,0.3)',showinfo" -vsync vfr .cograph/scenes/%04d.png 2>&1 | grep pts_time
   ```

2. Read the words of the sound, with a time for each line:

   ```
   cograph transcribe talk.mp4 -o .cograph/talk.txt
   ```

   If the command says that the machine has no speech-to-text program, tell the person, and work from the pictures.
3. Write the steps, with a frame number or a time for each step. Ask the person about each step that the video does not make clear. Do not guess.
4. Write the skill. Name the video in `SKILL.md` as the reference.

A video that sets up files (folder names, file names, project templates) can often become a script. Write the script in `scripts/`, and run it once in a scratch folder to check it.

### 5. Learn from public skills (optional)

```
cograph skills scout "JSX scripts that build an After Effects comp from JSON"
```

The scout reads the web and runs no code. It returns the URL, the license and a note for each source. Read a source before you use any of it. Keep only what the license lets you use, and name each source in `source` of `skill.json`.

### 6. Show it, and land it

Show `SKILL.md` to the person with `cograph show <the folder>/SKILL.md`, and change it for each note. Run `cograph skills list` to check that the skill reads correctly. Then:

- **This project**: `cograph change -m "<why>"`.
- **All projects**: `cograph skills submit <name> -m "<why>"`. A person approves it with `cograph skills approve <name>`. To answer a note after the submit, change the files and submit again. When a person does not want the skill, or the merge fails, close the change with `cograph skills drop <name>`; then the skill is free for a new change.

`cograph skills promote <name>` copies a skill of this project to a new branch of the library, and submits it. Use it when a person asks for a project skill in all projects.

## 2. Change the source

Write the JSON files of the project format. After each change:

```
cograph validate
```

Fix each error before you go on. A warning is information.

## 3. Look at your work

You cannot judge motion from the JSON. Look at pixels:

```
cograph still shot:intro --frame 30          one frame to a PNG; read the PNG
cograph still board:main/f1                  a board frame
cograph render shot:intro --draft            a quick half-size render and a contact sheet
cograph frame <render-id> 45                 one frame of a render, as a JPEG
```

Each command prints the path of the image. Use the Read tool on it. Look at the frames where something changes: the first frame, the frames round each keyframe, and the last frame. See the `frame-check` skill.

## 4. Commit with a reason

```
cograph change -m "Slow the title rise to 20 frames, as the board asks"
cograph change -m "Move the logo up 40 px" --note 3f2a91c0
```

- The reason says why, not only what.
- Add `--note <id>` for each review note that the change answers. The note then shows as addressed.
- `cograph change` formats the files, validates, stores new versions of working assets, commits with a `Cograph-Change:` trailer and records the change. Do not use `git commit` directly: the reviewer flags a commit without a trailer.
- To record a script that edits the source: `cograph change -m "<why>" -- python3 tools/scale_all.py`.

## 5. Show the work in the space

Each thread has a **space**: a free canvas that the person looks at next to this conversation. You and the people decide what goes in it. Put there what the person must look at, in the form that fits the task:

```
cograph show .cograph/stills/shot-title-40.png --title "the title at its peak"
cograph show exports/styleframe.png --note "two options: left warm, right cool"
cograph show reference/walk-cycle.mp4               a video plays frame by frame, with its sound
cograph show board:main                             a board, drawn live from your worktree
cograph show preview:sequence:main                  a draft render of the worktree, before a full render
cograph show --text "Question: should the logo stay on screen to the end?"
cograph space                                       what the space holds now
```

A render goes into the space by itself. People draw on items, write notes on frames, and drop their own files (references, screenshots, drawovers, sounds) into the space. All of it comes back to you as one message of feedback.

Do not force a pipeline: a still can be the final output, a video can be a reference for a board, a board can be the whole task.

## 6. Render for review

```
cograph render shot:intro
cograph render sequence:main
cograph render edit
```

A full render renders the last commit, so commit first. The command waits for the render and prints the checks: frame count, frame rate, black frames, frozen frames, loudness, missing assets, and a compare with the last approved render. Fix a failed check before review if you can.

When a message of a person comes while the command waits, the wait stops and the render goes on. Read the message. To wait for the render again, run the `cograph wait --render <id>` command that the output gives.

Then **stop your turn** and say what you did and what you rendered. The automated reviewer looks next, then a person. Do not render the same commit again while you wait.

## 7. Deliver artifacts

An **artifact** is the file that a person takes away. The person says what they want, and the format is theirs to choose: a layered PSD, an SVG, a zip of an After Effects collect, p5.js code, a PDF, the script as a text file. The artifact does not have to be the item that the person approved. A person can approve a PNG and ask for the artifact as a PSD.

When a person asks for an artifact:

1. Make the file in the format that they ask for, with any tool that you have: a script, a headless DCC tool, `cograph export`, `zip`. Look at it before you deliver it.
2. Deliver it:

```
cograph artifact out/title.psd --of render:3f2a91c0 --request "a layered PSD of the approved frame"
cograph artifact sketch.js --of shot:intro --request "the shot as p5.js code"
cograph artifact script.txt --request "the script as a text file"
cograph artifacts                                   the artifacts of this thread
```

- `--of` names what the artifact delivers: `render:<id>`, `board:<id>`, `thread:<id>`, or a target. Leave it out when the artifact delivers nothing that was approved.
- `--request` says in a few words what the person asked for.
- An artifact is one file. Put a directory into one file first, for example `zip -r collect.zip collect/`.
- If you cannot make the format that the person asks for, say so and say what you can make. Do not deliver a file in another format with the name of the format that they asked for.

The artifact goes into the artifacts tab of the project, next to the item that it delivers.

### Work on the asset store

The asset store holds each binary file of the project. A person can ask you to work on many of its files at once.

```
cograph assets --ext psd                            list the PSD files, and where each one is used
cograph assets --kind video --unused                list the videos that nothing uses
cograph assets get --ext psd --out /tmp/psd          download each PSD file
cograph assets cleanup --dry-run                    show what cleanup would remove, and the space it frees
cograph assets cleanup                              remove each file that nothing uses
```

- The filters are `--kind image|video|audio|text`, `--ext <ext>` and `--unused`. Give hashes after `get` or `cleanup` to pick single files.
- To give a person a batch of files, download the batch, put it in one zip, and deliver the zip as an artifact: `zip -j psd.zip /tmp/psd/* && cograph artifact psd.zip --request "all my PSD files"`.
- Run `cleanup` only when a person asks for it. Run it with `--dry-run` first, and tell the person how many files it removes. Cleanup cannot be undone. It keeps each file that main or a live branch uses.

## 8. Read drawovers

A person draws on a frame, an image, a contact sheet or a board frame, and puts the drawing in the chat. You get an image of it, and a JSON block for each drawover:

- `on`: what the drawing is on: a render and its frame (or frame range), a video, an image of the space, a contact sheet, or a board frame, with the full size in pixels.
- `shapes`: each shape with its `index`, `type` (pen, highlight, arrow, box, ellipse, text), `color`, and `bbox` in pixels (`px`) and from 0 to 1 (`norm`). A text shape has its `text`. An arrow has `from` and `to`; it points at `to`. On a contact sheet, each shape lists the `frames` that it covers.

Look closer when you need to:

```
cograph drawover 3f2a91c0                 the JSON again
cograph crop 3f2a91c0 --shape 2           a full-size crop round shape 2 (the frame from the full-size video, not the proxy)
cograph crop 3f2a91c0 --rect 0.4,0.2,0.3,0.3   any region, from 0 to 1
cograph crop 3f2a91c0                     the whole full-size frame
```

Each command prints the path of a PNG. Read it.

## 9. Answer the feedback

Feedback comes back as a message. Each note has an ID, the item it is on (a frame or a frame range of a video, an image, a board frame), a text, and often an image of a drawing (the path is in the message, under `.cograph/notes/`). Files that people put in the space are in the project under `assets/`; the message names each path. Read each image and each file.

For each note:

- Change the source, and commit with `--note <id>`; or
- If you do not change it, say why: `cograph note reply <id> "<why>"`.

Then show or render the next version, and stop your turn.

## Files from people

A file that a person drops into the space or attaches to a message is part of the project at once: the server adds it to `assets.json` under `assets/<kind>/`, puts it in your worktree, and commits the manifest. The message names its path. Use it from there.

To bring in a file of your own, or to make a copy that a tool may save:

```
cograph import tools/out/bg.png --as assets/images/bg.png
cograph import assets/files/scene.blend --as assets/scenes/scene.blend --kind working
```

A reference file is read-only (a link into the store). A working file is a copy that a tool may save; `cograph change` stores each new version.

## Rules

- Work only in your worktree. The one exception is the folder of a skill for all projects that `cograph skills new --scope all` prints.
- Never push and never merge into main. A person approves; the merge queue merges.
- When you need an answer from a person before you can continue, run `cograph ask "<question>"` and stop the turn. The thread shows "question" in the sidebar until a person answers. A turn that only reports what it did ends with no `cograph ask`.
- A message of a person can come while you work. You get it when a tool call ends. To wait for anything, run `cograph wait <time>` (`cograph wait 10m`, `cograph wait 1h --render <id>`), not `sleep`: a message stops `cograph wait` at once, but `sleep` keeps the message from you until it ends. Give the Bash call a timeout longer than the wait, up to 3600000 ms.
- `cograph sync` merges main into your branch when you need work that merged after your thread started.
- If a task is not possible in the format, say so. Do not fake it with an image of text.
