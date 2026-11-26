---
name: avid-interchange
description: Read and write Avid Media Composer interchange files — AAF sequences (pyaaf2), ALE logs, CMX 3600 EDLs — and list the clips and sequences of an AVB bin (read-only). Use when a person gives you a file from Media Composer, or asks for a file to import into it.
---

# Avid interchange

These scripts read and write the files that Media Composer exchanges with other tools. They do not control Media Composer.

For a NEW export of cograph work (a shot, a sequence or the edit), use `cograph export otio` or `cograph export edl` (the `nle-interchange` skill). Use this skill for a file that comes from Media Composer, or for a log or a sequence that Media Composer must import.

Set up the scripts once:

```
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

When `python3 -m venv` fails (no `ensurepip`), use `uv venv --seed .venv` in its place.

All the scripts print JSON. Each script has `--help`. A write command does not replace a file that exists, unless you give `--force`.

## AAF (`scripts/aaf_tool.py`)

```
aaf_tool.py read  cut.aaf                read the top-level sequences: tracks, clips, source timecode, markers
aaf_tool.py write seq.json -o seq.aaf    write a sequence with one video track (V1) and a timecode track
```

- `read` gives for each clip the record timecode, the duration, the clip name, the tape name and the source timecode. To find the source timecode, the script follows the clip to the master clip, the file mob and the tape mob.
- `read` gives the markers (DescriptiveMarker): the frame, the comment, the user, the colour and the track.
- `read` shows a dissolve as a `transition`, and an effect as the name of the effect on the clip. It does not read the parameters of an effect.
- `write` takes `{"name", "rate", "start", "drop", "clips": [{"name", "tape", "source_in", "duration" or "source_out", "gap", "path"}], "markers": [{"frame", "comment", "user", "color"}]}`. `--help` shows an example.
- `write` makes a tape mob, a file mob and a master clip for each clip. The file links to no media. Media Composer shows the clips offline. Tell the person to relink them to the media (Relink, or Source Browser).
- To make a new AAF from the JSON of `read`, give each clip `"source_in"` from `source_tc`, and `"tape"`, `"name"` and `"duration"` from the clip. `read` does not give the gaps. Calculate each `gap` from the record frames.
- `write` sets the colour of a marker as RGB. The colours are red, green, blue, cyan, magenta, yellow, black and white.

An AAF from Media Composer can hold much more: audio levels, effects, multicam groups, nested sequences. `read` gives only the clips of each track. Do not change an AAF from Media Composer and send it back. Write a new AAF with `write`, or write an EDL.

## ALE (`scripts/ale.py`)

```
ale.py read  rushes.ale                 read the Heading, the columns and the rows
ale.py write rushes.json -o rushes.ale  write an ALE (add --crlf for CR LF line ends)
```

- The JSON is `{"heading": {"FPS": "25", ...}, "columns": [...], "rows": [{"Name": ..., ...}]}`.
- Media Composer needs the columns `Name`, `Tracks`, `Start` and `End`. `write` stops when one is missing, or when a timecode is not correct for the `FPS`.
- `End` is the timecode after the last frame of the clip.
- `Tracks` holds the tracks of the clip, for example `V`, `VA1A2` or `A1A2`.
- A column without a name stays in `columns` as `""`, so each value stays under the correct header. The rows do not contain the values of that column.
- A value cannot hold a tab or a line break. `write` changes each one to a space.
- Use an ALE to add or change the column data of clips. In Media Composer, the person uses Import, or Merge Events, to add the data to a bin.

## EDL (`scripts/edl.py`)

```
edl.py read  cut.edl --fps 25           read the events, the clip names, the speeds and the markers
edl.py read  cut.edl                    25 fps, or 29.97 when the EDL is drop frame
edl.py write cut.json -o cut.edl        write a cuts-only CMX 3600 EDL
```

- `read` gives each event: the reel, the track, the transition (`C`, `D`, `W001`), the four timecodes, the duration, `FROM CLIP NAME` and `TO CLIP NAME`, and the speed of an `M2` line. It gives `* LOC:` lines as markers.
- `read` gives `fps` (the timecode base: 30 for 29.97) and `drop` in the JSON. `write` uses them.
- Without `--fps`, `read` uses 25, or 29.97 (base 30) when the EDL has `FCM: DROP FRAME` or `;` in a timecode. Give `--fps` for all other rates. With `--fps 25` and a drop-frame EDL, `read` stops with an error.
- A dissolve has two lines with the same event number. The first line is the outgoing clip.
- `write` takes the JSON of `read`, or a short form: `{"title", "fps", "drop", "start", "events": [{"reel", "track", "source_in", "source_out" or "duration", "record_in", "clip_name"}], "markers": [{"timecode", "color", "comment"}]}`.
- An event with `record_in` starts there. An event without it starts after the event before it, or at `start`.
- `write` makes a cut in place of each dissolve or wipe, and skips an event that has no duration. It prints a warning for each.
- `write` does not write a speed (`M2`). An event with a speed plays at 100% for its record duration, and `write` prints a warning.
- `write` makes a reel name of more than 8 characters shorter, and prints a warning. Give `--long-reels` when the person imports into a tool that reads long reel names.
- An EDL has one video track and simple transitions. It has no effects, no audio levels and no nested sequences. The clip name is only a comment.

## AVB bins (`scripts/avb_bin.py`, read-only)

**Warning:** Do not write a bin. Do not change a bin that is open in Media Composer. Media Composer can overwrite or damage the bin.

```
avb_bin.py list     Rushes.avb           list the master clips and the sequences
avb_bin.py list     Rushes.avb --all     also list the source mobs, the subclips and the precomputes
avb_bin.py sequence Cuts.avb "Cut 1"     list the clips and the markers of each track of one sequence
```

- The script refuses a bin when it finds a lock file (`.lck`). It looks in the folder of the bin, and in each parent folder up to the folder of the project (the folder with the `.avp` file).
- The script copies the bin to a temporary folder and reads the copy.
- Do not give `--force` to read a locked bin. Give it only when the person tells you that Media Composer is closed. A project on a local disk can be open without a lock file, so ask the person first.
- `list` gives the name, the type, the mob ID, the edit rate, the length, the tracks and the start timecode.
- `sequence` gives the clip name, the record timecode, the duration and the offset in the source clip. It does not give the source timecode. For the source timecode, ask the person to export an AAF or an EDL of the sequence.
- To put clips or a sequence into a bin, write an AAF or an ALE. The person imports it into a bin in Media Composer.

## What a round trip loses

| From Media Composer | What stays | What is lost |
| --- | --- | --- |
| AAF to `read` JSON to `write` AAF | V1 clips, source timecode, tape names, markers | Audio, other video tracks, effects, transitions, media links, clip colours |
| ALE to `read` JSON to `write` ALE | All the columns and the rows | The order of the heading lines (`write` adds missing defaults) |
| EDL to `read` JSON to `write` EDL | Cuts, reels, timecodes, clip names, markers | Dissolves, wipes, speed (`M2`), gaps without `record_in` |
