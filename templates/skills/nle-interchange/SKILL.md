---
name: nle-interchange
description: Export cograph work for other tools — Lottie for a shot, OpenTimelineIO (OTIO) or an EDL for a sequence or the edit. Use when a person asks for a file to open in an editor, a web player or After Effects.
---

# Exports

```
cograph export lottie shot:<id>         exports/<id>.lottie.json  (web and app players; bodymovin)
cograph export otio sequence:<id>       exports/<id>.otio         (OpenTimelineIO: Resolve, and FCPXML or AAF through the OTIO adapters)
cograph export otio edit
cograph export edl sequence:<id>        exports/<id>.edl          (CMX 3600, for an editor that reads only EDL)
```

- The command prints a warning for each part that has no form in the target format (for example particles in Lottie, or a dip to colour in an EDL). Tell the person about each warning.
- An OTIO or EDL file points to one media file for each shot (`renders/<shot>.mp4`). Tell the person to download the approved render of each shot from the client and put it there.
- Commit an export only when the person asks for it in the repository.

# A file from an editor

These exports turn cograph work into a new file. To read or change a file that comes from an editor, use a skill of the library. Run `cograph skills read <name>`:

- `premiere-interchange`: an FCP7 XML or an OTIO that a person exported from Premiere Pro.
- `avid-interchange`: an AAF, ALE or EDL from Avid Media Composer, or an AVB bin.
- `fcpxml`: FCPXML for Final Cut Pro.
