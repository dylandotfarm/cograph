"""Structural checks for an FCPXML document.

The FCPXML DTD is in the Final Cut Pro app, so it is not on the Linux server.
These checks find the errors that make Final Cut Pro refuse an import:
- the version is not a known version,
- a ref has no resource,
- the primary storyline has a hole or an overlap,
- a time is not on a frame boundary,
- the child elements of an item are not in the DTD order.
"""

import xml.etree.ElementTree as ET
from fractions import Fraction

from fcpxml_time import on_grid, parse_time

KNOWN_VERSIONS = ("1.9", "1.10", "1.11", "1.12", "1.13", "1.14", "1.15")
SPINE_TAGS = {"asset-clip", "clip", "gap", "title", "transition", "ref-clip", "sync-clip",
              "mc-clip", "audition", "video", "audio"}
ANCHOR_TAGS = SPINE_TAGS | {"spine", "caption"}

# The DTD order of the children of a story element, as ranks. A child must not have
# a lower rank than the child before it. Tags that are not here are not checked.
RANKS = {"note": 0, "conform-rate": 1, "timeMap": 1, "param": 3, "text": 4, "text-style-def": 5,
         "marker": 7, "chapter-marker": 7, "rating": 7, "keyword": 7, "analysis-marker": 7,
         "audio-channel-source": 8, "audio-role-source": 8, "filter-video": 9, "filter-video-mask": 9,
         "filter-audio": 9, "metadata": 10}
for _tag in ANCHOR_TAGS:
    RANKS[_tag] = 6


class Checker:
    """The state of a check: the resources and the errors."""

    def __init__(self, root: ET.Element):
        self.root = root
        self.errors: list[str] = []
        self.resources: dict[str, ET.Element] = {}

    def error(self, text: str) -> None:
        self.errors.append(text)

    def rate_of(self, ref: str | None, fallback: Fraction) -> Fraction:
        res = self.resources.get(ref) if ref else None
        if res is not None and res.tag == "asset":
            res = self.resources.get(res.get("format"))
        if res is None or res.tag != "format" or not res.get("frameDuration"):
            return fallback
        return 1 / parse_time(res.get("frameDuration"))

    def time(self, el: ET.Element, name: str, rate: Fraction, where: str) -> Fraction:
        """Return a time attribute, and add an error when it is off the frame grid."""
        try:
            value = parse_time(el.get(name))
        except ValueError as err:
            self.error(f"{where}: {err}")
            return Fraction(0)
        if el.get(name) is not None and not on_grid(value, rate):
            self.error(f"{where}: {name}=\"{el.get(name)}\" is not on a frame boundary at {float(rate):.3f} fps")
        return value


def _check_root(c: Checker, version: str | None) -> None:
    root = c.root
    if root.tag != "fcpxml":
        c.error(f"the root element is <{root.tag}>, not <fcpxml>")
    found = root.get("version")
    if found not in KNOWN_VERSIONS:
        c.error(f"the version {found!r} is not one of {', '.join(KNOWN_VERSIONS)}")
    if version and found != version:
        c.error(f"the version is {found!r}, not {version!r}")
    tags = [el.tag for el in root]
    if "resources" in tags and tags.index("resources") != (1 if tags[0] == "import-options" else 0):
        c.error("<resources> must be the first child of <fcpxml> (after <import-options>)")
    for el in root.iterfind("resources/*"):
        rid = el.get("id")
        if not rid:
            c.error(f"a <{el.tag}> resource has no id")
        elif rid in c.resources:
            c.error(f"the resource id {rid!r} is used two times")
        else:
            c.resources[rid] = el


def _check_refs(c: Checker) -> None:
    for el in c.root.iter():
        for name in ("ref", "format"):
            ref = el.get(name)
            if ref is not None and el.tag not in ("text-style",) and ref not in c.resources:
                c.error(f"<{el.tag} {name}=\"{ref}\"> has no resource with that id")
    styles = {el.get("id") for el in c.root.iter("text-style-def")}
    for el in c.root.iter("text-style"):
        if el.get("ref") is not None and el.get("ref") not in styles:
            c.error(f"<text-style ref=\"{el.get('ref')}\"> has no <text-style-def> with that id")
    for asset in c.root.iterfind("resources/asset"):
        if asset.find("media-rep") is None:
            c.error(f"the asset {asset.get('id')!r} has no <media-rep> (FCPXML 1.9 and later need it)")


def _check_order(c: Checker, el: ET.Element, where: str) -> None:
    last = -1
    for child in el:
        rank = RANKS.get(child.tag)
        if rank is None:
            continue
        if rank < last:
            c.error(f"{where}: <{child.tag}> is after an element that must come after it")
        last = max(last, rank)


def _check_item(c: Checker, el: ET.Element, seq_rate: Fraction, where: str) -> None:
    """Check the times, the child order and the markers of one story element."""
    local = c.rate_of(el.get("ref"), seq_rate) if el.tag in ("asset-clip", "clip", "video", "audio") else seq_rate
    c.time(el, "offset", seq_rate, where)
    start = c.time(el, "start", local, where)
    duration = c.time(el, "duration", seq_rate, where)
    if el.tag != "transition" and duration <= 0:
        c.error(f"{where}: the duration must be more than zero")
    if el.tag == "title" and c.resources.get(el.get("ref"), ET.Element("x")).tag != "effect":
        c.error(f"{where}: a title must refer to an <effect> resource")
    _check_order(c, el, where)
    for child in el:
        if child.tag in ("marker", "chapter-marker"):
            mark = f"{where} <{child.tag} value=\"{child.get('value')}\">"
            at = c.time(child, "start", local, mark)
            if not start <= at < start + duration:
                c.error(f"{mark}: the marker is not inside the item")
        elif child.tag == "spine":
            for inner in child:
                if inner.tag in SPINE_TAGS:
                    _check_item(c, inner, seq_rate, f"{where} > <spine lane=\"{child.get('lane')}\"> > <{inner.tag}>")
        elif child.tag in ANCHOR_TAGS and child.get("lane") is not None:
            _check_item(c, child, seq_rate, f"{where} > <{child.tag} lane=\"{child.get('lane')}\">")


def _check_spine(c: Checker, seq: ET.Element, where: str) -> None:
    """Check that the primary storyline is one item after the other, with no hole and no overlap."""
    rate = c.rate_of(seq.get("format"), Fraction(25))
    tc_start = c.time(seq, "tcStart", rate, where)
    spine = seq.find("spine")
    if spine is None:
        c.error(f"{where}: the sequence has no <spine>")
        return
    expected = tc_start
    for index, el in enumerate(spine):
        item = f"{where} spine[{index}] <{el.tag} name=\"{el.get('name')}\">"
        if el.tag not in SPINE_TAGS:
            c.error(f"{item}: <{el.tag}> cannot be in the primary storyline")
            continue
        _check_item(c, el, rate, item)
        if el.tag == "transition":
            continue
        offset = parse_time(el.get("offset"))
        if offset != expected:
            gap = "a hole" if offset > expected else "an overlap"
            c.error(f"{item}: the offset is {el.get('offset')}; there is {gap} after the item before it")
        expected = offset + parse_time(el.get("duration"))
    total = parse_time(seq.get("duration"))
    if seq.get("duration") is not None and expected - tc_start != total:
        c.error(f"{where}: the sequence duration is {seq.get('duration')}, but the spine ends {float(expected - tc_start - total):+.3f}s from it")


def check(root: ET.Element, version: str | None = None) -> list[str]:
    """Return the list of errors. An empty list means that the document passed each check."""
    c = Checker(root)
    _check_root(c, version)
    _check_refs(c)
    for project in root.iter("project"):
        seq = project.find("sequence")
        if seq is None:
            c.error(f"the project {project.get('name')!r} has no <sequence>")
            continue
        _check_spine(c, seq, f"project {project.get('name')!r}")
    return c.errors
