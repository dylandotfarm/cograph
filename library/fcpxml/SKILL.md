---
name: fcpxml
description: Write FCPXML 1.15 for Final Cut Pro from a JSON edit (clips, gaps, titles, markers, chapter markers), read the clips and markers of an FCPXML 1.9–1.15 file or .fcpxmld bundle as JSON, and check the structure and the frame boundaries. Use when a person asks for a file to import in Final Cut Pro, or gives an FCPXML export from Final Cut Pro.
---

# FCPXML for Final Cut Pro

The scripts use only the Python standard library (`xml.etree`). Do not use the OpenTimelineIO (OTIO) FCPXML adapter: it is old and writes an old version. Run the scripts from `scripts/`.

```
python3 write_fcpxml.py edit.json out.fcpxml       write FCPXML 1.15 (out.fcpxmld writes a bundle)
python3 write_fcpxml.py edit.json out.fcpxml --version 1.11
python3 read_fcpxml.py in.fcpxml                   print the projects, items and markers as JSON
python3 read_fcpxml.py in.fcpxmld --markers        print only the markers
python3 check_fcpxml.py in.fcpxml --version 1.15   check the structure; exit status 1 on an error
```

For a NEW export of cograph work, use `cograph export otio` or `cograph export edl` (the `nle-interchange` skill). Use this skill when the person needs FCPXML itself, or gives a file from Final Cut Pro.

Premiere Pro does not import FCPXML. For Premiere, use the `premiere-interchange` skill (FCP7 XML and OTIO).

## The edit description

```json
{
  "name": "Promo v3", "event": "Spring campaign",
  "fps": 29.97, "width": 1920, "height": 1080,
  "tc_start": "01:00:00:00", "drop_frame": false,
  "clips": [
    {"title": "Spring 2026", "duration": 60},
    {"media": "/Volumes/Media/A001.mov", "media_tc": "14:03:20:00", "in": "14:03:22:10", "out": "14:03:26:00",
     "markers": [{"at": 15, "name": "Logo reveal", "note": "hold one beat"}]},
    {"gap": 15},
    {"media": "/Volumes/Media/B002.mov", "in": 48, "out": 168, "name": "Wide"}
  ],
  "markers": [{"at": 0, "name": "Intro", "kind": "chapter"}]
}
```

- `fps`: the rate of the sequence. 23.976, 29.97 and 59.94 become the exact NTSC fractions (24000/1001 and so on).
- `media`: the absolute path of the file on the Mac that runs Final Cut Pro, not a path on this server.
- `in` and `out`: an integer counts frames from the first frame of the media. A timecode string is the source timecode. `out` is the first frame after the clip.
- `media_tc`: the timecode of the first frame of the media. Give it when the camera timecode does not start at 0.
- `fps` on a clip must be the same as the sequence rate. The script stops when it is different. Conform the media first.
- `markers` on an item: `at` counts frames from the start of the item. `markers` at the top: `at` counts frames from the start of the sequence. The script puts each one on the item at that time.
- `kind`: `marker`, `todo`, `done` (a to-do marker that is complete) or `chapter`.
- `drop_frame`: writes `tcFormat="DF"`. Only 29.97 and 59.94 can use it. A drop-frame timecode has `;` before the frames. Drop-frame skips the frame labels `;00` and `;01` at the start of each minute, except each tenth minute. The script refuses a timecode with a skipped label, such as `00:01:00;00`.
- `tc_start`: the timecode of the first frame of the sequence. The default is 0.

The output: `resources` (one `format`, one `asset` with a `media-rep` for each media file, and a Basic Title `effect`), then `library` > `event` > `project` > `sequence` > `spine`. The spine holds `asset-clip`, `gap` and `title` elements, one after the other.

## Rational time

- Each time is a number of seconds with the suffix `s`: `"0s"`, `"3600s"`, `"1001/30000s"`.
- `frameDuration` on the `format` is the length of one frame: `1001/30000s` at 29.97, `1001/24000s` at 23.976, `100/2500s` at 25.
- Each `offset`, `start` and `duration` must be a whole number of frames. A time that is not on a frame boundary makes Final Cut Pro refuse the import, or move the edit. Example: `3600s` is not on a frame boundary at 29.97 fps.
- `offset` is the position in the parent. In the primary spine, the offsets start at the `tcStart` of the sequence, not at 0.
- `start` is the first frame in the source. For an `asset-clip`, the asset timeline starts at the `start` of the asset (the source timecode).
- A marker `start` is in the time of the clip that holds it, not in the sequence time. `read_fcpxml.py` gives both.
- The script calculates in frames with `fractions.Fraction`. Do not calculate the times with floats.

## What the files can hold

- The writer makes one primary storyline of clips, gaps and titles, with markers. It does not write connected clips, transitions, effects, speed changes, audio roles or keywords.
- The reader reads primary items, connected items (with their `lane`), secondary storylines, transitions, `clip` elements, titles and markers. Its JSON holds the names, the media paths, the source ranges and the sequence times. `source_in_frames` and `source_out_frames` count frames at the rate of the asset of the clip. In a mixed-rate project, this rate can be different from the `fps` of the sequence. It does not hold effects, transforms, audio levels, roles, keywords or ratings.
- A round trip (read, then write from the JSON) loses each part that the JSON does not hold. To keep them, change the FCPXML with `xml.etree` and keep the other elements. Then run `check_fcpxml.py`.
- The asset `duration` is the last frame that a clip uses. Final Cut Pro reads the real length when it links the media.

## Checks

The FCPXML DTD is inside the Final Cut Pro app, so it is not on the server. `check_fcpxml.py` (and `write_fcpxml.py` before it writes) checks:

- the `version` is 1.9 to 1.15, and the resource ids are unique and each `ref` has a resource,
- each asset has a `media-rep`,
- the primary spine has no hole and no overlap, and its length is the sequence `duration`,
- each time is on a frame boundary, and each marker is inside its item,
- the child elements of an item are in the DTD order (for example, markers after connected items).

On a Mac with Final Cut Pro, also check against the DTD. Find the DTD with `find "/Applications/Final Cut Pro.app" -name 'FCPXMLv1_*.dtd'`, then run `xmllint --noout --dtdvalid <dtd> out.fcpxml`.

## Safety

- Do not write over the file that a person gave you. Write a new file with a new name.
- Final Cut Pro refuses an FCPXML version that is newer than the app. If the import fails with a version error, write the file again with a lower `--version`.
- An import makes a new event or project. It does not change the projects that are in the library.
- Tell the person to keep the media at the paths in the file. If a path is different on their Mac, Final Cut Pro shows the clip as missing, and the person must relink it.
