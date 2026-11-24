---
name: frame-check
description: Check your own motion graphics before review — which frames to look at, what to look for, and how to read the automated checks. Use before each full render and after each draft.
---

# Check the frames

You cannot see motion in JSON. Before you ask for a review, look at the pixels.

## Which frames

- The first frame and the last frame.
- The frame of each keyframe, and 2 frames before and after it.
- Each `in` and `out` of a layer.
- The frames of each audio cue.
- For a sequence: the frames round each cut and inside each crossfade.

Use `cograph still <target> --frame N` for a single frame, `cograph render <target> --draft` for a contact sheet of twelve frames, and `cograph frame <render-id> N` for one frame of a render.

## What to look for

- Text that goes outside the frame or under another layer. Keep text inside the title-safe area: 10% from each edge.
- A layer that pops in or out with no motion when the board asks for a move.
- A magenta square: an image asset that is missing.
- Colour: does it match the brief and the board?
- Spacing and alignment: are related items on one line, and is the space between them equal?
- Motion: does a move ease out, or does it stop hard? Are moves offset, or does everything move on the same frame?

## The automated checks

| Check | Means | Usual fix |
| --- | --- | --- |
| Frame count | The video has the frames that the target asks for | A renderer problem: report it |
| Frame rate | The video has the rate of `cograph.json` | A renderer problem: report it |
| Black frames | A frame is almost black | A layer has the wrong `in`, or opacity is 0 |
| Frozen frames | The picture holds still for a second or more | Add motion to a hold, or accept it for an end card |
| Loudness | Integrated LUFS and peak | Change the `gain` of the cues |
| Assets | A file of the manifest is missing | `cograph import` it again |
| Compare | Frames that differ from the last approved render | Check that only the frames you meant to change changed |
