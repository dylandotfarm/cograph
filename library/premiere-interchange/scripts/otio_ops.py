"""Read and change the OpenTimelineIO (OTIO) files that Premiere Pro 26.0 and later imports and exports.

The operations are the same as in fcp7.py. All times are frames at the rate of
the timeline. OTIO has no links between clips, so an operation on a video clip
also changes each clip of another track with the same name and the same start.
"""
import copy
import re
from pathlib import Path

import opentimelineio as otio

from fcp7 import Error, index_folders, new_path, path_to_url, url_to_path

SUFFIX = ".otio"


def load(path):
    t = otio.adapters.read_from_file(str(path))
    if not isinstance(t, otio.schema.Timeline):
        raise Error(f"{path} holds a {type(t).__name__}, not a timeline")
    return t


def save(timeline, path):
    otio.adapters.write_to_file(timeline, str(path))


def frame_rate(timeline):
    for clip in timeline.find_clips():
        if clip.source_range is not None:
            return clip.source_range.duration.rate
    if timeline.global_start_time is not None:
        return timeline.global_start_time.rate
    return 24.0


def rt(frame, rate):
    return otio.opentime.RationalTime(frame, rate)


def frames(t, rate):
    return round(t.rescaled_to(rate).value)


def tracks(timeline):
    """Each track of the timeline as (label, track): V1, V2, ..., A1, A2, ..."""
    out = []
    for kind, letter in ((otio.schema.TrackKind.Video, "V"), (otio.schema.TrackKind.Audio, "A")):
        for i, t in enumerate([t for t in timeline.tracks if t.kind == kind], 1):
            out.append((f"{letter}{i}", t))
    return out


def track(timeline, label):
    for lab, t in tracks(timeline):
        if lab == label.upper():
            return t
    raise Error(f"the timeline has no track {label}")


def clips(t):
    return [c for c in t if isinstance(c, otio.schema.Clip)]


def check_no_transitions(t, label):
    if any(isinstance(c, otio.schema.Transition) for c in t):
        raise Error(f"track {label} has a transition. This script does not move clips across a transition: remove the transitions in Premiere, export again, and add them after")


def find_clip(timeline, selector):
    """The clip that `selector` names: a clip name, or TRACK:N (for example V1:2)."""
    if re.fullmatch(r"[VAva]\d+:\d+", selector):
        label, n = selector.split(":")
        items = clips(track(timeline, label))
        if not 1 <= int(n) <= len(items):
            raise Error(f"track {label} has {len(items)} clips, so there is no clip {n}")
        return items[int(n) - 1]
    hits = [c for lab, t in tracks(timeline) if lab.startswith("V") for c in clips(t) if c.name == selector]
    hits = hits or [c for c in timeline.find_clips() if c.name == selector]
    if not hits:
        raise Error(f"no clip has the name {selector!r}")
    if len(hits) > 1:
        raise Error(f"{len(hits)} clips have the name {selector!r}. Name one as TRACK:N")
    return hits[0]


def start_of(clip):
    return clip.range_in_parent().start_time


def partners(timeline, clip):
    """The clips of other tracks with the same name and the same start: the linked audio of a video clip."""
    at = start_of(clip)
    return [c for _, t in tracks(timeline) if t is not clip.parent() for c in clips(t) if c.name == clip.name and start_of(c) == at]


def references(clip):
    if hasattr(clip, "media_references"):
        return list(clip.media_references().values())
    return [clip.media_reference]


def clip_speed(clip):
    for e in clip.effects:
        if isinstance(e, otio.schema.LinearTimeWarp):
            return e.time_scalar * 100
    return 100.0


def info(timeline, seq_name=None):
    rate = frame_rate(timeline)
    out = []
    for label, t in tracks(timeline):
        for c in clips(t):
            r, src = c.range_in_parent(), c.source_range or c.available_range()
            url = next((m.target_url for m in references(c) if isinstance(m, otio.schema.ExternalReference)), None)
            url = url_to_path(url) if url and url.startswith("file:") else url
            out.append({"name": c.name, "track": label, "start": frames(r.start_time, rate), "end": frames(r.end_time_exclusive(), rate),
                        "in": frames(src.start_time, rate), "out": frames(src.end_time_exclusive(), rate), "path": url, "speed": clip_speed(c)})
    duration = frames(timeline.duration(), rate)
    return [{"name": timeline.name, "rate": rate, "duration": duration, "tracks": [lab for lab, _ in tracks(timeline)], "clips": out, "markers": markers(timeline)}]


def marker_info(m, on, rate):
    return {"on": on, "frame": frames(m.marked_range.start_time, rate), "duration": frames(m.marked_range.duration, rate),
            "name": m.name, "comment": m.comment if hasattr(m, "comment") else m.metadata.get("comment", "")}


def markers(timeline, seq_name=None):
    """The markers of the timeline (in timeline frames) and of each clip (in source frames of the clip)."""
    rate = frame_rate(timeline)
    out = [marker_info(m, "sequence", rate) for m in timeline.tracks.markers]
    for c in timeline.find_clips():
        out.extend(marker_info(m, c.name, rate) for m in c.markers)
    return out


def add_marker(timeline, frame, name, comment="", seq_name=None):
    rate = frame_rate(timeline)
    m = otio.schema.Marker(name=name, marked_range=otio.opentime.TimeRange(rt(frame, rate), rt(0, rate)))
    if hasattr(m, "comment"):
        m.comment = comment
    else:
        m.metadata["comment"] = comment
    timeline.tracks.markers.append(m)


def reorder(timeline, track_label, order, seq_name=None):
    """Put the clips of one track in a new order, with no gaps after the first clip. Its partner clips on other tracks move with them."""
    t = track(timeline, track_label)
    check_no_transitions(t, track_label)
    items = clips(t)
    picked = [find_clip(timeline, s) for s in order]
    if sorted(id(c) for c in picked) != sorted(id(c) for c in items):
        raise Error(f"name each clip of {track_label} one time, in the new order. The clips are: " + ", ".join(c.name for c in items))
    others = {}
    for c in items:
        for p in partners(timeline, c):
            others.setdefault(id(p.parent()), (p.parent(), {}))[1][id(c)] = p
    labels = {id(tr): lab for lab, tr in tracks(timeline)}
    for other, by_clip in others.values():
        label = labels[id(other)]
        check_no_transitions(other, label)
        if not len(by_clip) == len(items) == len(clips(other)):
            raise Error(f"track {label} has clips that are not partners of the clips of {track_label}, or {track_label} has a clip with no partner on {label}. "
                        f"The clips of {label} would not move, and the audio would go out of sync. Use the FCP7 XML export, which has links, or make the two tracks match in Premiere")
    restack(t, picked)
    for other, by_clip in others.values():
        restack(other, [by_clip[id(c)] for c in picked])


def restack(t, order):
    """Put `order` in the track after its first gap, and keep no other item."""
    lead = t[0] if len(t) and isinstance(t[0], otio.schema.Gap) else None
    for item in list(t):
        t.remove(item)
    if lead is not None:
        t.append(lead)
    for c in order:
        t.append(c)


def conform(timeline, maps=(), search=()):
    """Point each media file to a new path: replace a prefix of the path, or find the file by its name in a folder."""
    found = index_folders(search)
    changes = []
    for c in timeline.find_clips():
        for ref in references(c):
            if not isinstance(ref, otio.schema.ExternalReference) or not ref.target_url:
                continue
            old = url_to_path(ref.target_url) if ref.target_url.startswith("file:") else ref.target_url
            new = new_path(old, maps, found)
            if new is not None and new != old:
                ref.target_url = path_to_url(new) if ref.target_url.startswith("file:") else new
            changes.append({"file": c.name, "old": old, "new": new})
    return changes


def retime(clip, percent, rate):
    """Change the speed of one clip. The source range keeps its start, and its duration becomes the length on the track."""
    s0, s1 = clip_speed(clip) / 100, percent / 100
    src = clip.source_range or clip.available_range()
    new_len = max(1, round(frames(src.duration, rate) * s0 / s1))
    clip.source_range = otio.opentime.TimeRange(src.start_time, rt(new_len, rate))
    for e in [e for e in clip.effects if isinstance(e, otio.schema.LinearTimeWarp)]:
        clip.effects.remove(e)
    if percent != 100:
        clip.effects.append(otio.schema.LinearTimeWarp(name="Time Remap", time_scalar=s1))


def speed(timeline, selector, percent, seq_name=None):
    """Set the speed of a clip and its partner clips in percent (50 is half speed). The later clips of a track move."""
    if percent <= 0:
        raise Error("the speed must be more than 0 percent. This script does not reverse a clip")
    clip = find_clip(timeline, selector)
    rate = frame_rate(timeline)
    group = [clip] + partners(timeline, clip)
    labels = {id(tr): lab for lab, tr in tracks(timeline)}
    for c in group:
        check_no_transitions(c.parent(), labels.get(id(c.parent()), c.parent().name))
    for c in group:
        retime(c, percent, rate)


def split(timeline, cut_frames, seq_name=None):
    """Cut the timeline at each frame of `cut_frames`. Give one new timeline for each part."""
    rate = frame_rate(timeline)
    total = frames(timeline.duration(), rate)
    cuts = sorted(set(f for f in cut_frames if 0 < f < total))
    if not cuts:
        raise Error(f"give at least one frame between 1 and {total - 1} to cut at")
    for label, t in tracks(timeline):
        check_no_transitions(t, label)
    bounds = [0] + cuts + [total]
    parts = []
    for i in range(len(bounds) - 1):
        a, b = bounds[i], bounds[i + 1]
        part = otio.algorithms.timeline_trimmed_to_range(timeline, otio.opentime.TimeRange(rt(a, rate), rt(b - a, rate)))
        part.name = f"{timeline.name} part {i + 1}"
        part.tracks.markers.clear()
        for m in timeline.tracks.markers:
            at = frames(m.marked_range.start_time, rate)
            if a <= at < b:
                m2 = copy.deepcopy(m)
                m2.marked_range = otio.opentime.TimeRange(rt(at - a, rate), m.marked_range.duration)
                part.tracks.markers.append(m2)
        parts.append(part)
    return parts


def convert(src, dst):
    """Write the timeline of `src` to `dst` in the format of its extension: .otio or .xml (FCP7, with otio-fcp-adapter)."""
    for p in (src, dst):
        if not str(p).lower().endswith((".otio", ".xml")):
            raise Error(f"{p}: convert takes a .xml (FCP7 XML) or a .otio file")
    if Path(src).resolve() == Path(dst).resolve():
        raise Error("write to a new file: the output must not be the input file")
    try:
        _convert(src, dst)
    except otio.exceptions.OTIOError as e:
        raise Error(f"OTIO cannot convert {src}: {e}") from e


def _convert(src, dst):
    t = otio.adapters.read_from_file(str(src), adapter_name="fcp_xml" if str(src).endswith(".xml") else None)
    otio.adapters.write_to_file(t, str(dst), adapter_name="fcp_xml" if str(dst).endswith(".xml") else None)
