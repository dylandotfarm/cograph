---
name: reaper-render
description: Write, read and render REAPER projects (.rpp) — build a session from a JSON spec of tracks, audio items, volume, pan, markers and render settings, list what a .rpp holds, and render a mix to WAV with headless REAPER under Xvfb. Use for an audio mix or a stem of a cograph piece, or for a .rpp from a sound designer.
---

# REAPER projects

An `.rpp` file is plain text: a tree of chunks. A chunk starts with `<NAME params` and stops with `>`. The scripts need only the Python standard library.

```
python scripts/rpp_build.py spec.json out.rpp      write a project from a JSON spec
python scripts/rpp_info.py  project.rpp            print tracks, items, markers, regions, render settings as JSON
python scripts/rpp_info.py  project.rpp --tree     print the full chunk tree as JSON
python scripts/rpp_info.py  project.rpp --check    exit 1 when an item points to a missing media file
python scripts/rpp_render.py project.rpp --out renders/mix.wav
python scripts/rpp_render.py project.rpp --dry-run print the REAPER command only
```

`scripts/rpp.py` is the library: `parse`, `serialize`, `summary`, `build`. Use it in your own script for a change that the CLIs do not do.

## The spec

The docstring of `rpp_build.py` shows the full spec. In short:

- `tempo`, `time_signature`, `sample_rate`.
- `tracks`: `name`, `volume`, `pan`, `mute`, `solo`, `items`.
- An item: `file`, `position`, `length`, `offset` (the start in the source), `volume`, `pan`, `fade_in`, `fade_out`, `name`.
- `markers` (`position`, `name`) and `regions` (`start`, `end`, `name`).
- `render`: `file`, `bits` (16, 24 or 32), `channels`, `sample_rate`, `bounds` (`project`, `custom`, `time_selection`, `all_regions`, `selected_items`, `selected_regions`), `start`, `end`, or `cfg` (a base64 format from a project that REAPER saved).

Times are in seconds. A volume is a linear gain: 1.0 is 0 dB, 0.5 is about -6 dB. A pan goes from -1 (left) to 1 (right). The script reads the length of a WAV item when the spec has no `length`. It reads PCM and 32-bit float WAV files. Give `length` for MP3, FLAC and OGG items.

Use a path relative to the `.rpp` file for each item. REAPER finds a relative `FILE` from the folder of the project.

## The render settings

- `RENDER_FILE` is the output path. `RENDER_PATTERN` is empty, so REAPER uses `RENDER_FILE` as it is. When `RENDER_PATTERN` is not empty, REAPER uses `RENDER_FILE` as a folder and the pattern as the file name.
- `RENDER_FMT 0 <channels> <rate>`: 0 is the master mix. A rate of 0 means the project rate.
- `RENDER_RANGE <bounds> <start> <end> 18 1000`: the first field is the bounds above (1 is the full project).
- The `<RENDER_CFG` chunk holds the output format as base64. It is not in `RENDER_FMT`. The first four bytes are a FourCC in reverse order, `evaw` for WAV. For WAV, the next byte is the bit depth:

| Format | `RENDER_CFG` |
| --- | --- |
| WAV 16-bit | `ZXZhdxAAAA==` |
| WAV 24-bit | `ZXZhdxgAAA==` |
| WAV 32-bit float | `ZXZhdyAAAA==` |

For another format (FLAC, MP3, OGG, a WAV with BWF chunks or markers), make the setting in the Render dialog of REAPER, save the project, and copy the base64 line of `<RENDER_CFG`. Then give it as `render.cfg`. `rpp_info.py` shows the `cfg` and the format name of each project.

## Headless render

`rpp_render.py` runs:

```
xvfb-run -a reaper -newinst -nosplash -ignoreerrors -cfgfile <ini> -renderproject <copy.rpp>
```

- REAPER renders with the settings in the project, then exits.
- The script renders a copy next to the original, so relative media paths still work.
- `--out` sets `RENDER_FILE` and an empty `RENDER_PATTERN` in the copy only. The script then makes sure that REAPER wrote a file at `--out`, not a folder.
- With no `--out`, the script changes `$project` in `RENDER_PATTERN` to the name of the original project. Thus the render does not get the name of the copy (`.render-XXXX`).
- Without `--cfgfile`, the script gives REAPER a new empty `reaper.ini` in a temporary folder. Thus the render does not read or change the configuration of the person. Give `--cfgfile` when a render needs plug-in paths or a license from a real `reaper.ini`.
- `-ignoreerrors` stops the dialog for a missing file. REAPER then renders silence for that item. Run `rpp_info.py --check` before the render.
- Install `xvfb` on a Linux machine with no display. Use `--no-xvfb` on a machine with a display.
- An unlicensed REAPER can show a nag dialog at the start. The `--timeout` (600 seconds) stops a render that waits for a dialog. At the timeout, the script stops the full process group (`xvfb-run`, Xvfb and REAPER) and exits with code 1.

## What the format holds, and what a round trip loses

- `parse` then `serialize` keeps each chunk, each line and each raw data line (plug-in state, notes) in the same order. It can change the quote character and the indent. It does not change values.
- `summary` reads only tracks, items, markers, regions, tempo and render settings. It does not read envelopes, folder tracks, sends, MIDI or plug-in parameters. Plug-in state is base64 that only the plug-in can read.
- `build` writes one take per item, no envelopes, no FX and no sends. The routing is each track to the master.
- `build` writes the item volume in the first field of the item `VOLPAN`. `summary` reads the item volume as the first field times the third field.
- A new GUID goes on each track and item at each build. Do not compare two builds as text.

## Safety

- Do not write over a `.rpp` from a person. Write a new file, and tell the person its name.
- REAPER can keep a `.rpp-bak` and an `-undo` file next to a project. Do not commit them.
- Commit a render only when the person asks for it in the repository.
- For a new export of cograph work for an editor, use `cograph export otio` or `cograph export edl` (the nle-interchange skill).
