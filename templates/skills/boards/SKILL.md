---
name: boards
description: Write and change a cograph storyboard — board.json, one file per frame with a drawn scene, sticky notes and arrows — and answer board notes. Use in a board thread or when a brief or script must become a board.
---

# Boards in cograph

A board is the plan of the film: one frame for each shot, in story order, with what happens, how it moves and what we hear. A person reviews the board, draws on its frames and writes notes. When the person approves the board, cograph starts one shot thread for each frame.

1. Read `brief.md` and `script.md`. Decide the shots: usually one frame for each beat of the script.
2. Write `boards/<board>/board.json` with the frame IDs in story order.
3. Write one file for each frame in `boards/<board>/frames/`. Each frame has a `title`, a `description`, `motion`, `sound`, a `duration` in frames, and a `scene`: a few layers that show the key moment of the shot. Keep a scene simple (3 to 8 layers): composition, colour, type and scale. Place frames in a row: `x` = 0, 720, 1440, … with `w` = 640.
4. Add sticky notes for open questions and arrows for transitions (`items/`).
5. Look at each frame: `cograph still board:<board>/<frame>` and read the PNG.
6. Commit with `cograph change -m "<why>"` and stop the turn. The person reviews the board in the client. A board needs no render.
7. Board notes arrive like render notes, with the board frame and a drawing. Answer each one, commit with `--note <id>`, and stop.

Do not make the shots in a board thread; the shot threads do that after the approval.
