"""Read the projects, clips and markers of an FCPXML document (versions 1.9 to 1.15).

The reader accepts a .fcpxml file, an .fcpxmld bundle (it reads Info.fcpxml in the bundle),
or a document text. It uses only xml.etree from the Python standard library.
"""

import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path
from urllib.parse import unquote, urlparse

from fcpxml_time import frames_to_timecode, parse_time, resource_rate, to_frames

STORY_TAGS = {"asset-clip", "clip", "gap", "title", "transition", "ref-clip", "sync-clip",
              "mc-clip", "audition", "video", "audio", "caption"}
MARKER_TAGS = {"marker", "chapter-marker"}
# The items whose start is in the timeline of their asset, at the rate of that asset.
LOCAL_RATE_TAGS = {"asset-clip", "clip", "video", "audio"}


def load(path: str | Path) -> ET.Element:
    """Parse an .fcpxml file or an .fcpxmld bundle, and return the fcpxml element."""
    source = Path(path)
    if source.is_dir():
        source = source / "Info.fcpxml"
        if not source.is_file():
            raise ValueError(f"the bundle {path} has no Info.fcpxml")
    root = ET.parse(source).getroot()
    if root.tag != "fcpxml":
        raise ValueError(f"{path} is not an FCPXML document; the root element is <{root.tag}>")
    return root


def media_path(src: str | None) -> str | None:
    """Return the local path of a file URL, or the src as it is for other URLs."""
    if not src:
        return None
    url = urlparse(src)
    return unquote(url.path) if url.scheme == "file" else src


def _resources(root: ET.Element) -> dict:
    found = {}
    for el in root.iterfind("resources/*"):
        if el.get("id"):
            found[el.get("id")] = el
    return found


def _frames(seconds: Fraction, rate: Fraction) -> int | float:
    frames = to_frames(seconds, rate)
    return int(frames) if frames.denominator == 1 else round(float(frames), 3)


def _media_of(el: ET.Element, resources: dict) -> tuple[str | None, str | None]:
    """Return (ref, media path) of an item. A clip holds its media in an inner video or audio."""
    ref = el.get("ref")
    if ref is None:
        inner = el.find(".//video[@ref]")
        if inner is None:
            inner = el.find(".//audio[@ref]")
        ref = inner.get("ref") if inner is not None else None
    res = resources.get(ref) if ref else None
    if res is None or res.tag != "asset":
        return ref, None
    rep = res.find("media-rep")
    return ref, media_path(rep.get("src") if rep is not None else res.get("src"))


class Reader:
    """The state of one sequence: the resources, the rate and the start timecode."""

    def __init__(self, resources: dict, rate: Fraction, tc_start: Fraction, drop: bool):
        self.resources, self.rate, self.tc_start, self.drop = resources, rate, tc_start, drop
        self.items: list[dict] = []
        self.markers: list[dict] = []

    def seq_time(self, seconds: Fraction) -> dict:
        """Return the time from the sequence start in seconds, frames and timecode."""
        frames = _frames(seconds - self.tc_start, self.rate)
        abs_frames = to_frames(seconds, self.rate)
        tc = frames_to_timecode(int(abs_frames), self.rate, self.drop) if abs_frames.denominator == 1 else None
        return {"seconds": round(float(seconds - self.tc_start), 6), "frames": frames, "timecode": tc}

    def walk(self, parent: ET.Element, base: Fraction, parent_start: Fraction, lane: int, owner: str | None = None) -> None:
        """Add the items of a parent. base is the sequence time of parent_start.

        The primary spine uses the sequence time. A secondary storyline (a spine in a clip)
        starts its own time at 0s, at its offset in the parent clip.
        """
        for el in parent:
            if parent.tag == "clip" and el.tag in ("video", "audio") and el.get("lane") is None:
                continue  # The media of the clip itself, not a connected item.
            if el.tag == "spine":
                at = base + parse_time(el.get("offset")) - parent_start
                self.walk(el, at, Fraction(0), int(el.get("lane", lane)), owner)
            elif el.tag in STORY_TAGS:
                self.item(el, base, parent_start, int(el.get("lane", lane)), owner)

    def item(self, el: ET.Element, base: Fraction, parent_start: Fraction, lane: int, owner: str | None) -> None:
        offset = parse_time(el.get("offset"))
        start = parse_time(el.get("start"))
        duration = parse_time(el.get("duration"))
        at = base + offset - parent_start
        ref, media = _media_of(el, self.resources)
        # The source times use the rate of the asset of the clip, as fcpxml_validate.py does.
        local = resource_rate(self.resources, el.get("ref"), self.rate) if el.tag in LOCAL_RATE_TAGS else self.rate
        entry = {"kind": el.tag, "name": el.get("name"), "lane": lane, "parent": owner, "ref": ref, "media": media,
                 "offset": el.get("offset", "0s"), "start": el.get("start", "0s"), "duration": el.get("duration", "0s"),
                 "sequence_in": self.seq_time(at), "sequence_out": self.seq_time(at + duration),
                 "source_in_frames": _frames(start, local), "source_out_frames": _frames(start + duration, local),
                 "markers": []}
        if el.tag == "title":
            entry["text"] = "".join(el.find("text").itertext()) if el.find("text") is not None else None
        for marker in el:
            if marker.tag in MARKER_TAGS:
                entry["markers"].append(self.marker(marker, at - start, entry["name"]))
        self.items.append(entry)
        self.markers.extend(entry["markers"])
        if el.tag in ("asset-clip", "clip", "gap", "title", "video", "audio", "ref-clip", "sync-clip", "mc-clip"):
            self.walk(el, at, start, lane, el.get("name") or el.tag)

    def marker(self, el: ET.Element, shift: Fraction, owner: str | None) -> dict:
        kind = "chapter" if el.tag == "chapter-marker" else "marker"
        if el.get("completed") is not None:
            kind = "done" if el.get("completed") == "1" else "todo"
        start = parse_time(el.get("start"))
        return {"kind": kind, "value": el.get("value"), "note": el.get("note"), "start": el.get("start"),
                "on": owner, "sequence_time": self.seq_time(shift + start)}


def _projects(root: ET.Element):
    """Yield (event name, project element) for each project, inside or outside a library."""
    for event in root.iter("event"):
        for project in event.findall("project"):
            yield event.get("name"), project
    for project in root.findall("project"):
        yield None, project


def read(root: ET.Element) -> dict:
    """Return the version, and the items and markers of each project, as plain data."""
    resources = _resources(root)
    result = {"version": root.get("version"), "projects": []}
    for event, project in _projects(root):
        seq = project.find("sequence")
        if seq is None:
            continue
        rate = resource_rate(resources, seq.get("format"), Fraction(25))
        fmt = resources.get(seq.get("format"))
        reader = Reader(resources, rate, parse_time(seq.get("tcStart")), seq.get("tcFormat") == "DF")
        spine = seq.find("spine")
        if spine is not None:
            reader.walk(spine, Fraction(0), Fraction(0), 0)
        reader.markers.sort(key=lambda m: m["sequence_time"]["seconds"])
        result["projects"].append({
            "event": event, "name": project.get("name"),
            "fps": f"{rate.numerator}/{rate.denominator}",
            "width": int(fmt.get("width")) if fmt is not None and fmt.get("width") else None,
            "height": int(fmt.get("height")) if fmt is not None and fmt.get("height") else None,
            "tc_start": seq.get("tcStart", "0s"), "tc_format": seq.get("tcFormat", "NDF"),
            "duration": seq.get("duration"),
            "duration_frames": _frames(parse_time(seq.get("duration")), rate),
            "items": reader.items, "markers": reader.markers,
        })
    return result
