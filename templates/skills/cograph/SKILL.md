---
name: cograph
description: The cograph work loop for an agent in a cograph thread — check, look, commit with a change record, render for review, answer review notes, and deliver artifacts in the format that a person asks for. Use at the start of every cograph task and whenever review notes arrive.
---

# The cograph loop

You work in a cograph thread: a git worktree on its own branch, with a server that renders, checks and collects review notes. The `cograph` command talks to that server. `COGRAPH_THREAD_ID` and `COGRAPH_PROJECT_ID` are set for you.

## 1. Know the task

- Read `brief.md` and `script.md` if they exist.
- `cograph status` shows the thread, its renders and the open notes.
- Read the `cograph-format` skill before you write a project file.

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
cograph show preview:sequence:main                  a live preview of a target, before a render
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

Feedback comes back as a message. Each note has an ID, the item it is on (a frame or a frame range of a video, an image, a board frame), a text, and often an image of a drawing (the path is in the message, under `.cograph/notes/`). Files that people put in the space are copied to `.cograph/files/`. Read each image and each file.

For each note:

- Change the source, and commit with `--note <id>`; or
- If you do not change it, say why: `cograph note reply <id> "<why>"`.

Then show or render the next version, and stop your turn.

## Files from people

A person can drop a file into the thread. It arrives in `.cograph/files/`. To use it in the project:

```
cograph import .cograph/files/1700000000-bg.png --as assets/images/bg.png
cograph import .cograph/files/music.wav --as assets/sound/music.wav
cograph import .cograph/files/scene.blend --as assets/scenes/scene.blend --kind working
```

A reference file is read-only (a link into the store). A working file is a copy that a tool may save; `cograph change` stores each new version.

## Rules

- Work only in your worktree.
- Never push and never merge into main. A person approves; the merge queue merges.
- `cograph sync` merges main into your branch when you need work that merged after your thread started.
- If a task is not possible in the format, say so. Do not fake it with an image of text.
