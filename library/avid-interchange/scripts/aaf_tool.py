#!/usr/bin/env python3
"""Read an AAF composition, and write a simple AAF sequence for Media Composer.

Usage:
  aaf_tool.py read  cut.aaf               print each sequence as JSON: tracks, clips, markers
  aaf_tool.py write seq.json -o seq.aaf   write a sequence of one video track from JSON

The JSON of "write" has the form:
  {"name": "Cut 1", "rate": "25", "start": "01:00:00:00",
   "clips": [{"name": "A001C003", "tape": "A001", "source_in": "01:00:01:00",
              "duration": 50, "path": "file:///Volumes/media/A001C003.mov"}],
   "markers": [{"frame": 10, "comment": "fix the sky", "user": "cograph", "color": "red"}]}
Each clip can give "source_out" in place of "duration", and "gap" (frames of filler before it).
The file links to no media. Media Composer shows each clip offline until you relink it.
"""
import argparse
import json
import os
import sys

import aaf2
from aaf2 import components, mobs, mobslots

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import timecode  # noqa: E402

COLORS = {
    "red": (65535, 0, 0), "green": (0, 65535, 0), "blue": (0, 0, 65535),
    "cyan": (0, 65535, 65535), "magenta": (65535, 0, 65535), "yellow": (65535, 65535, 0),
    "black": (0, 0, 0), "white": (65535, 65535, 65535),
}
MAX_CHAIN = 16


# ---- read ----

def _prop(obj, name, default=None):
    try:
        if name in obj:
            return obj[name].value
    except (KeyError, AttributeError):
        pass
    return default


def _timecode_of(mob):
    """Return the first Timecode segment of a mob, or None."""
    for slot in mob.slots:
        seg = slot.segment
        if isinstance(seg, components.Timecode):
            return seg
        if isinstance(seg, components.Sequence):
            for c in seg.components:
                if isinstance(c, components.Timecode):
                    return c
    return None


def resolve_source(clip):
    """Follow a SourceClip down to the last source mob.

    Return {"clip_name", "tape", "source_frame", "source_tc"}. The source frame
    counts from the start of the timecode of the last mob that has one.
    """
    mob, slot, offset = clip.mob, clip.slot, clip.start
    out = {"clip_name": mob.name if mob is not None else None, "tape": None,
           "source_frame": None, "source_tc": None}
    tc_mob = None
    for _ in range(MAX_CHAIN):
        if mob is None or slot is None:
            break
        if _timecode_of(mob) is not None:
            tc_mob = (mob, offset)
        if isinstance(mob, mobs.SourceMob):
            out["tape"] = mob.name
        seg = slot.segment
        if isinstance(seg, components.Sequence) and len(seg.components):
            index = seg.index_at_time(offset)
            position = next(p for i, p, _c in seg.positions() if i == index)
            seg, offset = seg.components[index], offset - position
        if not isinstance(seg, components.SourceClip) or seg.mob is None:
            break
        mob, slot, offset = seg.mob, seg.slot, seg.start + offset
    if tc_mob is not None:
        tc = _timecode_of(tc_mob[0])
        frame = tc.start + tc_mob[1]
        out["source_frame"] = frame
        out["source_tc"] = timecode.to_tc(frame, tc.fps, bool(tc.drop))
    return out


def _item(comp, record, fps, drop):
    """Return the JSON of one component of a track at a record frame."""
    item = {"record_frame": record, "record_tc": timecode.to_tc(record, fps, drop),
            "duration": comp.length}
    effect = None
    if isinstance(comp, components.OperationGroup):
        effect = comp.operation.name if comp.operation is not None else "effect"
        inputs = list(comp.segments)
        comp = inputs[0] if inputs else comp
    if isinstance(comp, components.SourceClip) and comp.mob is not None:
        item["kind"] = "clip"
        item.update(resolve_source(comp))
    elif isinstance(comp, components.Filler) or isinstance(comp, components.SourceClip):
        item["kind"] = "filler"
    elif isinstance(comp, components.Transition):
        item["kind"] = "transition"
    else:
        item["kind"] = type(comp).__name__
    if effect:
        item["effect"] = effect
    return item


def read_track(slot, start, fps, drop):
    """Return the JSON of one timeline slot (a video or audio track)."""
    seg = slot.segment
    comps = list(seg.components) if isinstance(seg, components.Sequence) else [seg]
    items, pos = [], start
    for comp in comps:
        if isinstance(comp, components.Transition):
            pos -= comp.length
            items.append(_item(comp, pos, fps, drop))
            continue
        items.append(_item(comp, pos, fps, drop))
        pos += comp.length
    kind = slot.media_kind
    number = _prop(slot, "PhysicalTrackNumber", slot.slot_id)
    label = {"Picture": "V", "Sound": "A"}.get(kind, kind)
    return {"track": f"{label}{number}", "slot_id": slot.slot_id, "edit_rate": str(slot.edit_rate),
            "items": [i for i in items if i["kind"] != "filler"]}


def _color_name(rgb):
    if not rgb:
        return None
    r, g, b = (rgb.get(k, 0) for k in ("red", "green", "blue"))
    return min(COLORS, key=lambda n: sum((x - y) ** 2 for x, y in zip(COLORS[n], (r, g, b))))


def read_markers(slot, start, fps, drop):
    """Return the markers of an event slot."""
    seg = slot.segment
    events = list(seg.components) if isinstance(seg, components.Sequence) else [seg]
    out = []
    for ev in events:
        if not isinstance(ev, components.CommentMarker):
            continue
        frame = _prop(ev, "Position", 0)
        out.append({"frame": frame, "record_tc": timecode.to_tc(start + frame, fps, drop),
                    "comment": _prop(ev, "Comment", ""), "user": _prop(ev, "CommentMarkerUser"),
                    "color": _color_name(_prop(ev, "CommentMarkerColor")),
                    "track": _prop(slot, "PhysicalTrackNumber")})
    return out


def read_composition(mob):
    """Return the JSON of one composition mob (a sequence)."""
    tc = _timecode_of(mob)
    first = next((s for s in mob.slots if isinstance(s, mobslots.TimelineMobSlot)), None)
    rate = first.edit_rate if first is not None else 25
    fps = tc.fps if tc is not None else timecode.tc_base(rate)
    drop = bool(tc.drop) if tc is not None else False
    start = tc.start if tc is not None else 0
    out = {"name": mob.name, "mob_id": str(mob.mob_id), "edit_rate": str(rate), "timecode_fps": fps,
           "drop": drop, "start_tc": timecode.to_tc(start, fps, drop), "tracks": [], "markers": []}
    for slot in mob.slots:
        if isinstance(slot, mobslots.EventMobSlot):
            out["markers"] += read_markers(slot, start, fps, drop)
        elif isinstance(slot, mobslots.TimelineMobSlot) and slot.media_kind in ("Picture", "Sound"):
            out["tracks"].append(read_track(slot, start, fps, drop))
    return out


def read_aaf(path):
    """Return a list with the JSON of each top-level sequence of an AAF file."""
    with aaf2.open(path, "r") as f:
        comps = list(f.content.toplevel()) or list(f.content.compositionmobs())
        return [read_composition(m) for m in comps]


# ---- write ----

def _tape_mob(f, name, rate, fps, drop, tapes):
    if name not in tapes:
        tape = f.create.SourceMob()
        tape.create_tape_slots(name, rate, fps, drop, media_kind="picture")
        f.content.mobs.append(tape)
        tapes[name] = tape
    return tapes[name]


def picture_descriptor(f, rate, length, path=None):
    """Return a CDCI descriptor for HD video. The path becomes a network locator (a URL)."""
    desc = f.create.CDCIDescriptor()
    if path:
        loc = f.create.NetworkLocator()
        loc["URLString"].value = path
        desc["Locator"].append(loc)
    for key, value in (("ComponentWidth", 8), ("HorizontalSubsampling", 2),
                       ("ImageAspectRatio", "16/9"), ("StoredWidth", 1920), ("StoredHeight", 1080),
                       ("FrameLayout", "FullFrame"), ("VideoLineMap", [42, 0]),
                       ("SampleRate", rate), ("Length", length)):
        desc[key].value = value
    return desc


def _master_mob(f, clip, rate, fps, drop, tapes):
    """Make the tape mob, the file mob and the master mob of one clip."""
    tape = _tape_mob(f, clip.get("tape") or clip["name"], rate, fps, drop, tapes)
    s_in = timecode.to_frames(clip["source_in"], fps, drop)
    if "source_out" in clip:
        length = timecode.to_frames(clip["source_out"], fps, drop) - s_in
    else:
        length = int(clip["duration"])
    if length <= 0:
        raise ValueError(f"clip {clip['name']!r}: the duration is not more than zero")

    file_mob = f.create.SourceMob()
    file_mob.descriptor = picture_descriptor(f, rate, length, clip.get("path"))
    file_slot = file_mob.create_picture_slot(rate)
    file_slot.segment.components.append(tape.create_source_clip(slot_id=1, start=s_in, length=length))
    f.content.mobs.append(file_mob)

    master = f.create.MasterMob()
    master.name = clip["name"]
    slot = master.create_picture_slot(rate)
    slot.segment.components.append(file_mob.create_source_clip(slot_id=1))
    f.content.mobs.append(master)
    return master, length


def _add_markers(f, comp, markers, track_number):
    ems = f.create.EventMobSlot()
    ems["EditRate"].value = comp.slot_at(1).edit_rate
    ems["SlotID"].value = 1000
    ems["PhysicalTrackNumber"].value = track_number
    seq = f.create.Sequence("DescriptiveMetadata")
    for mk in markers:
        marker = f.create.DescriptiveMarker()
        marker["DescribedSlots"].value = {1}
        marker["Position"].value = int(mk["frame"])
        marker["Comment"].value = str(mk.get("comment", ""))
        marker["CommentMarkerUser"].value = str(mk.get("user", "cograph"))
        r, g, b = COLORS.get(str(mk.get("color", "red")).lower(), COLORS["red"])
        marker["CommentMarkerColor"].value = {"red": r, "green": g, "blue": b}
        seq.components.append(marker)
    ems.segment = seq
    comp.slots.append(ems)


def write_aaf(spec, path):
    """Write a sequence with one video track (V1) and a timecode track to an AAF file."""
    rate = str(timecode.parse_rate(spec.get("rate", 25)))
    fps = timecode.tc_base(rate)
    drop = bool(spec.get("drop", False))
    start = timecode.to_frames(spec.get("start", "01:00:00:00"), fps, drop)
    with aaf2.open(path, "w") as f:
        comp = f.create.CompositionMob()
        comp.name = spec.get("name", "Sequence")
        comp.usage = "Usage_TopLevel"
        f.content.mobs.append(comp)
        video = comp.create_timeline_slot(rate)
        video["PhysicalTrackNumber"].value = 1
        video.segment = f.create.Sequence(media_kind="picture")
        tapes, total = {}, 0
        for clip in spec.get("clips", []):
            gap = int(clip.get("gap", 0))
            if gap > 0:
                video.segment.components.append(f.create.Filler("picture", gap))
            master, length = _master_mob(f, clip, rate, fps, drop, tapes)
            video.segment.components.append(master.create_source_clip(slot_id=1, length=length))
            total += gap + length
        tc_slot = comp.create_timeline_slot(rate)
        tc_slot.segment = f.create.Timecode(fps, drop=drop, length=max(total, 1))
        tc_slot.segment.start = start
        tc_slot["PhysicalTrackNumber"].value = 1
        if spec.get("markers"):
            _add_markers(f, comp, spec["markers"], 1)
    return path


def load_json(path):
    """Return the JSON of a file, or of stdin when the path is "-"."""
    if path == "-":
        return json.load(sys.stdin)
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("read", help="print the sequences of an AAF file as JSON")
    r.add_argument("aaf")
    w = sub.add_parser("write", help="write an AAF sequence from JSON")
    w.add_argument("json", help="the JSON file, or - for stdin")
    w.add_argument("-o", "--output", required=True)
    w.add_argument("--force", action="store_true", help="replace the output file when it exists")
    args = p.parse_args(argv)

    if args.cmd == "read":
        json.dump(read_aaf(args.aaf), sys.stdout, indent=2)
        print()
        return 0
    spec = load_json(args.json)
    if os.path.exists(args.output) and not args.force:
        print(f"error: {args.output} exists. Use --force to replace it.", file=sys.stderr)
        return 1
    print(write_aaf(spec, args.output))
    return 0


if __name__ == "__main__":
    sys.exit(main())
