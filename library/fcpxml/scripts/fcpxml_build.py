"""Build an FCPXML document from a simple edit description.

The edit description is a dict (from JSON). See SKILL.md for the fields.
The builder uses only xml.etree from the Python standard library.
"""

import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from fractions import Fraction
from urllib.parse import quote

from fcpxml_time import (
    format_frame_duration,
    format_time,
    is_drop_rate,
    parse_rate,
    timecode_to_frames,
)

VERSIONS = ("1.9", "1.10", "1.11", "1.12", "1.13", "1.14", "1.15")
DEFAULT_VERSION = "1.15"
BASIC_TITLE_UID = ".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"
MARKER_KINDS = ("marker", "todo", "done", "chapter")
FORMAT_SIZES = {(1280, 720): "720p", (1920, 1080): "1080p", (3840, 2160): "3840x2160p"}
RATE_NAMES = {"24000/1001": "2398", "30000/1001": "2997", "60000/1001": "5994"}


class EditError(ValueError):
    """The edit description is not correct."""


@dataclass
class Item:
    """One element of the primary storyline, before it becomes XML."""

    kind: str
    offset: int
    duration: int
    start: int
    data: dict
    markers: list = field(default_factory=list)


@dataclass
class Build:
    """The state that the build steps share."""

    rate: Fraction
    version: str
    resources: ET.Element
    assets: dict = field(default_factory=dict)
    next_id: int = 1
    title_effect: str | None = None
    styles: int = 0

    def new_id(self) -> str:
        rid = f"r{self.next_id}"
        self.next_id += 1
        return rid


def _frames(value: object, rate: Fraction, what: str) -> int:
    if isinstance(value, bool):
        raise EditError(f"{what} must be a frame count or a timecode")
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return timecode_to_frames(value, rate)
        except ValueError as err:
            raise EditError(f"{what}: {err}") from err
    raise EditError(f"{what} must be a frame count or a timecode, not {value!r}")


def media_url(path: str) -> str:
    """Return the file URL for an absolute media path. A file URL stays as it is."""
    if path.startswith("file://"):
        return path
    if not path.startswith("/"):
        raise EditError(f"the media path {path!r} is not absolute; give the path on the Mac that runs Final Cut Pro")
    return "file://" + quote(path)


def format_name(width: int, height: int, rate: Fraction) -> str | None:
    """Return the FCP name of a standard format, or None for a custom format."""
    size = FORMAT_SIZES.get((width, height))
    key = f"{rate.numerator}/{rate.denominator}"
    suffix = RATE_NAMES.get(key) or (str(rate.numerator) if rate.denominator == 1 else None)
    if size is None or suffix is None:
        return None
    return f"FFVideoFormat{size}{suffix}"


def _clip_range(clip: dict, rate: Fraction, index: int) -> tuple[int, int, int]:
    """Return (media start, clip start, duration) in frames for a clip."""
    where = f"clip {index}"
    if "fps" in clip and parse_rate(clip["fps"]) != rate:
        raise EditError(f"{where}: the clip rate {clip['fps']} is not the sequence rate; conform the media first")
    media_tc = _frames(clip.get("media_tc", 0), rate, f"{where} media_tc")
    first, last = (clip.get(k) for k in ("in", "out"))
    if first is None or last is None:
        raise EditError(f"{where}: give 'in' and 'out'")
    # A frame count counts from the first frame of the media. A timecode is the source timecode.
    start = _frames(first, rate, f"{where} in") + (media_tc if isinstance(first, int) else 0)
    end = _frames(last, rate, f"{where} out") + (media_tc if isinstance(last, int) else 0)
    if start < media_tc:
        raise EditError(f"{where}: 'in' is before the first frame of the media")
    if end <= start:
        raise EditError(f"{where}: 'out' must be after 'in'")
    return media_tc, start, end - start


def _asset(build: Build, clip: dict, media_tc: int, end: int, index: int) -> str:
    """Return the id of the asset for the media of a clip. Make the asset at the first use."""
    path = clip.get("media")
    if not isinstance(path, str) or not path:
        raise EditError(f"clip {index}: give 'media', the path of the media file")
    url = media_url(path)
    if "media_duration" in clip:
        end = max(end, media_tc + _frames(clip["media_duration"], build.rate, f"clip {index} media_duration"))
    known = build.assets.get(url)
    if known is None:
        name = clip.get("media_name") or path.rstrip("/").rsplit("/", 1)[-1].rsplit(".", 1)[0]
        known = {"id": build.new_id(), "name": name, "start": media_tc, "end": end, "audio": clip.get("has_audio", True)}
        build.assets[url] = known
    elif known["start"] != media_tc:
        raise EditError(f"clip {index}: the media_tc is not the same as for an earlier clip of this media")
    known["end"] = max(known["end"], end)
    return known["id"]


def _asset_xml(build: Build) -> None:
    """Write one asset element for each media file."""
    for url, known in build.assets.items():
        asset = ET.SubElement(build.resources, "asset", id=known["id"], name=str(known["name"]))
        asset.set("start", format_time(known["start"], build.rate))
        asset.set("duration", format_time(known["end"] - known["start"], build.rate))
        asset.attrib.update(hasVideo="1", format="r1")
        if known["audio"]:
            asset.attrib.update(hasAudio="1", audioSources="1", audioChannels="2", audioRate="48000")
        ET.SubElement(asset, "media-rep", kind="original-media", src=url)


def _items(build: Build, edit: dict, tc_start: int) -> list[Item]:
    """Return the primary storyline items, one after the other from tc_start."""
    entries = edit.get("clips")
    if not isinstance(entries, list) or not entries:
        raise EditError("give 'clips', a list with one or more entries")
    items, offset = [], tc_start
    for index, entry in enumerate(entries):
        if "gap" in entry:
            item = Item("gap", offset, _frames(entry["gap"], build.rate, f"gap {index}"), 0, entry)
        elif "title" in entry:
            item = Item("title", offset, _frames(entry.get("duration", 0), build.rate, f"title {index}"), 0, entry)
        else:
            media_tc, start, duration = _clip_range(entry, build.rate, index)
            entry = dict(entry, _ref=_asset(build, entry, media_tc, start + duration, index))
            item = Item("asset-clip", offset, duration, start, entry)
        if item.duration <= 0:
            raise EditError(f"entry {index}: the duration must be more than zero")
        for marker in entry.get("markers", []):
            item.markers.append(_marker(marker, item, f"entry {index}"))
        items.append(item)
        offset += item.duration
    return items


def _marker(marker: dict, item: Item, where: str) -> tuple[int, dict]:
    """Return (local frame, marker) for a marker at frames from the start of the item."""
    at = marker.get("at", 0)
    if not isinstance(at, int) or isinstance(at, bool):
        raise EditError(f"{where}: a marker 'at' must be a frame count")
    if not 0 <= at < item.duration:
        raise EditError(f"{where}: the marker at frame {at} is not inside the item")
    if marker.get("kind", "marker") not in MARKER_KINDS:
        raise EditError(f"{where}: the marker kind must be one of {', '.join(MARKER_KINDS)}")
    return item.start + at, marker


def _place_sequence_markers(items: list[Item], markers: list, tc_start: int) -> None:
    """Put each sequence marker on the item that is at its time."""
    for marker in markers:
        at = marker.get("at")
        if not isinstance(at, int) or isinstance(at, bool):
            raise EditError("a sequence marker 'at' must be a frame count")
        target = next((i for i in items if i.offset <= tc_start + at < i.offset + i.duration), None)
        if target is None:
            raise EditError(f"the sequence marker at frame {at} is after the end of the sequence")
        local = dict(marker, at=tc_start + at - target.offset)
        target.markers.append(_marker(local, target, "sequence"))


def _marker_xml(parent: ET.Element, frame: int, marker: dict, rate: Fraction) -> None:
    kind = marker.get("kind", "marker")
    tag = "chapter-marker" if kind == "chapter" else "marker"
    el = ET.SubElement(parent, tag, start=format_time(frame, rate), duration=format_time(1, rate))
    el.set("value", str(marker.get("name", marker.get("value", "Marker"))))
    if marker.get("note"):
        el.set("note", str(marker["note"]))
    if kind in ("todo", "done"):
        el.set("completed", "1" if kind == "done" else "0")
    if kind == "chapter":
        el.set("posterOffset", "0s")


def _title_effect(build: Build) -> str:
    """Return the id of the Basic Title effect. Make the effect at the first use."""
    if build.title_effect is None:
        build.title_effect = build.new_id()
        ET.SubElement(build.resources, "effect", id=build.title_effect, name="Basic Title", uid=BASIC_TITLE_UID)
    return build.title_effect


def _title_text(build: Build, el: ET.Element, data: dict) -> None:
    build.styles += 1
    style_id = f"ts{build.styles}"
    text = ET.SubElement(el, "text")
    ET.SubElement(text, "text-style", ref=style_id).text = str(data["title"])
    style_def = ET.SubElement(el, "text-style-def", id=style_id)
    ET.SubElement(style_def, "text-style", font=str(data.get("font", "Helvetica")),
                  fontSize=str(data.get("font_size", 63)), fontColor="1 1 1 1", alignment="center")


def _item_xml(build: Build, spine: ET.Element, item: Item) -> None:
    rate = build.rate
    el = ET.SubElement(spine, item.kind)
    if item.kind == "asset-clip":
        el.set("ref", item.data["_ref"])
        default = next(k["name"] for k in build.assets.values() if k["id"] == item.data["_ref"])
    elif item.kind == "title":
        el.set("ref", _title_effect(build))
        default = "Title"
    else:
        default = "Gap"
    el.set("offset", format_time(item.offset, rate))
    el.set("name", str(item.data.get("name", default)))
    el.set("start", format_time(item.start, rate))
    el.set("duration", format_time(item.duration, rate))
    if item.kind == "asset-clip":
        el.set("format", "r1")
    if item.kind == "title":
        _title_text(build, el, item.data)
    for frame, marker in sorted(item.markers, key=lambda m: m[0]):
        _marker_xml(el, frame, marker, rate)


def _format(build: Build, edit: dict) -> None:
    width, height = int(edit.get("width", 1920)), int(edit.get("height", 1080))
    fmt = ET.SubElement(build.resources, "format", id=build.new_id())
    name = format_name(width, height, build.rate)
    if name:
        fmt.set("name", name)
    fmt.set("frameDuration", format_frame_duration(build.rate))
    fmt.attrib.update(width=str(width), height=str(height), colorSpace="1-1-1 (Rec. 709)")


def build_fcpxml(edit: dict, version: str = DEFAULT_VERSION) -> ET.Element:
    """Return the fcpxml element for an edit description."""
    if version not in VERSIONS:
        raise EditError(f"the version {version} is not one of {', '.join(VERSIONS)}")
    if "fps" not in edit:
        raise EditError("give 'fps', the frame rate of the sequence")
    rate = parse_rate(edit["fps"])
    drop = bool(edit.get("drop_frame", False))
    if drop and not is_drop_rate(rate):
        raise EditError("drop_frame needs 29.97 or 59.94 fps")
    root = ET.Element("fcpxml", version=version)
    build = Build(rate, version, ET.SubElement(root, "resources"))
    _format(build, edit)
    tc_start = _frames(edit.get("tc_start", 0), rate, "tc_start")
    items = _items(build, edit, tc_start)
    _place_sequence_markers(items, edit.get("markers", []), tc_start)
    _asset_xml(build)
    library = ET.SubElement(root, "library")
    event = ET.SubElement(library, "event", name=str(edit.get("event", "cograph")))
    project = ET.SubElement(event, "project", name=str(edit.get("name", "Edit")))
    total = sum(i.duration for i in items)
    sequence = ET.SubElement(project, "sequence", format="r1", duration=format_time(total, rate),
                             tcStart=format_time(tc_start, rate), tcFormat="DF" if drop else "NDF",
                             audioLayout="stereo", audioRate="48k")
    spine = ET.SubElement(sequence, "spine")
    for item in items:
        _item_xml(build, spine, item)
    return root


def to_string(root: ET.Element) -> str:
    """Return the document text with the XML declaration and the DOCTYPE."""
    ET.indent(root, space="    ")
    body = ET.tostring(root, encoding="unicode")
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n\n{body}\n'
