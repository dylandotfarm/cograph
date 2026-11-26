# Notes for agents in this cograph project

This directory is a cograph project: motion graphics as text files in git. A cograph thread runs you in a git worktree on its own branch.

- Read the `cograph` skill for the loop, and the `cograph-format` skill before you write a project file.
- Each entity has its own JSON file. The file name is the ID. `cograph fmt` writes the canonical form; `cograph change` runs it for you.
- `cograph files` lists everything in the project. Run it first.
- Binary files (images, sound, fonts) are not in git. `assets.json` names each one by its SHA-256. A file that a person drops or attaches is in `assets/` already. Bring in a file of your own with `cograph import`.
- `docs/` holds the notes that agents keep: a style guide, decisions. Read it first, and write there what a later agent must know.
- Commit only with `cograph change -m "<why>"`. Each commit then has a `Cograph-Change:` trailer and a record in the change log.
- Never push, and never merge into main. A person approves; the merge queue merges.
- A person asks for artifacts in any format: a PSD, an SVG, a zip, p5.js code, a text file. Make the file and deliver it with `cograph artifact <file> --of <item> --request "<what they asked for>"`.
- `skills/` holds the tool skills of this project. Reach them with `cograph skills find` and `cograph skills read`. Do not put them in `.claude/skills/`: that folder holds only the loop skills.
