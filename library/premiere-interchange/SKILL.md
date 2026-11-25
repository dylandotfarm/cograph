---
name: premiere-interchange
description: Read and change a sequence that Premiere Pro exported as FCP7 XML or OTIO — list clips and markers, reorder clips, add markers, conform media paths, change speed, split a sequence — and write a file for Premiere to import. Also reads a .prproj.
---

# Premiere interchange

Use this skill for a file that comes from Premiere Pro: "fix the Premiere XML", "write Python to change this sequence", "relink the media of this export". The scripts run on the server, and Premiere is not necessary.

For a new export of cograph work (a shot, a sequence or the edit), do not use this skill. Run `cograph export otio` (the `nle-interchange` skill).

## The formats

| File | Read | Write | Notes |
| --- | --- | --- | --- |
| FCP7 XML (`.xml`, `<xmeml>`) | yes | yes | Premiere imports and exports it. The scripts change the XML directly, with the Python standard library. |
| OTIO (`.otio`) | yes | yes | Premiere 26.0 and later imports and exports it. The scripts use `opentimelineio`. |
| Premiere project (`.prproj`) | yes | **no** | XML in gzip, with no public schema. The scripts read the sequence names and the media paths. |

Premiere does not import FCPXML (the format of Final Cut Pro X). Do not write FCPXML for Premiere.

**Never write a `.prproj` file.** Premiere can refuse it, or lose work. To change a sequence, tell the person to export it from Premiere (File > Export > Final Cut Pro XML, or OTIO), and change that file.

## Set up

The FCP7 XML commands need only Python 3.9 or later. The OTIO commands and `convert` need the packages in `requirements.txt`. Install them in a virtual environment outside the project:

```
python3 -m venv /tmp/premiere-venv
/tmp/premiere-venv/bin/pip install -r <skill>/requirements.txt
```

`<skill>` is the folder that `cograph skills read premiere-interchange` names.

## The commands

```
python3 <skill>/scripts/premiere.py info FILE
python3 <skill>/scripts/premiere.py markers FILE [--add FRAME:NAME[:COMMENT] ...] [--out OUT]
python3 <skill>/scripts/premiere.py reorder FILE --track V1 --order CLIP,CLIP,... --out OUT
python3 <skill>/scripts/premiere.py conform FILE (--map OLD=NEW ... | --search DIR ...) --out OUT
python3 <skill>/scripts/premiere.py speed FILE --clip CLIP --percent 50 --out OUT
python3 <skill>/scripts/premiere.py split FILE --at FRAME,FRAME,... --out-dir DIR
python3 <skill>/scripts/premiere.py convert IN OUT
```

- `info` prints JSON: the sequences, the tracks (`V1`, `V2`, ..., `A1`, ...), each clip with its start, end, in, out, media path and speed, and the markers. Run it first, and use the names and the frames that it prints.
- `markers` prints the markers of the sequence and of each clip. With `--add`, it adds a sequence marker at a frame.
- `reorder` puts the clips of one track in a new order. Name each clip of the track one time. The clips start at the start of the first clip, with no gaps. The linked clips on other tracks (for example the audio of each shot) move with them. A clip with no link (for example a music bed) stays where it is.
- `conform` changes the media path of each file. `--map /Volumes/RAID/=/mnt/raid/` replaces the start of a path. `--search DIR` finds each file by its name in `DIR` and its subfolders. The JSON names each file with no new path: tell the person about each one.
- `speed` sets the speed of one clip and its linked clips, in percent: 50 is half speed, 200 is double speed. The later clips of those tracks move, so the edit has no gap and no overlap.
- `split` cuts the sequence at each frame, and writes one file for each part: `DIR/<name>-part1.xml`, and so on. A clip across a cut becomes two clips. Each part starts at frame 0 and keeps its markers.
- `convert` changes the format: `.xml` to `.otio`, or `.otio` to `.xml`. It uses the FCP7 adapter of OTIO, so it loses more than the other commands (see below). Use it only when the person needs the other format.

The rules for each command:

- All times are frames in the timebase of the sequence. A clip marker is in the source frames of its clip.
- A clip is a name (`A001_C003.mov`), a clip ID of the XML (`clipitem-2`), or `TRACK:N` (`V1:2` is the second clip of V1). A name finds the video clip first. When two clips have the same name, use the ID or `TRACK:N`.
- A command that changes the file writes to `--out`, with the extension of the input. It never changes the input file.
- When an XML file has more than one sequence, give `--sequence NAME`.
- An error goes to stderr with the exit code 1. Read it: it says what to do.

In Python, import the modules directly: `fcp7` (FCP7 XML), `otio_ops` (OTIO) and `prproj`. Each has the same functions: `load`, `save`, `info`, `markers`, `add_marker`, `reorder`, `conform`, `speed` and `split`. Write a new script next to the change in the project, not in this folder.

## What a round trip keeps and loses

The FCP7 XML commands change only the elements of the operation. Each other element stays as Premiere wrote it: effects and their keyframes, colour labels, logging data and the settings of the sequence. The FCP7 XML format itself loses this from a Premiere sequence, before the scripts read it:

- Most effects of Premiere: Lumetri colour, warp stabilizer, third-party plug-ins. FCP7 XML keeps the basic motion, opacity, crop, speed and a small set of standard filters.
- The parameters of a MOGRT (a Motion Graphics template) and of the Essential Graphics panel. A MOGRT comes back as a plain clip, or not at all. Change the parameters of a MOGRT in Premiere.
- Adjustment layers, nested sequences as a link to the project, multicam clips, and track mattes.

OTIO keeps less than FCP7 XML: clips, gaps, transitions, markers, media paths, and a speed as a linear time warp. It loses all other effects. `convert` from XML to OTIO, then back, loses the effects of the XML.

## Limits

- `reorder`, `speed` and `split` refuse a track that has a transition. This includes the track of a linked clip, for example an audio crossfade on A1. Tell the person to remove the transitions in Premiere, export again, and add them after the change.
- `reorder` refuses a move that makes two clips overlap. This can occur when a track with linked clips also has a clip with no link, for example a sound effect on A1.
- `speed` does a constant speed only, and no reverse. It refuses a clip that has a speed ramp (time remapping with keyframes), because it would remove the ramp.
- In an FCP7 XML clip at a speed that is not 100 percent, the in and the out point are in retimed frames, as in Final Cut Pro 7. The script removes the Premiere ticks of that clip, so Premiere reads the frames. After the person imports a speed change, ask them to look at the first and the last frame of the clip.
- OTIO has no links between clips. In an OTIO file, `reorder` and `speed` also change each clip on another track with the same name and the same start. `reorder` refuses an OTIO file when such a track does not match the track that you name, one clip for one clip: for example, A1 has a sound effect, or a shot has no audio. Otherwise the audio would go out of sync. For that edit, use the FCP7 XML export, which has links.

## Give the file to the person

Premiere imports the file with File > Import. It makes a new sequence, and does not change the sequence that the person exported. Tell the person:

1. The path of the file that the command wrote.
2. What changed, and each warning or path with no new value.
3. That the effects in the list above do not come back. They must do those again in Premiere.

## Tests

```
cd <skill> && python3 -m unittest discover -s tests
```

`tests/sequence.xml` and `tests/sequence.otio` are one sequence of 24 fps: three shots on V1 with linked audio on A1, a music bed on A2, two sequence markers and a clip marker. The XML has the structure of an export from Premiere Pro.
