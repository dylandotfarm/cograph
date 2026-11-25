#!/usr/bin/env python3
"""List the clips and the sequences of an Avid bin (.avb). This script never writes a bin.

Usage:
  avb_bin.py list Rushes.avb                     list the master clips and the sequences
  avb_bin.py list Rushes.avb --all               also list the source mobs and the subclips
  avb_bin.py sequence Cuts.avb "Cut 1"           list the clips and the markers of one sequence

Safety:
  - The script refuses a bin when a lock file (.lck) is in the folder of the bin,
    or in a parent folder up to the folder of the project (the folder with the .avp file).
    Media Composer makes such a lock file when a person opens the bin in a shared project.
  - The script copies the bin to a temporary folder and reads the copy. It does not open the original.
  - --force reads the bin when a lock is present. Use it only when the person says that
    Media Composer is closed.
"""
import argparse
import glob
import json
import os
import shutil
import sys
import tempfile

import avb

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import timecode  # noqa: E402

KIND_LABEL = {"picture": "V", "sound": "A"}
MAX_PARENTS = 8


class LockedBin(Exception):
    """The bin is possibly open in Media Composer."""


def _project_folders(bin_path):
    """Return the folders from the bin folder up to the project folder (with the .avp file).

    When no parent folder has a .avp file, return only the bin folder.
    """
    folder = os.path.dirname(os.path.abspath(bin_path))
    folders = [folder]
    for _ in range(MAX_PARENTS):
        if glob.glob(os.path.join(glob.escape(folder), "*.avp")):
            return folders
        parent = os.path.dirname(folder)
        if parent == folder:
            break
        folder = parent
        folders.append(folder)
    return folders[:1]


def find_locks(bin_path):
    """Return the lock files that tell that the bin or its project is possibly open."""
    locks = []
    for folder in _project_folders(bin_path):
        locks += sorted(glob.glob(os.path.join(glob.escape(folder), "*.lck")))
    return locks


def read_copy(bin_path, reader, force=False):
    """Copy the bin to a temporary folder, and call reader(avb_file) on the copy."""
    if not bin_path.lower().endswith(".avb"):
        raise ValueError(f"not an Avid bin (.avb): {bin_path}")
    locks = find_locks(bin_path)
    if locks and not force:
        raise LockedBin("the bin or its project is possibly open in Media Composer. "
                        "Ask the person to close it. Lock files: " + ", ".join(locks))
    with tempfile.TemporaryDirectory(prefix="avb-") as tmp:
        copy = os.path.join(tmp, os.path.basename(bin_path))
        shutil.copyfile(bin_path, copy)
        with avb.open(copy) as f:
            return reader(f)


def _start_tc(mob):
    """Return (start frame, fps) of the first Timecode track of a mob, or None."""
    for track in mob.tracks:
        comp = track.component
        if isinstance(comp, avb.components.Timecode):
            return comp.start, comp.fps
    return None


def _track_names(mob):
    names = []
    for track in mob.tracks:
        label = KIND_LABEL.get(track.component.media_kind)
        if label:
            names.append(f"{label}{track.index}")
    return names


def describe_mob(mob):
    """Return the JSON of one mob of a bin."""
    out = {"name": mob.name, "type": mob.mob_type, "usage": mob.usage, "mob_id": str(mob.mob_id),
           "edit_rate": float(mob.edit_rate), "length": mob.length, "tracks": _track_names(mob)}
    tc = _start_tc(mob)
    if tc:
        out["start_tc"] = timecode.to_tc(tc[0], tc[1])
    return out


def list_bin(f, everything=False):
    """Return the name of the bin and the JSON of its mobs."""
    items = []
    for mob in f.content.mobs:
        if not everything and not (mob.mob_type == "MasterMob" or
                                   (mob.mob_type == "CompositionMob" and mob.usage_code == 0)):
            continue
        items.append(describe_mob(mob))
    return {"bin": f.content.view_setting.name, "items": items}


def _markers(comp):
    attrs = comp.attributes if "attributes" in comp.property_data else None
    return list((attrs or {}).get("_TMP_CRM", []))


def _marker_json(marker, frame, fps, track):
    attrs = marker.attributes or {}
    return {"record_tc": timecode.to_tc(frame, fps), "track": track,
            "user": attrs.get("_ATN_CRM_USER", ""), "color": attrs.get("_ATN_CRM_COLOR", "").lower(),
            "comment": attrs.get("_ATN_CRM_COM", "")}


def describe_track(f, track, start, fps):
    """Return the clips and the markers of one track of a sequence."""
    label = f"{KIND_LABEL[track.component.media_kind]}{track.index}"
    comps = track.component
    comps = list(comps.components) if isinstance(comps, avb.components.Sequence) else [comps]
    clips, markers, pos = [], [], start
    for c in comps:
        if isinstance(c, avb.trackgroups.TransitionEffect):
            pos -= c.length
        markers += [_marker_json(m, pos + m.comp_offset, fps, label) for m in _markers(c)]
        if isinstance(c, avb.components.SourceClip) and c.length:
            source = f.content.find_by_mob_id(c.mob_id)
            clips.append({"record_tc": timecode.to_tc(pos, fps), "duration": c.length,
                          "clip_name": source.name if source is not None else None,
                          "source_offset": c.start_time})
        elif not isinstance(c, (avb.components.Filler, avb.trackgroups.TransitionEffect)) and c.length:
            clips.append({"record_tc": timecode.to_tc(pos, fps), "duration": c.length,
                          "kind": type(c).__name__})
        if not isinstance(c, avb.trackgroups.TransitionEffect):
            pos += c.length
    return {"track": label, "clips": clips}, markers


def describe_sequence(f, name):
    """Return the tracks, the clips and the markers of the sequence with this name."""
    for mob in f.content.toplevel():
        if mob.name != name:
            continue
        tc = _start_tc(mob)
        start, fps = tc if tc else (0, timecode.tc_base(round(float(mob.edit_rate))))
        out = describe_mob(mob)
        out["track_list"], out["markers"] = [], []
        for track in mob.tracks:
            if track.component.media_kind in KIND_LABEL:
                info, markers = describe_track(f, track, start, fps)
                out["track_list"].append(info)
                out["markers"] += markers
        return out
    raise LookupError(f"the bin has no sequence named {name!r}")


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    ls = sub.add_parser("list", help="list the master clips and the sequences of a bin")
    ls.add_argument("bin")
    ls.add_argument("--all", action="store_true", help="also list source mobs and subclips")
    ls.add_argument("--force", action="store_true", help="read the bin when a lock file is present")
    sq = sub.add_parser("sequence", help="list the clips and the markers of one sequence")
    sq.add_argument("bin")
    sq.add_argument("name")
    sq.add_argument("--force", action="store_true", help="read the bin when a lock file is present")
    args = p.parse_args(argv)

    if args.cmd == "list":
        reader = lambda f: list_bin(f, args.all)  # noqa: E731
    else:
        reader = lambda f: describe_sequence(f, args.name)  # noqa: E731
    try:
        result = read_copy(args.bin, reader, args.force)
    except (LockedBin, LookupError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    json.dump(result, sys.stdout, indent=2)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
