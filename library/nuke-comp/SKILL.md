---
name: nuke-comp
description: Write, read and change Nuke .nk comp scripts as text (Read, Write, Merge2, Transform, Grade, Blur, Constant, Text2; Read paths; frame range), and render them with nuke -x on a worker that has Nuke.
---

# Nuke comp scripts

The scripts read and write the `.nk` text directly. They do not use the Nuke Python API. The build, inspect and retarget scripts run on the server with no Nuke and no license. The render needs a worker with Nuke and a Nuke license.

```
python scripts/nk_build.py graph.json -o comp.nk           JSON node graph -> .nk
python scripts/nk_inspect.py comp.nk [--io]                .nk -> JSON nodes, knobs, edges (--io: frame range, Read and Write nodes)
python scripts/nk_retarget.py in.nk -o out.nk \
    [--replace OLD=NEW] [--set-file NODE=PATH] [--write-replace OLD=NEW] \
    [--frames FIRST-LAST [--read-range] [--write-range]]
python scripts/nk_render.py comp.nk [--frames 1001-1100] [--write Write1] [--interactive] [--dry-run]
python scripts/nk_render.py --python job.py [--dry-run] [-- ARGS]   runs nuke -t job.py ARGS
```

`scripts/nk.py` is the library under the four commands: `parse`, `summary`, `build`, `Editor` (knob changes), `encode` and `decode`.

## The JSON graph

```json
{"version": "15.1 v1",
 "root": {"format": {"width": 1920, "height": 1080, "pixelAspect": 1, "name": "HD_1080"}, "fps": 24, "first": 1001, "last": 1100},
 "nodes": [
  {"class": "Read", "name": "Read_BG", "inputs": [], "pos": [0, -300], "knobs": {"file": "/plates/bg.####.exr", "file_type": "exr", "first": 1001, "last": 1100}},
  {"class": "Merge2", "name": "Over", "inputs": ["Read_BG", "Read_FG"], "knobs": {"operation": "over"}}]}
```

- `inputs` lists input 0 first. For a Merge2, input 0 is B and input 1 is A. Use `null` for an empty input.
- `mask` names the node for the mask input. The script writes `inputs 2+1`.
- A knob value can be a number, a string, a boolean, a list (`{a b c}`), a format object, or `{"raw": "..."}`. Use `raw` for an expression or a curve, for example `{"raw": "{curve x1001 0 x1100 1}"}`.
- A Read with `first` and `last` also gets `origfirst`, `origlast` and `origset`. A Write with `first` and `last` also gets `use_limit true`.
- Use the knob names of Nuke: Root `first_frame`, `last_frame`, `fps`, `format`. Write `file`, `file_type`, `channels`. Grade `white`, `gamma`, `multiply`. Transform `translate`, `rotate`, `scale`, `center`. Text2 `message`, `box`, `font_size`. The scripts do not check knob names. Nuke ignores an unknown knob and prints a warning.

## What the format holds

- The file starts with `#!` and `version 15.1 v1`, then `Root { ... }`, then the nodes.
- A node takes `inputs N` nodes from the top of a stack (default 1). The top of the stack is input 0. `push 0` is an empty input. `set N1 [stack 0]` and `push $N1` connect one node to more than one node.
- The parser follows `Group` ... `end_group`. A node in a group has the name `Group.Node`.
- The parser does not evaluate Tcl. A path with `[value ...]` or `$env` stays as text, and retargeting changes only the literal text.
- In a quoted value, Nuke evaluates `[...]` and `$name` when it loads the script. `\[` and `\$` keep them as text in the knob. The build and retarget scripts write these escapes for a string value. Use `{"raw": "..."}` for Tcl that Nuke must evaluate at load.
- The parser gives a name like `Blur1` to a node with no `name` knob. Nuke can give a different name.
- `clone` nodes, gizmo contents and `define_window_layout_xml` are kept as text but not read.

## Retarget

`nk_retarget.py` changes only the knobs that you name. All other text stays the same, so a diff shows only the changed lines.

- `--replace` changes the `file` and `proxy` knobs of each Read. `--write-replace` changes the `file` of each Write.
- The retarget keeps the escapes of `[`, `$` and `\` in a quoted path. `file "\[getenv SHOW]/plates/a.exr"` stays an expression that Nuke evaluates at render time.
- `--frames` sets `first_frame`, `last_frame` and `frame` of the Root. `--read-range` also sets `first`, `last`, `origfirst` and `origlast` of each Read. `--write-range` sets `first`, `last` and `use_limit` of each Write.
- The script adds a knob that is not in the node. For example, Nuke does not write `last_frame` when it is 100.

## Render (route 2, on a worker)

`nk_render.py` runs `nuke -x [-i] [-X WRITE] -F FIRST-LAST script.nk`. The default range is the Root range. It makes the folder of each Write file before the render.

- `-x` renders all Write nodes that are not disabled. `-X` renders one Write node.
- `-F` comes before the script name. Repeat `--frames` for more ranges. `1001-1100x2` renders each second frame.
- `nuke -x` and `nuke -t` take a render license (`nuke_r`). `--interactive` adds `-i` (or `-ti`) to take an interactive license (`nuke_i`) in place of a render license.
- For `import nuke` in a normal Python, set `NUKE_INTERACTIVE=1` to take an interactive license.
- `--python FILE` runs `nuke -t FILE`. Put the arguments for FILE after `--`, for example `nk_render.py --python job.py --dry-run -- shot sh010`.
- Set `NUKE_BIN` or `--nuke` when the executable is not `nuke` (for example `Nuke15.1`).
- When Nuke is not on PATH, the script stops with code 127. Do not install Nuke on the server. Run the render on a worker with Nuke: find it with `cograph tools`.

## Safety

- Write the changed script to a new file (`-o`). Keep the original script of the artist.
- Run `nk_inspect.py --io` on the result before a render, and check each Read path and the range.
- Change a Write path to a new version folder before a render. A render writes over the frames that are in the folder.
- Commit a `.nk` file only when the person asks for it in the repository.
