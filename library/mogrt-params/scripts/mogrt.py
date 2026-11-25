"""Read a Motion Graphics template (.mogrt) and make nexrender jobs from it.

A .mogrt is a ZIP file. An After Effects MOGRT holds:

- definition.json: the Essential Graphics controls ("clientControls") and the
  composition data ("sourceInfoLocalized").
- project.aegraphic: a second ZIP file with the .aep project and its footage.
- thumb.png (and sometimes thumb.mp4).

A Premiere Pro MOGRT holds project.prgraphic. This module reads its controls,
but cannot extract a project from it: nexrender renders only an .aep.

The field names come from MOGRTs that After Effects writes and from the source
of @nexrender/action-mogrt (https://github.com/inlife/nexrender).
"""

from __future__ import annotations

import io
import json
import posixpath
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any

# Premiere ticks for each second. framerate.ticksperframe uses this unit.
TICKS_PER_SECOND = 254016000000

# clientControls[].type -> the name that this skill uses.
CONTROL_TYPES = {
    1: "checkbox",
    2: "slider",
    3: "angle",
    4: "color",
    5: "point",
    6: "text",
    7: "multiline-text",
    8: "comment",
    9: "scale",
    10: "group",
    13: "dropdown",
    14: "media",
}

VIDEO_EXT = {".mov", ".mp4", ".m4v", ".avi", ".mxf", ".webm", ".mkv"}
AUDIO_EXT = {".wav", ".mp3", ".aif", ".aiff", ".m4a", ".aac", ".flac"}


class MogrtError(Exception):
    """The file is not a MOGRT that this skill can use, or a value is wrong."""


def localized(value: Any, locale: str = "en_US") -> Any:
    """Return the string of a {"strDB": [...]} object for the locale.

    If the locale is not there, return the first string. Return other values
    as they are.
    """
    if not isinstance(value, dict) or "strDB" not in value:
        return value
    entries = value["strDB"]
    if not entries:
        return ""
    for entry in entries:
        if entry.get("localeString") == locale:
            return entry.get("str", "")
    return entries[0].get("str", "")


def read_definition(path: str | Path) -> dict:
    """Return the parsed definition.json of a .mogrt file."""
    try:
        with zipfile.ZipFile(path) as z:
            try:
                raw = z.read("definition.json")
            except KeyError:
                raise MogrtError(f"{path}: the file has no definition.json") from None
    except zipfile.BadZipFile:
        raise MogrtError(f"{path}: the file is not a ZIP file, so it is not a .mogrt") from None
    except OSError as e:
        raise MogrtError(f"{path}: cannot read the file: {e.strerror or e}") from None
    try:
        definition = json.loads(raw.decode("utf-8-sig"))
    except ValueError as e:
        raise MogrtError(f"{path}: definition.json is not valid JSON: {e}") from None
    if not isinstance(definition, dict):
        raise MogrtError(f"{path}: definition.json is not a JSON object")
    return definition


def source_info(definition: dict, locale: str = "en_US") -> dict:
    """Return the sourceInfoLocalized entry for the locale, or the first entry."""
    infos = definition.get("sourceInfoLocalized") or {}
    if locale in infos:
        return infos[locale]
    return next(iter(infos.values()), {})


def _control(c: dict, locale: str) -> dict:
    code = c.get("type")
    kind = CONTROL_TYPES.get(code, f"unknown-{code}")
    p: dict[str, Any] = {"name": localized(c.get("uiName"), locale), "type": kind,
                         "typeCode": code, "id": c.get("id")}
    value = c.get("value")
    if kind in ("text", "multiline-text"):
        p["default"] = localized(value, locale)
        font = c.get("fonteditinfo")
        if font:
            p["font"] = {"name": font.get("fontEditValue"), "size": font.get("fontSizeEditValue"),
                         "fontEditable": font.get("capPropFontEdit", False),
                         "sizeEditable": font.get("capPropFontSizeEdit", False)}
    elif kind == "slider":
        p.update(default=value, min=c.get("min"), max=c.get("max"))
    elif kind == "dropdown":
        options = [localized(m, locale) for m in c.get("menucontent", [])]
        p.update(default=value, options=options)
        if isinstance(value, int) and 1 <= value <= len(options):
            p["defaultLabel"] = options[value - 1]
    elif kind == "point":
        p["default"] = [value.get("x"), value.get("y")] if isinstance(value, dict) else value
    elif kind == "scale":
        p.update(default=value, dimensions=c.get("dimensions"), linked=c.get("linked"))
    elif kind == "media":
        p.update(default=None, width=c.get("width"), height=c.get("height"),
                 thumbnail=c.get("thumbnail"))
    elif kind == "group":
        p["children"] = list(value or [])
    else:
        p["default"] = value
    p["canAnimate"] = c.get("canAnimate", False)
    return p


def list_params(definition: dict, locale: str = "en_US") -> list[dict]:
    """Return one record for each Essential Graphics control, in panel order.

    A control in a group gets "group": the name of the group. A group gets
    "children": the names of its controls.
    """
    params = [_control(c, locale) for c in definition.get("clientControls", [])]
    by_id = {p["id"]: p for p in params}
    for p in params:
        p.setdefault("group", None)
    for p in params:
        if p["type"] == "group":
            names = []
            for child_id in p["children"]:
                child = by_id.get(child_id)
                if child is not None:
                    child["group"] = p["name"]
                    names.append(child["name"])
            p["children"] = names
    return params


def describe(definition: dict, locale: str = "en_US") -> dict:
    """Return the template data and the parameters as one JSON object."""
    info = source_info(definition, locale)
    size = (info.get("framesize") or {}).get("size") or {}
    ticks = (info.get("framerate") or {}).get("ticksperframe")
    app = definition.get("authorApp")
    return {
        "name": localized(definition.get("capsuleNameLocalized"), locale) or definition.get("capsuleName"),
        "authorApp": app,
        "aeProject": app == "aefx",
        "composition": info.get("name"),
        "width": size.get("x"),
        "height": size.get("y"),
        "fps": round(TICKS_PER_SECOND / ticks, 3) if ticks else None,
        "apiVersion": definition.get("apiVersion"),
        "fonts": (definition.get("usedFontsLocalized") or {}).get(locale, []),
        "effects": definition.get("usedEffects", []),
        "params": list_params(definition, locale),
    }


def _safe_member(name: str) -> PurePosixPath:
    p = PurePosixPath(name.replace("\\", "/"))
    if p.is_absolute() or ".." in p.parts or (p.parts and p.parts[0].endswith(":")):
        raise MogrtError(f"the ZIP entry {name!r} points outside the folder; stop")
    return p


def extract_project(mogrt: str | Path, dest: str | Path) -> dict:
    """Extract the project of an After Effects MOGRT into dest.

    Return {"aep": path, "composition": name, "files": [paths]}.
    """
    definition = read_definition(mogrt)
    if definition.get("authorApp") != "aefx":
        raise MogrtError(f"{mogrt}: authorApp is {definition.get('authorApp')!r}, not 'aefx'. "
                         "Only an After Effects MOGRT holds an .aep project")
    with zipfile.ZipFile(mogrt) as outer:
        try:
            inner_bytes = outer.read("project.aegraphic")
        except KeyError:
            raise MogrtError(f"{mogrt}: the file has no project.aegraphic") from None
    dest = Path(dest)
    try:
        inner = zipfile.ZipFile(io.BytesIO(inner_bytes))
    except zipfile.BadZipFile:
        raise MogrtError(f"{mogrt}: project.aegraphic is not a ZIP file") from None
    files = []
    with inner:
        # Check each entry before the first write. Thus a bad entry stops
        # the extraction before the script writes a file.
        members = [(m, _safe_member(m.filename)) for m in inner.infolist()]
        for member, rel in members:
            if member.is_dir():
                continue
            target = dest.joinpath(*rel.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(inner.read(member))
            files.append(str(target))
    aeps = [f for f in files if f.lower().endswith(".aep")]
    if not aeps:
        raise MogrtError(f"{mogrt}: project.aegraphic has no .aep file")
    return {"aep": aeps[0], "composition": source_info(definition).get("name"), "files": files}


def footage_type(src: str) -> str:
    """Return the nexrender footage type (image, video or audio) for a file name."""
    ext = posixpath.splitext(src.split("?", 1)[0])[1].lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext in AUDIO_EXT:
        return "audio"
    return "image"
