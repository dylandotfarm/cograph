"""Make nexrender job JSON that sets the Essential Graphics values of a MOGRT.

Two modes:

- "mogrt": template.src is the .mogrt. The predownload action
  @nexrender/action-mogrt extracts the .aep on the worker, and sets each value
  by its Essential Graphics name. It needs no layer names.
- "aep": template.src is an .aep that mogrt_extract.py extracted. Each value
  becomes a nexrender "data" asset or footage asset. definition.json does not
  hold layer names, so a map file gives the layer and the property of each
  parameter.

The job schema comes from the nexrender README and nexrender-types/job.js.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from mogrt import MogrtError, footage_type, list_params

MOGRT_ACTION = "@nexrender/action-mogrt"
ENCODE_ACTION = "@nexrender/action-encode"
COPY_ACTION = "@nexrender/action-copy"
# @nexrender/action-mogrt renders a new comp with this name.
MOGRT_COMP = "__mogrt__"


def _number(name: str, v: Any) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise MogrtError(f"{name}: the value must be a number, not {v!r}")
    return v


def _color(name: str, v: Any) -> list:
    if isinstance(v, str):
        m = re.fullmatch(r"#?([0-9a-fA-F]{6})", v)
        if not m:
            raise MogrtError(f"{name}: a color string must be #rrggbb, not {v!r}")
        h = m.group(1)
        v = [round(int(h[i:i + 2], 16) / 255, 4) for i in (0, 2, 4)]
    if not isinstance(v, list) or len(v) not in (3, 4):
        raise MogrtError(f"{name}: a color must be [r, g, b], [r, g, b, a] or #rrggbb")
    for c in v:
        if not 0 <= _number(name, c) <= 1:
            raise MogrtError(f"{name}: each color channel must be from 0 to 1, not {c!r}")
    return list(v) + [1] if len(v) == 3 else list(v)


def _pair(name: str, v: Any) -> list:
    if isinstance(v, dict) and "x" in v and "y" in v:
        v = [v["x"], v["y"]]
    if not isinstance(v, list) or len(v) not in (2, 3):
        raise MogrtError(f"{name}: the value must be [x, y], not {v!r}")
    return [_number(name, c) for c in v]


def _text(name: str, v: Any) -> Any:
    if isinstance(v, str):
        return v
    if isinstance(v, dict) and set(v) <= {"Text", "Size"} and v:
        if "Text" in v and not isinstance(v["Text"], str):
            raise MogrtError(f"{name}: Text must be a string")
        if "Size" in v:
            _number(name, v["Size"])
        return dict(v)
    raise MogrtError(f"{name}: a text value must be a string or {{\"Text\": ..., \"Size\": ...}}")


def _dropdown(p: dict, v: Any) -> int:
    options = p.get("options", [])
    if isinstance(v, str):
        if v not in options:
            raise MogrtError(f"{p['name']}: {v!r} is not an option. The options are {options}")
        return options.index(v) + 1
    if isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= len(options):
        raise MogrtError(f"{p['name']}: the value must be an option name or a number from 1 to {len(options)}")
    return v


def convert(p: dict, v: Any) -> Any:
    """Check a value against its parameter, and return it in the form that After Effects sets.

    For a media parameter, the value is the src of the new file. The caller
    makes the footage asset.
    """
    name, kind = p["name"], p["type"]
    if kind in ("text", "multiline-text"):
        return _text(name, v)
    if kind == "checkbox":
        if not isinstance(v, bool):
            raise MogrtError(f"{name}: a checkbox value must be true or false")
        return v
    if kind == "slider":
        _number(name, v)
        lo, hi = p.get("min"), p.get("max")
        if lo is not None and hi is not None and not lo <= v <= hi:
            raise MogrtError(f"{name}: {v} is outside the range {lo} to {hi}")
        return v
    if kind == "angle":
        return _number(name, v)
    if kind == "color":
        return _color(name, v)
    if kind == "point":
        return _pair(name, v)
    if kind == "scale":
        return [v, v] if isinstance(v, (int, float)) and not isinstance(v, bool) else _pair(name, v)
    if kind == "dropdown":
        return _dropdown(p, v)
    if kind == "media":
        if not isinstance(v, str) or not v:
            raise MogrtError(f"{name}: a media value must be the URI or path of a file")
        return v
    raise MogrtError(f"{name}: the skill cannot set a parameter of type {kind}")


def _index(params: list[dict], values: dict) -> dict[str, dict]:
    by_name: dict[str, dict] = {}
    for p in params:
        if p["type"] in ("group", "comment"):
            continue
        if p["name"] in by_name:
            raise MogrtError(f"two parameters have the name {p['name']!r}; rename one in After Effects")
        by_name[p["name"]] = p
    unknown = sorted(set(values) - set(by_name))
    if unknown:
        raise MogrtError(f"no parameter has the name {unknown}. The names are {sorted(by_name)}")
    return by_name


def _ref_name(p: dict, src: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", p["name"]).strip("-").lower() or "media"
    return f"$ref-{slug}{Path(src.split('?', 1)[0]).suffix.lower()}"


def _group_path(p: dict, by_group: dict[str, dict]) -> list[str]:
    path, group = [], p.get("group")
    while group is not None:
        path.insert(0, group)
        group = by_group.get(group, {}).get("group")
    return path


def mogrt_params(definition: dict, values: dict, locale: str = "en_US") -> tuple[dict, list[dict]]:
    """Return (params for @nexrender/action-mogrt, footage assets).

    A value in a group goes inside an object with the name of the group,
    because the action looks up each name inside its group.
    """
    params = list_params(definition, locale)
    by_name = _index(params, values)
    groups = {p["name"]: p for p in params if p["type"] == "group"}
    out: dict[str, Any] = {}
    assets = []
    for name, raw in values.items():
        p = by_name[name]
        if isinstance(raw, dict) and "expression" in raw:
            raise MogrtError(f"{name}: mogrt mode cannot set an expression; use aep mode")
        value = convert(p, raw)
        if p["type"] == "media":
            ref = _ref_name(p, value)
            assets.append({"type": footage_type(value), "src": value, "layerName": ref})
            value = ref
        node = out
        for g in _group_path(p, groups):
            node = node.setdefault(g, {})
        node[name] = value
    return out, assets


def _data_assets(p: dict, value: Any, target: dict) -> list[dict]:
    base = {k: target[k] for k in ("layerName", "layerIndex", "composition") if k in target}
    if p["type"] == "media":
        return [{"type": footage_type(value), "src": value, **base}]
    prop = target["property"]
    if isinstance(value, dict):
        out = []
        if "Text" in value:
            out.append({"type": "data", **base, "property": prop, "value": value["Text"]})
        if "Size" in value:
            out.append({"type": "data", **base, "property": f"{prop}.fontSize", "value": value["Size"]})
        return out
    return [{"type": "data", **base, "property": prop, "value": value}]


def aep_assets(definition: dict, values: dict, mapping: dict, locale: str = "en_US") -> list[dict]:
    """Return nexrender assets that set the values in an extracted .aep.

    mapping gives, for each parameter name, {"layerName" or "layerIndex",
    "property", and an optional "composition"}. A media parameter needs no
    "property".
    """
    by_name = _index(list_params(definition, locale), values)
    assets = []
    for name, raw in values.items():
        p = by_name[name]
        target = mapping.get(name)
        if not target or not ("layerName" in target or "layerIndex" in target):
            raise MogrtError(f"{name}: the map has no layerName or layerIndex for this parameter")
        if p["type"] != "media" and not target.get("property"):
            raise MogrtError(f"{name}: the map has no property for this parameter")
        if isinstance(raw, dict) and "expression" in raw:
            assets.append(_expression_asset(p, raw, target))
        else:
            assets.extend(_data_assets(p, convert(p, raw), target))
    return assets


def _expression_asset(p: dict, raw: dict, target: dict) -> dict:
    if p["type"] == "media" or not isinstance(raw["expression"], str):
        raise MogrtError(f"{p['name']}: an expression must be a string on a property that is not media")
    asset = {"type": "data", **{k: target[k] for k in ("layerName", "layerIndex", "composition") if k in target},
             "property": target["property"], "expression": raw["expression"]}
    if "value" in raw:
        asset["value"] = convert(p, raw["value"])
    return asset


def postrender(output: str | None, encode: bool, preset: str = "mp4") -> list[dict]:
    """Return postrender actions: encode with ffmpeg, then copy to output."""
    if not output:
        return []
    if not encode:
        return [{"module": COPY_ACTION, "output": output}]
    name = f"encoded{Path(output).suffix or '.' + preset}"
    return [{"module": ENCODE_ACTION, "preset": preset, "output": name},
            {"module": COPY_ACTION, "input": name, "output": output}]


def build_job(definition: dict, values: dict, *, mode: str, src: str, composition: str | None = None,
              mapping: dict | None = None, output: str | None = None, encode: bool = True,
              template_extra: dict | None = None, locale: str = "en_US") -> dict:
    """Return a complete nexrender job."""
    if definition.get("authorApp") != "aefx":
        raise MogrtError(f"authorApp is {definition.get('authorApp')!r}. nexrender renders only an "
                         "After Effects MOGRT ('aefx')")
    template = {"src": src, "composition": composition or MOGRT_COMP, **(template_extra or {})}
    job: dict[str, Any] = {"template": template, "assets": [], "actions": {}}
    if mode == "mogrt":
        if not src.split("?", 1)[0].lower().endswith(".mogrt"):
            raise MogrtError(f"{src}: in mogrt mode the src must end with .mogrt; "
                             "@nexrender/action-mogrt skips another extension")
        params, assets = mogrt_params(definition, values, locale)
        template["composition"] = MOGRT_COMP
        job["assets"] = assets
        job["actions"]["predownload"] = [{"module": MOGRT_ACTION, "params": params}]
    elif mode == "aep":
        if not composition:
            raise MogrtError("aep mode needs the name of the composition")
        job["assets"] = aep_assets(definition, values, mapping or {}, locale)
    else:
        raise MogrtError(f"unknown mode {mode!r}; use mogrt or aep")
    job["actions"]["postrender"] = postrender(output, encode)
    return job


def validate(job: dict) -> list[str]:
    """Return the problems that nexrender-types validate() reports for a job (without uid and state)."""
    errors = []
    t = job.get("template") or {}
    if not t.get("src"):
        errors.append("job must have template.src defined")
    if not t.get("composition"):
        errors.append("job must have template.composition defined")
    for a in job.get("assets", []):
        kind = a.get("type")
        has_layer = "layerName" in a or "layerIndex" in a
        if kind in ("image", "audio", "video"):
            if not a.get("src") or not has_layer:
                errors.append(f"footage asset needs src and layerName or layerIndex: {a}")
        elif kind == "data":
            if not has_layer or not a.get("property") or ("value" not in a and not a.get("expression")):
                errors.append(f"data asset needs a layer, property, and value or expression: {a}")
        elif kind not in ("script", "static"):
            errors.append(f"unknown job asset type: {kind}")
    for stage in ("predownload", "postdownload", "prerender", "postrender"):
        for action in (job.get("actions") or {}).get(stage, []):
            if not action.get("module"):
                errors.append(f"{stage} action has no module")
    return errors
