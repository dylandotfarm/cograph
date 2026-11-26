---
name: rive-rml
description: Write a Rive scene as RML (Rive Markup Language) from a JSON spec — an artboard, shapes, keyed animations and a state machine with inputs — check it, build or screenshot it with the Rive CLI, and list the artboards, state machines and inputs of a .riv file. Use for a Rive animation for a web or app player, or to read a .riv file that a person gives you.
---

# Rive RML and the Rive CLI

RML is the XML text form of a Rive file. The Rive CLI (`rive`) compiles the `.rml` files of a project folder to a `.riv` file for the Rive runtimes. A project folder has a `rive.yaml` with a `name:` line. The sources are [the RML page](https://rive.app/docs/runtimes/advanced-topic/rml) and [the CLI command reference](https://rive.app/docs/cli/reference/commands).

The scripts are in `scripts/`. They use the Python standard library only. Each script prints JSON and has `--help`.

```
rml.py write spec.json build/logo            write build/logo/rive.yaml and build/logo/scene.rml, then check them
rml.py write spec.json build/logo --force    replace the two files
rml.py check build/logo                      check the structure of each .rml file of the folder
rive_build.py verify build/logo              rive build/logo --verify --format=json (does it compile?)
rive_build.py inspect build/logo             rive inspect build/logo --json (what did it build?)
rive_build.py screenshot build/logo out.png --advance 1s --viewport 800x600
rive_build.py publish build/logo             rive build/logo --publish: writes build/logo/build/logo.riv
riv_info.py scene.riv [--objects]            artboards, animations, state machines, inputs, view models
```

`rive_build.py` runs `rml.py check` first, and stops when the check finds an error. It finds `rive` in `$RIVE_BIN`, on `PATH`, or in `~/.rive/bin`. When there is no CLI, it returns 127. Add `--dry-run` to see the command and run nothing.

## The spec

```json
{"name": "button",
 "artboard": {"name": "Button", "width": 400, "height": 200, "background": "1D1D1D"},
 "shapes": [{"name": "Pill", "type": "rectangle", "x": 200, "y": 100, "width": 240, "height": 72,
             "cornerRadius": 36, "fill": "57A5E0", "stroke": {"color": "FFFFFFFF", "thickness": 3}}],
 "animations": [{"name": "Idle", "fps": 60, "duration": 120, "loop": "pingPong",
                 "keys": [{"shape": "Pill", "property": "x",
                           "frames": [{"frame": 0, "value": 200}, {"frame": 120, "value": 260}]}]},
                {"name": "Press", "keys": [{"shape": "Pill", "property": "scaleX",
                                            "frames": [{"frame": 0, "value": 1}, {"frame": 12, "value": 0.92}]}]}],
 "stateMachine": {"name": "Main", "entry": "Idle",
                  "inputs": [{"name": "pressed", "type": "boolean"}, {"name": "reset", "type": "trigger"}],
                  "transitions": [{"from": "Idle", "to": "Press", "duration": 150,
                                   "when": [{"input": "pressed", "value": true}]}]}}
```

`tests/fixtures/button.json` is a full example.

- A shape `type` is `rectangle`, `ellipse` or `triangle`. `x` and `y` are the center of the shape.
- A color is `RRGGBB` or `AARRGGBB` hex. RML stores ARGB, so `57A5E0` becomes `FF57A5E0`.
- A key `property` is `x`, `y`, `rotation`, `scaleX`, `scaleY`, `opacity`, `width` or `height`.
- Write `rotation` in degrees. The script writes radians, because RML uses radians.
- A `frame` is a frame at the `fps` of the animation (default 60). An `ease` is `linear` (the default) or `hold`.
- `loop` is `oneShot` (the default), `loop` or `pingPong`. `duration` is in frames. Without it, the last key sets the duration.
- An input `type` is `number`, `boolean` or `trigger`. A number input takes `op`: `equal`, `notEqual`, `lessThan`, `lessThanOrEqual`, `greaterThan` or `greaterThanOrEqual`.
- A transition `from` is an animation name or `any`. `duration` is in milliseconds.
- The state machine has one layer. It plays when the file loads, because the script sets `defaultStateMachineId` on the artboard.

## What the spec cannot hold

The spec covers a small part of RML. For more, write the RML by hand. Add a second `.rml` file to the project folder: all the `.rml` files of a folder compile as one document, and they share one set of ids. Do not guess a type or a property name. Ask the CLI:

```
rive schema Rectangle             the properties, the defaults and the property keys of a type
rive schema Shape --animatable    the properties that an animation can key
rive docs format                  the RML structure; rive docs gotchas lists silent failures
```

The spec has no gradients, paths with vertices, text, images, bones, layouts, listeners, cubic easing, color keys, view models or data binding. For new work, Rive tells users to use data binding (view models) in place of state machine inputs. The runtimes still read inputs.

## Checks

`rml.py check` reads the XML only. It finds a root that is not `<Rive version="1" kind="fragment">`, a `<Backboard>` in a fragment, an id that is not `N:N` or that repeats, an `...Id` attribute that points to no element, a color with `#`, a layer with no `<EntryState>`, and a condition that uses an input of a different state machine. It does not know the properties of each type. A clean check is not a clean build.

Do the three checks of the Rive documentation, in this order. Each one finds problems that the others do not find:

1. `rive_build.py verify`: the project compiles.
2. `rive_build.py inspect`: the `problems` list is empty, and the objects are the objects that you expect.
3. `rive_build.py screenshot`: look at the PNG. A shape with no fill passes the first two checks.

A screenshot with no advance shows the rest pose, not the first frame of the animation. The script uses `--advance 1` when you give no value.

## Reading a .riv file

`riv_info.py` reads the binary format directly, with no runtime and no WASM. It gives the format version, each artboard with its size, its animations (name, fps, duration, loop) and its state machines (name, layers, and inputs with their type and default value), the view models with their properties, and the assets. With `--objects`, it also counts the object types of each artboard.

- The reader knows the property types from `scripts/riv_core_keys.json`. `gen_core_keys.py` writes this file from a checkout of rive-app/rive-runtime. Run it again when a new file has a property that the reader does not know.
- When the reader cannot read past an object, it stops there. It keeps what it read and adds the problem to `problems`.
- The reader does not read keyframe values, paths or the hierarchy of the objects.

## Round trips

- A `.riv` file does not go back to RML. To edit a file from the Rive Editor, ask the person for a `.rev` export, and run `rive create <dir> --from-rev=<file.rev>`. That gives a `scene.rml` and its assets as files.
- The `.riv` file keeps the names of the objects. It does not keep the RML ids, the comments or the editor-only properties.

## Safety

- Do not run `rive_build.py publish` without the agreement of the person. It needs `rive login`. Each publish counts against the monthly CLI allowance of a Workspace. On the Free plan, the CLI adds a watermark to the `.riv` file.
- `verify`, `inspect` and `screenshot` need no login and work offline. Use them for each check.
- Do not run `rive push`, `rive pull` or `rive library publish`. They change the files in the Rive account of the person, and `rive pull` writes over the local project.
- `rml.py write` does not replace `rive.yaml` or `scene.rml` without `--force`. Before you use `--force` on a folder, make sure that nobody edited `scene.rml` by hand.
- A file with scripts (`.luau`) for the web must come from `--publish`. The web runtimes refuse unsigned scripts. This skill writes no scripts.

For a Lottie file of a cograph shot, use `cograph export lottie` (the nle-interchange skill), not this skill.
