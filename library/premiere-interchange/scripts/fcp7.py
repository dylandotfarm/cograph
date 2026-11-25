"""Read and change the FCP7 XML (xmeml) that Premiere Pro exports.

The script changes the XML tree in place, so each part that an operation does
not touch (effects, colour, labels, logging) stays as Premiere wrote it. Only
the Python standard library is necessary.

All times are frames in the timebase of the sequence.
"""
import copy
import re
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

SUFFIX = ".xml"
HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'
# Premiere keeps time in ticks: 254016000000 in each second.
TICKS_PER_SECOND = 254016000000


class Error(Exception):
    """An operation that cannot be done on this file. The text says why."""


# --- The file ---------------------------------------------------------------

def load(path):
    tree = ET.parse(path)
    if tree.getroot().tag != "xmeml":
        raise Error(f"{path} is not an FCP7 XML file: the root element is <{tree.getroot().tag}>, not <xmeml>")
    return tree


def save(tree, path):
    ET.indent(tree, space="\t")
    Path(path).write_text(HEADER + ET.tostring(tree.getroot(), encoding="unicode") + "\n", encoding="utf-8")


def sequences(tree):
    root = tree.getroot()
    return root.findall("sequence") + root.findall(".//children/sequence")


def sequence(tree, name=None):
    seqs = sequences(tree)
    if not seqs:
        raise Error("the file has no sequence")
    if name is None:
        if len(seqs) > 1:
            raise Error("the file has more than one sequence. Name one with --sequence: " + ", ".join(text(s, "name") for s in seqs))
        return seqs[0]
    for s in seqs:
        if text(s, "name") == name:
            return s
    raise Error(f"no sequence has the name {name!r}")


# --- Small helpers ----------------------------------------------------------

def text(el, tag, default=""):
    child = el.find(tag)
    return child.text.strip() if child is not None and child.text else default


def num(el, tag, default=0):
    value = text(el, tag)
    return int(value) if re.fullmatch(r"-?\d+", value) else default


def set_text(el, tag, value):
    child = el.find(tag)
    if child is None:
        child = ET.SubElement(el, tag)
    child.text = str(value)


def rate(el):
    """The timebase and the NTSC flag of the <rate> of `el`."""
    r = el.find("rate")
    if r is None:
        return 24, False
    return num(r, "timebase", 24), text(r, "ntsc").upper() == "TRUE"


def ticks_per_frame(seq):
    timebase, ntsc = rate(seq)
    if ntsc:
        return TICKS_PER_SECOND * 1001 // (timebase * 1000)
    return TICKS_PER_SECOND // timebase


def tracks(seq):
    """Each track of the sequence as (label, kind, element): V1, V2, ..., A1, A2, ..."""
    out = []
    for kind, letter in (("video", "V"), ("audio", "A")):
        for i, t in enumerate(seq.findall(f"media/{kind}/track"), 1):
            out.append((f"{letter}{i}", kind, t))
    return out


def track(seq, label):
    for lab, _, t in tracks(seq):
        if lab == label.upper():
            return t
    raise Error(f"the sequence has no track {label}")


def all_clips(seq):
    return [c for _, _, t in tracks(seq) for c in t.findall("clipitem")]


def clip_by_id(seq, cid):
    for c in all_clips(seq):
        if c.get("id") == cid:
            return c
    return None


def find_clip(seq, selector):
    """The clip that `selector` names: a clip ID, a clip name, or TRACK:N (for example V1:2)."""
    m = re.fullmatch(r"([VAva]\d+):(\d+)", selector)
    if m:
        items = track(seq, m.group(1)).findall("clipitem")
        n = int(m.group(2))
        if not 1 <= n <= len(items):
            raise Error(f"track {m.group(1)} has {len(items)} clips, so there is no clip {n}")
        return items[n - 1]
    hits = [c for c in all_clips(seq) if c.get("id") == selector]
    if not hits:
        hits = [c for _, kind, t in tracks(seq) if kind == "video" for c in t.findall("clipitem") if text(c, "name") == selector]
    if not hits:
        hits = [c for c in all_clips(seq) if text(c, "name") == selector]
    if not hits:
        raise Error(f"no clip has the ID or the name {selector!r}")
    if len(hits) > 1:
        raise Error(f"{len(hits)} clips have the name {selector!r}. Name one by its ID or as TRACK:N")
    return hits[0]


def linked(seq, clip):
    """The other clips that `clip` links to (for example its audio)."""
    out = []
    for link in clip.findall("link"):
        ref = text(link, "linkclipref")
        other = clip_by_id(seq, ref) if ref and ref != clip.get("id") else None
        if other is not None:
            out.append(other)
    return out


def check_no_transitions(t, label):
    if t.find("transitionitem") is not None or any(num(c, "start") < 0 for c in t.findall("clipitem")):
        raise Error(f"track {label} has a transition. This script does not move clips across a transition: remove the transitions in Premiere, export again, and add them after")


def shift(clip, delta):
    set_text(clip, "start", num(clip, "start") + delta)
    set_text(clip, "end", num(clip, "end") + delta)


def sort_track(t):
    """Put the clip items of a track in the order of their start, and keep each other child where it is."""
    slots = [i for i, child in enumerate(t) if child.tag == "clipitem"]
    items = sorted((t[i] for i in slots), key=lambda c: num(c, "start"))
    for i, item in zip(slots, items):
        t[i] = item


def fix_links(seq):
    """Make each <link> name the track and the place of the clip that it points to, and remove a link to a clip that is gone."""
    where = {}
    for kind in ("video", "audio"):
        for ti, t in enumerate(seq.findall(f"media/{kind}/track"), 1):
            for ci, c in enumerate(t.findall("clipitem"), 1):
                where[c.get("id")] = (ti, ci)
    for c in all_clips(seq):
        for link in c.findall("link"):
            ref = text(link, "linkclipref")
            if ref not in where:
                c.remove(link)
                continue
            set_text(link, "trackindex", where[ref][0])
            set_text(link, "clipindex", where[ref][1])


def update_duration(seq):
    ends = [num(c, "end") for c in all_clips(seq)]
    set_text(seq, "duration", max(ends, default=0))


def set_ticks(seq, clip):
    """Write the Premiere ticks of the in and the out point. A retimed clip gets none, so Premiere reads the frames."""
    if clip_speed(clip) != 100:
        for tag in ("pproTicksIn", "pproTicksOut"):
            if clip.find(tag) is not None:
                clip.remove(clip.find(tag))
        return
    tpf = ticks_per_frame(seq)
    for tag, after, value in (("pproTicksIn", "out", num(clip, "in") * tpf), ("pproTicksOut", "pproTicksIn", num(clip, "out") * tpf)):
        if clip.find(tag) is None:
            anchor = clip.find(after)
            clip.insert(list(clip).index(anchor) + 1 if anchor is not None else len(clip), ET.Element(tag))
        set_text(clip, tag, value)


# --- Media files ------------------------------------------------------------

def file_defs(root):
    """The full <file> element for each file ID. Premiere writes it at the first use, and an empty reference after."""
    out = {}
    for f in root.iter("file"):
        if f.get("id") and len(f) and f.get("id") not in out:
            out[f.get("id")] = copy.deepcopy(f)
    return out


def normalize_files(root, defs):
    """Give the first <file> of each ID in the document its full definition, and make each later one a reference."""
    seen = set()
    for f in root.iter("file"):
        fid = f.get("id")
        if not fid:
            continue
        for child in list(f):
            f.remove(child)
        if fid not in seen and fid in defs:
            f.extend(copy.deepcopy(list(defs[fid])))
        seen.add(fid)


def url_to_path(url):
    p = urllib.parse.unquote(re.sub(r"^file://(localhost)?", "", url))
    return p[1:] if re.match(r"^/[A-Za-z]:/", p) else p


def path_to_url(path):
    p = str(path).replace("\\", "/")
    if re.match(r"^[A-Za-z]:/", p):
        p = "/" + p
    return "file://localhost" + urllib.parse.quote(p, safe="/")


def index_folders(folders):
    """Each file in the folders, by its name. The first path in the order of the names wins."""
    found = {}
    for d in folders:
        for p in sorted(Path(d).rglob("*")):
            if p.is_file():
                found.setdefault(p.name, p)
    return found


def new_path(old, maps, found):
    """The new path of a media file: the first prefix map that matches, else the file of the same name in `found`, else None."""
    for prefix, replacement in maps:
        if old.startswith(prefix):
            return replacement + old[len(prefix):]
    hit = found.get(Path(old).name)
    return str(hit) if hit is not None else None


def media_paths(tree):
    return {fid: url_to_path(text(f, "pathurl")) for fid, f in file_defs(tree.getroot()).items() if text(f, "pathurl")}


# --- Operations -------------------------------------------------------------

def clip_speed(clip):
    for p in clip.iter("parameter"):
        if text(p, "parameterid") == "speed":
            try:
                return float(text(p, "value", "100"))
            except ValueError:
                return 100.0
    return 100.0


def has_ramp(clip):
    """True when the clip has a speed ramp: time remapping with keyframes."""
    return any(text(p, "parameterid") == "variablespeed" and text(p, "value") not in ("", "0")
               for f in clip.findall("filter") if text(f, "effect/effectid") == "timeremap" for p in f.iter("parameter"))


def clip_info(clip, label):
    f = clip.find("file")
    return {
        "id": clip.get("id"), "name": text(clip, "name"), "track": label,
        "start": num(clip, "start"), "end": num(clip, "end"), "in": num(clip, "in"), "out": num(clip, "out"),
        "file": f.get("id") if f is not None else None, "speed": clip_speed(clip),
    }


def info(tree, seq_name=None):
    paths = media_paths(tree)
    out = []
    for seq in ([sequence(tree, seq_name)] if seq_name else sequences(tree)):
        timebase, ntsc = rate(seq)
        clips = []
        for label, _, t in tracks(seq):
            for c in t.findall("clipitem"):
                ci = clip_info(c, label)
                ci["path"] = paths.get(ci.pop("file"))
                clips.append(ci)
        out.append({"name": text(seq, "name"), "timebase": timebase, "ntsc": ntsc, "duration": num(seq, "duration"),
                    "tracks": [lab for lab, _, _ in tracks(seq)], "clips": clips, "markers": markers(tree, text(seq, "name"))})
    return out


def markers(tree, seq_name=None):
    """The markers of the sequence (in sequence frames) and of each clip (in source frames of the clip)."""
    seq = sequence(tree, seq_name)
    out = [{"on": "sequence", "frame": num(m, "in"), "end": num(m, "out", -1), "name": text(m, "name"), "comment": text(m, "comment")}
           for m in seq.findall("marker")]
    for c in all_clips(seq):
        for m in c.findall("marker"):
            out.append({"on": c.get("id"), "frame": num(m, "in"), "end": num(m, "out", -1), "name": text(m, "name"), "comment": text(m, "comment")})
    return out


def add_marker(tree, frame, name, comment="", seq_name=None):
    seq = sequence(tree, seq_name)
    m = ET.Element("marker")
    for tag, value in (("comment", comment), ("name", name), ("in", frame), ("out", -1)):
        ET.SubElement(m, tag).text = str(value)
    last = seq.findall("marker")
    seq.insert(list(seq).index(last[-1]) + 1 if last else len(seq), m)


def reorder(tree, track_label, order, seq_name=None):
    """Put the clips of one track in a new order, with no gaps, from the start of the first clip. Linked clips move with them."""
    seq = sequence(tree, seq_name)
    t = track(seq, track_label)
    check_no_transitions(t, track_label)
    items = t.findall("clipitem")
    picked = [find_clip(seq, s) for s in order]
    if sorted(id(c) for c in picked) != sorted(id(c) for c in items):
        names = ", ".join(text(c, "name") for c in items)
        raise Error(f"name each clip of {track_label} one time, in the new order. The clips are: {names}")
    at = min(num(c, "start") for c in items)
    plan = {}
    for c in picked:
        delta = at - num(c, "start")
        at += num(c, "end") - num(c, "start")
        for x in [c] + linked(seq, c):
            plan[id(x)] = (x, delta)
    check_plan(seq, plan)
    for x, delta in plan.values():
        shift(x, delta)
    for _, _, tr in tracks(seq):
        sort_track(tr)
    fix_links(seq)


def check_plan(seq, plan):
    """Refuse a move of clips (ID of the clip: (clip, frames)) when a track that it touches has a transition, or when two clips would overlap."""
    for label, _, t in tracks(seq):
        items = t.findall("clipitem")
        if not any(id(c) in plan for c in items):
            continue
        check_no_transitions(t, label)
        spans = sorted((num(c, "start") + plan.get(id(c), (c, 0))[1], num(c, "end") + plan.get(id(c), (c, 0))[1], text(c, "name")) for c in items)
        for (_, end, name), (start, _, other) in zip(spans, spans[1:]):
            if start < end:
                raise Error(f"on track {label}, {name} would overlap {other}. Move or remove the clips that have no link on {label} in Premiere, and export again")


def conform(tree, maps=(), search=()):
    """Point each media file to a new path: replace a prefix of the path, or find the file by its name in a folder."""
    found = index_folders(search)
    changes = []
    for f in tree.getroot().iter("file"):
        url = text(f, "pathurl")
        if not url:
            continue
        old = url_to_path(url)
        new = new_path(old, maps, found)
        if new is not None and new != old:
            set_text(f, "pathurl", path_to_url(new))
        changes.append({"file": f.get("id"), "old": old, "new": new})
    return changes


def set_speed_filter(clip, percent):
    for flt in clip.findall("filter"):
        if text(flt, "effect/effectid") == "timeremap":
            clip.remove(flt)
    if percent == 100:
        return
    flt = ET.Element("filter")
    eff = ET.SubElement(flt, "effect")
    for tag, value in (("name", "Time Remap"), ("effectid", "timeremap"), ("effectcategory", "motion"), ("effecttype", "motion"), ("mediatype", "video")):
        ET.SubElement(eff, tag).text = value
    for pid, value in (("variablespeed", "0"), ("speed", f"{percent:g}"), ("reverse", "FALSE"), ("frameblending", "FALSE")):
        p = ET.SubElement(eff, "parameter", authoringApp="PremierePro")
        ET.SubElement(p, "parameterid").text = pid
        ET.SubElement(p, "name").text = pid
        ET.SubElement(p, "value").text = value
    files = clip.findall("file")
    clip.insert(list(clip).index(files[-1]) + 1 if files else len(clip), flt)


def retime(seq, clip, percent):
    """Change the speed of one clip, and give the change in its length. In and out are in retimed frames, as in FCP7."""
    s0, s1 = clip_speed(clip) / 100, percent / 100
    cin, cout, start, end = num(clip, "in"), num(clip, "out"), num(clip, "start"), num(clip, "end")
    new_len = max(1, round((cout - cin) * s0 / s1))
    new_in = round(cin * s0 / s1)
    set_text(clip, "in", new_in)
    set_text(clip, "out", new_in + new_len)
    set_text(clip, "end", start + new_len)
    if clip.find("duration") is not None:
        set_text(clip, "duration", round(num(clip, "duration") * s0 / s1))
    set_speed_filter(clip, percent)
    set_ticks(seq, clip)
    return new_len - (end - start), end


def speed(tree, selector, percent, seq_name=None):
    """Set the speed of a clip and its linked clips in percent (50 is half speed), and move the later clips of those tracks."""
    if percent <= 0:
        raise Error("the speed must be more than 0 percent. This script does not reverse a clip")
    seq = sequence(tree, seq_name)
    clip = find_clip(seq, selector)
    group = [clip] + linked(seq, clip)
    owners = {id(c): t for _, _, t in tracks(seq) for c in t.findall("clipitem")}
    for lab, _, t in tracks(seq):
        if any(owners[id(c)] is t for c in group):
            check_no_transitions(t, lab)
    for c in group:
        if has_ramp(c):
            raise Error(f"{text(c, 'name')} has a speed ramp. This script sets a constant speed only, and would remove the ramp: change the ramp in Premiere")
    for c in group:
        delta, old_end = retime(seq, c, percent)
        for later in owners[id(c)].findall("clipitem"):
            if later is not c and num(later, "start") >= old_end:
                shift(later, delta)
    update_duration(seq)


def trim_part(seq, a, b, part):
    """Keep the part [a, b) of a copy of the sequence, and move it to start at frame 0."""
    for lab, _, t in tracks(seq):
        check_no_transitions(t, lab)
        for c in t.findall("clipitem"):
            start, end = num(c, "start"), num(c, "end")
            if end <= a or start >= b:
                t.remove(c)
                continue
            ns, ne = max(start, a), min(end, b)
            set_text(c, "in", num(c, "in") + ns - start)
            set_text(c, "out", num(c, "in") + ne - ns)
            set_text(c, "start", ns - a)
            set_text(c, "end", ne - a)
            set_ticks(seq, c)
    for m in seq.findall("marker"):
        if a <= num(m, "in") < b:
            set_text(m, "in", num(m, "in") - a)
            if num(m, "out", -1) >= 0:
                set_text(m, "out", num(m, "out") - a)
        else:
            seq.remove(m)
    for el in seq.iter():
        if el.tag in ("clipitem", "sequence") and el.get("id"):
            el.set("id", f"{el.get('id')}-part{part}")
        if el.tag == "linkclipref" and el.text:
            el.text = f"{el.text.strip()}-part{part}"
    uuid = seq.find("uuid")
    if uuid is not None:
        seq.remove(uuid)
    set_text(seq, "name", f"{text(seq, 'name')} part {part}")
    set_text(seq, "duration", b - a)
    fix_links(seq)


def split(tree, frames, seq_name=None):
    """Cut the sequence at each frame of `frames`. Give one new document for each part."""
    seq = sequence(tree, seq_name)
    total = max([num(seq, "duration")] + [num(c, "end") for c in all_clips(seq)])
    cuts = sorted(set(f for f in frames if 0 < f < total))
    if not cuts:
        raise Error(f"give at least one frame between 1 and {total - 1} to cut at")
    defs = file_defs(tree.getroot())
    bounds = [0] + cuts + [total]
    parts = []
    for i in range(len(bounds) - 1):
        root = ET.Element("xmeml", version=tree.getroot().get("version", "4"))
        part = copy.deepcopy(seq)
        root.append(part)
        trim_part(part, bounds[i], bounds[i + 1], i + 1)
        normalize_files(root, defs)
        parts.append(ET.ElementTree(root))
    return parts
