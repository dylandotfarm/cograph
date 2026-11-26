"""Read and write REAPER project files (.rpp).

An .rpp file is plain text. It is a tree of chunks. A chunk starts with a line
`<NAME param ...` and stops with a line `>`. The other lines in a chunk are
`KEY value ...` lines, or raw data lines (for example base64 in RENDER_CFG).

This module has no dependencies. It gives:
- parse() and serialize(): text to a tree of Chunk objects, and back.
- summary(): the tracks, items, markers and render settings as plain data.
- build(): a new project from a spec (a dict, usually from JSON).
"""
from __future__ import annotations

import base64
import os
import struct
import uuid
from dataclasses import dataclass, field

# The base64 RENDER_CFG of a WAV file at 24 bits: the FourCC "evaw" ("wave"
# reversed), then the bit depth byte (0x18 = 24), then two option bytes.
WAV_CFG = {16: "ZXZhdxAAAA==", 24: "ZXZhdxgAAA==", 32: "ZXZhdyAAAA=="}

# The source type of each audio file extension.
SOURCE_TYPES = {
    ".wav": "WAVE", ".w64": "WAVE", ".aif": "WAVE", ".aiff": "WAVE",
    ".mp3": "MP3", ".flac": "FLAC", ".ogg": "VORBIS", ".opus": "OPUS",
}

# The first field of RENDER_RANGE.
RANGE_BOUNDS = {"custom": 0, "project": 1, "time_selection": 2,
                "all_regions": 3, "selected_items": 4, "selected_regions": 5}


@dataclass
class Chunk:
    """One chunk: the name, the params of the open line, and the children.

    Each child is a Chunk, or a list of tokens (one KEY line), or a str (a raw
    data line that is not tokens, such as base64).
    """
    name: str
    params: list[str] = field(default_factory=list)
    children: list = field(default_factory=list)

    def chunks(self, name: str | None = None) -> list["Chunk"]:
        return [c for c in self.children
                if isinstance(c, Chunk) and (name is None or c.name == name)]

    def lines(self, key: str) -> list[list[str]]:
        return [c[1:] for c in self.children
                if isinstance(c, list) and c and c[0] == key]

    def get(self, key: str) -> list[str] | None:
        found = self.lines(key)
        return found[0] if found else None

    def raw(self) -> list[str]:
        return [c for c in self.children if isinstance(c, str)]


def tokenize(line: str) -> list[str]:
    """Split one line into tokens.

    REAPER quotes a token with ", ' or ` (the first of these that the
    token does not contain). A token with no space needs no quotes.
    """
    tokens, i, n = [], 0, len(line)
    while i < n:
        if line[i].isspace():
            i += 1
            continue
        q = line[i]
        if q in "\"'`":
            end = line.find(q, i + 1)
            if end < 0:
                end = n
            tokens.append(line[i + 1:end])
            i = end + 1
        else:
            end = i
            while end < n and not line[end].isspace():
                end += 1
            tokens.append(line[i:end])
            i = end
    return tokens


def quote(token) -> str:
    """Return a token in the form that REAPER writes."""
    if isinstance(token, float):
        return f"{token:.10f}".rstrip("0").rstrip(".") if token % 1 else str(int(token))
    s = str(token)
    if s and not any(ch.isspace() or ch in "\"'`" for ch in s):
        return s
    for q in "\"'`":
        if q not in s:
            return f"{q}{s}{q}"
    return '"' + s.replace('"', "'") + '"'


# Chunks that hold only raw data lines (base64 state of a plug-in or a format).
RAW_CHUNKS = {"RENDER_CFG", "VST", "AU", "DX", "CLAP", "LV2", "JS_SER",
              "RECORD_CFG", "APPLY_CFG", "DUMMY_CFG", "SPECTRAL_CONFIG"}


def _is_raw(text: str, chunk: str) -> bool:
    if chunk in RAW_CHUNKS:
        return True
    # A KEY line starts with an upper-case word, e.g. "VOLPAN 1 0".
    first = text.split(None, 1)[0]
    return not (first[:1].isupper() and first.replace("_", "").isalnum()
                and first.upper() == first)


def parse(text: str) -> Chunk:
    """Parse .rpp text and return the root chunk (REAPER_PROJECT)."""
    stack: list[Chunk] = []
    root: Chunk | None = None
    for number, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if not s:
            continue
        if s.startswith("<"):
            tokens = tokenize(s[1:])
            chunk = Chunk(tokens[0] if tokens else "", tokens[1:])
            if stack:
                stack[-1].children.append(chunk)
            elif root is None:
                root = chunk
            else:
                raise ValueError(f"line {number}: a second root chunk")
            stack.append(chunk)
        elif s == ">":
            if not stack:
                raise ValueError(f"line {number}: '>' with no open chunk")
            stack.pop()
        elif not stack:
            raise ValueError(f"line {number}: text outside the root chunk")
        elif _is_raw(s, stack[-1].name):
            stack[-1].children.append(s)
        else:
            stack[-1].children.append(tokenize(s))
    if root is None:
        raise ValueError("the text has no chunk")
    if stack:
        raise ValueError(f"chunk <{stack[-1].name} has no closing '>'")
    return root


def serialize(chunk: Chunk, indent: int = 0) -> str:
    """Return the .rpp text of a chunk, with two spaces for each level."""
    pad = "  " * indent
    out = [pad + "<" + " ".join([chunk.name] + [quote(p) for p in chunk.params])]
    for child in chunk.children:
        if isinstance(child, Chunk):
            out.append(serialize(child, indent + 1).rstrip("\n"))
        elif isinstance(child, str):
            out.append(pad + "  " + child)
        else:
            out.append(pad + "  " + " ".join(quote(t) for t in child))
    out.append(pad + ">")
    return "\n".join(out) + "\n"


def _num(v: list[str] | None, i: int, default: float = 0.0) -> float:
    try:
        return float(v[i]) if v and len(v) > i else default
    except ValueError:
        return default


def _markers(root: Chunk) -> tuple[list[dict], list[dict]]:
    """Return (markers, regions). A region is two MARKER lines with one index."""
    markers, regions, open_regions = [], [], {}
    for m in root.lines("MARKER"):
        idx, pos = int(_num(m, 0)), _num(m, 1)
        name = m[2] if len(m) > 2 else ""
        flags = int(_num(m, 3))
        if not flags & 1:
            markers.append({"index": idx, "position": pos, "name": name})
        elif idx in open_regions:
            region = open_regions.pop(idx)
            region["end"] = pos
            regions.append(region)
        else:
            open_regions[idx] = {"index": idx, "start": pos, "name": name}
    return markers, regions


def _item(item: Chunk) -> dict:
    src = next((c for c in item.chunks("SOURCE")), None)
    path = None
    while src is not None and path is None:
        f = src.get("FILE")
        path = f[0] if f else None
        src = next(iter(src.chunks("SOURCE")), None)  # a SECTION wraps a source
    vp = item.get("VOLPAN")
    sources = item.chunks("SOURCE")
    return {
        "name": (item.get("NAME") or [""])[0],
        "position": _num(item.get("POSITION"), 0),
        "length": _num(item.get("LENGTH"), 0),
        "offset": _num(item.get("SOFFS"), 0),
        "volume": _num(vp, 0, 1.0) * _num(vp, 2, 1.0),
        "pan": _num(vp, 1),
        "source_type": sources[0].params[0] if sources and sources[0].params else None,
        "file": path,
    }


def summary(root: Chunk) -> dict:
    """Return the tracks, items, markers and render settings as plain data."""
    if root.name != "REAPER_PROJECT":
        raise ValueError(f"the root chunk is <{root.name}, not <REAPER_PROJECT")
    tempo, srate = root.get("TEMPO"), root.get("SAMPLERATE")
    fmt, rng = root.get("RENDER_FMT"), root.get("RENDER_RANGE")
    cfg = root.chunks("RENDER_CFG")
    markers, regions = _markers(root)
    tracks = []
    for t in root.chunks("TRACK"):
        vp, ms = t.get("VOLPAN"), t.get("MUTESOLO")
        tracks.append({
            "name": (t.get("NAME") or [""])[0],
            "volume": _num(vp, 0, 1.0), "pan": _num(vp, 1),
            "mute": bool(_num(ms, 0)), "solo": bool(_num(ms, 1)),
            "items": [_item(i) for i in t.chunks("ITEM")],
        })
    return {
        "version": root.params[1] if len(root.params) > 1 else None,
        "tempo": _num(tempo, 0, 120.0),
        "time_signature": [int(_num(tempo, 1, 4)), int(_num(tempo, 2, 4))],
        "sample_rate": int(_num(srate, 0)) or None,
        "render": {
            "file": (root.get("RENDER_FILE") or [""])[0],
            "pattern": (root.get("RENDER_PATTERN") or [""])[0],
            "channels": int(_num(fmt, 1, 2)),
            "sample_rate": int(_num(fmt, 2)),
            "bounds": int(_num(rng, 0, 1)),
            "start": _num(rng, 1), "end": _num(rng, 2),
            "cfg": "".join(cfg[0].raw()) if cfg else None,
            "format": describe_cfg("".join(cfg[0].raw())) if cfg else None,
        },
        "markers": markers,
        "regions": regions,
        "tracks": tracks,
    }


def describe_cfg(b64: str) -> str | None:
    """Return the format name of a RENDER_CFG, for example 'wav 24-bit'."""
    try:
        data = base64.b64decode(b64)
    except ValueError:
        return None
    if len(data) < 4:
        return None
    fourcc = data[:4][::-1].decode("latin-1")
    if fourcc == "wave" and len(data) > 4:
        return f"wav {data[4]}-bit"
    return fourcc.strip()


def wav_length(path: str) -> float:
    """Return the length of a WAV file in seconds.

    The function reads the RIFF chunks itself. Thus it reads each WAV format
    (PCM, 32-bit float, WAVE_FORMAT_EXTENSIBLE), not only the PCM files that
    the wave module can open.
    """
    with open(path, "rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != b"RIFF" or head[8:12] != b"WAVE":
            raise ValueError(f"{path}: this is not a RIFF WAVE file; give 'length'")
        rate = align = size = None
        while True:
            chunk = f.read(8)
            if len(chunk) < 8:
                break
            cid, csize = chunk[:4], struct.unpack("<I", chunk[4:])[0]
            if cid == b"fmt ":
                fmt = f.read(csize)
                if len(fmt) < 14:
                    break
                rate = struct.unpack("<I", fmt[4:8])[0]
                align = struct.unpack("<H", fmt[12:14])[0]
                f.seek(csize % 2, 1)
            elif cid == b"data":
                size = csize
                break
            else:
                f.seek(csize + csize % 2, 1)
    if not rate or not align or size is None:
        raise ValueError(f"{path}: the WAV file has no fmt or data chunk; give 'length'")
    return size // align / rate


def _guid() -> str:
    return "{" + str(uuid.uuid4()).upper() + "}"


def _build_item(spec: dict, base: str) -> Chunk:
    path = spec["file"]
    full = path if os.path.isabs(path) else os.path.join(base, path)
    ext = os.path.splitext(path)[1].lower()
    if ext not in SOURCE_TYPES:
        raise ValueError(f"{path}: the extension {ext!r} is not a known audio type")
    offset = float(spec.get("offset", 0.0))
    length = spec.get("length")
    if length is None:
        if not ext == ".wav":
            raise ValueError(f"{path}: give 'length', only a WAV length can be read")
        length = wav_length(full) - offset
    item = Chunk("ITEM", children=[
        ["POSITION", float(spec.get("position", 0.0))],
        ["SNAPOFFS", 0],
        ["LENGTH", float(length)],
        ["LOOP", 0],
        ["ALLTAKES", 0],
        ["FADEIN", 1, float(spec.get("fade_in", 0.0)), 0, 1, 0, 0, 0],
        ["FADEOUT", 1, float(spec.get("fade_out", 0.0)), 0, 1, 0, 0, 0],
        ["MUTE", int(bool(spec.get("mute", False))), 0],
        ["IGUID", _guid()],
        ["NAME", spec.get("name", os.path.basename(path))],
        ["VOLPAN", float(spec.get("volume", 1.0)), float(spec.get("pan", 0.0)), 1, -1],
        ["SOFFS", offset],
        ["PLAYRATE", 1, 1, 0, -1, 0, 0.0025],
        ["CHANMODE", 0],
        ["GUID", _guid()],
        Chunk("SOURCE", [SOURCE_TYPES[ext]], [["FILE", path]]),
    ])
    return item


def _build_track(spec: dict, base: str) -> Chunk:
    track = Chunk("TRACK", [_guid()], [
        ["NAME", spec.get("name", "")],
        ["VOLPAN", float(spec.get("volume", 1.0)), float(spec.get("pan", 0.0)), -1, -1, 1],
        ["MUTESOLO", int(bool(spec.get("mute"))), int(bool(spec.get("solo"))), 0],
        ["NCHAN", int(spec.get("channels", 2))],
        ["MAINSEND", 1, 0],
    ])
    track.children += [_build_item(i, base) for i in spec.get("items", [])]
    return track


def _render_lines(r: dict, srate: int) -> list:
    bounds = r.get("bounds", "project")
    if bounds not in RANGE_BOUNDS:
        raise ValueError(f"render.bounds must be one of {sorted(RANGE_BOUNDS)}")
    bits = int(r.get("bits", 24))
    cfg = r.get("cfg") or WAV_CFG.get(bits)
    if cfg is None:
        raise ValueError(f"render.bits must be one of {sorted(WAV_CFG)}, or give render.cfg")
    return [
        ["RENDER_FILE", r.get("file", "")],
        ["RENDER_PATTERN", r.get("pattern", "")],
        ["RENDER_FMT", 0, int(r.get("channels", 2)), int(r.get("sample_rate", srate))],
        ["RENDER_1X", 0],
        ["RENDER_RANGE", RANGE_BOUNDS[bounds], float(r.get("start", 0.0)),
         float(r.get("end", 0.0)), 18, 1000],
        ["RENDER_RESAMPLE", 3, 0, 1],
        ["RENDER_ADDTOPROJ", 0],
        ["RENDER_STEMS", 0],
        ["RENDER_DITHER", 0],
        Chunk("RENDER_CFG", children=[cfg]),
    ]


def _marker_lines(spec: dict) -> list:
    out, idx = [], 1
    for m in spec.get("markers", []):
        out.append(["MARKER", idx, float(m["position"]), m.get("name", ""), 0, 0])
        idx += 1
    for r in spec.get("regions", []):
        if float(r["end"]) <= float(r["start"]):
            raise ValueError(f"region {r.get('name', '')!r}: end must be after start")
        out.append(["MARKER", idx, float(r["start"]), r.get("name", ""), 1, 0])
        out.append(["MARKER", idx, float(r["end"]), "", 1])
        idx += 1
    return out


def build(spec: dict, base: str = ".") -> Chunk:
    """Return a new REAPER_PROJECT chunk from a spec.

    base is the folder for relative audio paths (to read WAV lengths).
    REAPER resolves a relative FILE path from the folder of the .rpp file.
    """
    srate = int(spec.get("sample_rate", 48000))
    ts = spec.get("time_signature", [4, 4])
    root = Chunk("REAPER_PROJECT", [0.1, spec.get("version", "7.0/linux-x86_64"), 0], [
        ["RIPPLE", 0],
        ["TEMPO", float(spec.get("tempo", 120)), int(ts[0]), int(ts[1])],
        ["PLAYRATE", 1, 0, 0.25, 4],
        ["SAMPLERATE", srate, 1, 0],
    ])
    root.children += _render_lines(spec.get("render", {}), srate)
    root.children += _marker_lines(spec)
    root.children += [_build_track(t, base) for t in spec.get("tracks", [])]
    return root
