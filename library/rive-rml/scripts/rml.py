#!/usr/bin/env python3
"""Write a Rive CLI project (rive.yaml and scene.rml) from a JSON spec, and check the structure of RML files.

RML is the XML text form of a Rive file (rive.app/docs/runtimes/advanced-topic/rml). The Rive
CLI compiles the .rml files of a project to a .riv file. This script does not compile. Use
rive_build.py for that.

Usage:
    rml.py write spec.json out/logo           write out/logo/rive.yaml and out/logo/scene.rml
    rml.py write spec.json out/logo --force   replace the two files when they exist
    rml.py check out/logo                     check each .rml file of a project folder
    rml.py check scene.rml other.rml          check files as one document

The check reads XML only. It finds a missing root, a Backboard in a fragment, an id that
repeats, a reference to an id that does not exist, a bad color, and a state machine that
has no entry state. It does not know the property names of each Rive type. Only
`rive <dir> --verify` and `rive schema <Type>` know them.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

# Property keys from rive-runtime include/rive/generated (NodeBase, TransformComponentBase,
# WorldTransformComponentBase, ParametricPathBase). RML also takes property="<name>".
SHAPE_KEYS = {"x": 13, "y": 14, "rotation": 15, "scaleX": 16, "scaleY": 17, "opacity": 18}
PATH_KEYS = {"width": 20, "height": 21}
PATH_TYPES = {"rectangle": "Rectangle", "ellipse": "Ellipse", "triangle": "Triangle"}
LOOPS = ("oneShot", "loop", "pingPong")
EASES = ("linear", "hold")
INPUT_TYPES = {"number": "StateMachineNumber", "boolean": "StateMachineBool", "trigger": "StateMachineTrigger"}
NUMBER_OPS = ("equal", "notEqual", "lessThanOrEqual", "greaterThanOrEqual", "lessThan", "greaterThan")
ID_RE = re.compile(r"^\d+:\d+$")
COLOR_RE = re.compile(r"^[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$")
STATE_TAGS = {"AnimationState", "AnyState", "EntryState", "ExitState", "BlendStateDirect", "BlendState1D"}
INPUT_TAGS = set(INPUT_TYPES.values())


class SpecError(ValueError):
    """The JSON spec is not correct."""


def color(value: Any, where: str) -> str:
    """Return an RML color: ARGB hex with no '#'. Six digits get the alpha FF."""
    text = str(value).lstrip("#")
    if not COLOR_RE.match(text):
        raise SpecError(f"{where}: {value!r} is not a color (use RRGGBB or AARRGGBB hex)")
    return ("FF" + text if len(text) == 6 else text).upper()


def num(value: Any) -> str:
    """Write a number with no trailing '.0'."""
    f = float(value)
    return str(int(f)) if f.is_integer() else repr(round(f, 7))


class Ids:
    """Give each element an id of the form 0:N."""

    def __init__(self) -> None:
        self.next = 1

    def new(self) -> str:
        self.next += 1
        return f"0:{self.next}"


def paint(parent: ET.Element, tag: str, value: Any, where: str, name: str = "", **attrs: str) -> None:
    node = ET.SubElement(parent, tag, {**attrs, "name": name or tag})
    ET.SubElement(node, "SolidColor", {"colorValue": color(value, where), "name": "Color"})


def add_shape(board: ET.Element, shape: dict[str, Any], ids: Ids, index: dict[str, dict[str, str]]) -> None:
    name = str(shape.get("name") or "")
    kind = str(shape.get("type", "rectangle"))
    if not name or name in index:
        raise SpecError(f"each shape needs a name that is unique (shape {name!r})")
    if kind not in PATH_TYPES:
        raise SpecError(f"shape {name}: type must be one of {', '.join(PATH_TYPES)}")
    shape_id, path_id = ids.new(), ids.new()
    attrs = {"x": num(shape.get("x", 0)), "y": num(shape.get("y", 0))}
    if "rotation" in shape:
        attrs["rotation"] = num(math.radians(float(shape["rotation"])))
    for key in ("scaleX", "scaleY", "opacity"):
        if key in shape:
            attrs[key] = num(shape[key])
    node = ET.SubElement(board, "Shape", {**attrs, "name": name, "id": shape_id})
    path = {"width": num(shape.get("width", 100)), "height": num(shape.get("height", 100))}
    path.update(originX="0.5", originY="0.5")
    if kind == "rectangle" and "cornerRadius" in shape:
        path["cornerRadiusTL"] = num(shape["cornerRadius"])
    ET.SubElement(node, PATH_TYPES[kind], {**path, "name": "Path", "id": path_id})
    if shape.get("fill") is not None:
        paint(node, "Fill", shape["fill"], f"shape {name} fill")
    stroke = shape.get("stroke")
    if stroke:
        paint(node, "Stroke", stroke.get("color", "FFFFFFFF"), f"shape {name} stroke",
              thickness=num(stroke.get("thickness", 1)))
    index[name] = {"shape": shape_id, "path": path_id}


def key_value(prop: str, value: Any) -> str:
    return num(math.radians(float(value))) if prop == "rotation" else num(value)


def add_track(anim: ET.Element, track: dict[str, Any], index: dict[str, dict[str, str]], where: str) -> int:
    """Add one keyed property. Return the last frame."""
    shape, prop = str(track.get("shape", "")), str(track.get("property", ""))
    if shape not in index:
        raise SpecError(f"{where}: no shape named {shape!r}")
    if prop in SHAPE_KEYS:
        target, key = index[shape]["shape"], SHAPE_KEYS[prop]
    elif prop in PATH_KEYS:
        target, key = index[shape]["path"], PATH_KEYS[prop]
    else:
        raise SpecError(f"{where}: property must be one of {', '.join([*SHAPE_KEYS, *PATH_KEYS])}")
    frames = sorted(track.get("frames") or [], key=lambda f: float(f.get("frame", 0)))
    if not frames:
        raise SpecError(f"{where}: {shape}.{prop} has no frames")
    obj = ET.SubElement(anim, "KeyedObject", {"objectId": target})
    keyed = ET.SubElement(obj, "KeyedProperty", {"propertyKey": str(key)})
    for f in frames:
        ease = str(f.get("ease", "linear"))
        if ease not in EASES:
            raise SpecError(f"{where}: ease must be one of {', '.join(EASES)}")
        ET.SubElement(keyed, "KeyFrameDouble", {"value": key_value(prop, f["value"]),
                                                "interpolationType": ease, "frame": str(int(f.get("frame", 0)))})
    return int(frames[-1].get("frame", 0))


def add_animation(board: ET.Element, spec: dict[str, Any], ids: Ids, index: dict[str, dict[str, str]]) -> str:
    name = str(spec.get("name") or "")
    loop = str(spec.get("loop", "oneShot"))
    if loop not in LOOPS:
        raise SpecError(f"animation {name}: loop must be one of {', '.join(LOOPS)}")
    anim_id = ids.new()
    fps = int(spec.get("fps", 60))
    anim = ET.SubElement(board, "LinearAnimation", {"loopValue": loop, "fps": str(fps), "duration": "0",
                                                    "name": name, "id": anim_id})
    last = 0
    for track in spec.get("keys") or []:
        last = max(last, add_track(anim, track, index, f"animation {name}"))
    anim.set("duration", str(int(spec.get("duration", max(last, 1)))))
    return anim_id


def condition(parent: ET.Element, when: dict[str, Any], inputs: dict[str, tuple[str, str]], where: str) -> None:
    name = str(when.get("input", ""))
    if name not in inputs:
        raise SpecError(f"{where}: no input named {name!r}")
    input_id, kind = inputs[name]
    if kind == "trigger":
        ET.SubElement(parent, "TransitionTriggerCondition", {"inputId": input_id})
    elif kind == "boolean":
        op = "equal" if bool(when.get("value", True)) else "notEqual"
        ET.SubElement(parent, "TransitionBoolCondition", {"inputId": input_id, "opValue": op})
    else:
        op = str(when.get("op", "equal"))
        if op not in NUMBER_OPS:
            raise SpecError(f"{where}: op must be one of {', '.join(NUMBER_OPS)}")
        ET.SubElement(parent, "TransitionNumberCondition", {"inputId": input_id, "opValue": op,
                                                            "value": num(when.get("value", 0))})


def add_inputs(machine: ET.Element, spec: dict[str, Any], ids: Ids) -> dict[str, tuple[str, str]]:
    inputs: dict[str, tuple[str, str]] = {}
    for item in spec.get("inputs") or []:
        name, kind = str(item.get("name", "")), str(item.get("type", ""))
        if kind not in INPUT_TYPES or not name or name in inputs:
            raise SpecError(f"input {name!r}: needs a unique name and a type of {', '.join(INPUT_TYPES)}")
        attrs = {"name": name, "id": ids.new()}
        if kind == "number" and "value" in item:
            attrs["value"] = num(item["value"])
        if kind == "boolean" and "value" in item:
            attrs["value"] = "true" if item["value"] else "false"
        ET.SubElement(machine, INPUT_TYPES[kind], attrs)
        inputs[name] = (attrs["id"], kind)
    return inputs


def add_state_machine(board: ET.Element, spec: dict[str, Any], ids: Ids, anims: dict[str, str]) -> str:
    machine_id = ids.new()
    machine = ET.SubElement(board, "StateMachine", {"name": str(spec.get("name", "State Machine 1")), "id": machine_id})
    inputs = add_inputs(machine, spec, ids)
    layer = ET.SubElement(machine, "StateMachineLayer", {"name": "Layer 1", "id": ids.new()})
    states = {"any": ET.SubElement(layer, "AnyState", {"x": "0", "y": "-120"})}
    ET.SubElement(layer, "ExitState", {"x": "400", "y": "-120"})
    entry = ET.SubElement(layer, "EntryState", {"x": "0", "y": "0"})
    state_ids: dict[str, str] = {}
    for n, anim in enumerate(spec.get("states") or list(anims)):
        if anim not in anims:
            raise SpecError(f"state machine: no animation named {anim!r}")
        state_ids[anim] = ids.new()
        states[anim] = ET.SubElement(layer, "AnimationState", {"x": str(200 * (n + 1)), "y": "0",
                                                               "animationId": anims[anim], "id": state_ids[anim]})
    first = spec.get("entry") or next(iter(state_ids), None)
    if first is not None:
        if first not in state_ids:
            raise SpecError(f"state machine: entry {first!r} is not a state")
        ET.SubElement(entry, "StateTransition", {"stateToId": state_ids[first]})
    for t in spec.get("transitions") or []:
        src, dst = str(t.get("from", "")), str(t.get("to", ""))
        where = f"transition {src} -> {dst}"
        if src not in states or dst not in state_ids:
            raise SpecError(f"{where}: from must be a state or 'any', and to must be a state")
        attrs = {"stateToId": state_ids[dst]}
        if "duration" in t:
            attrs["duration"] = str(int(t["duration"]))
        node = ET.SubElement(states[src], "StateTransition", attrs)
        for when in t.get("when") or []:
            condition(node, when, inputs, where)
    return machine_id


def build_rml(spec: dict[str, Any]) -> ET.Element:
    """Return the <Rive> root element for the spec."""
    art = spec.get("artboard") or {}
    ids = Ids()
    root = ET.Element("Rive", {"version": "1", "kind": "fragment"})
    style_id, board_id = ids.new(), ids.new()
    board = ET.SubElement(root, "Artboard", {"styleId": style_id, "width": num(art.get("width", 500)),
                                             "height": num(art.get("height", 500)),
                                             "name": str(art.get("name", "Main")), "id": board_id})
    ET.SubElement(board, "LayoutComponentStyle", {"name": "Artboard Style", "id": style_id})
    if art.get("background") is not None:
        paint(board, "Fill", art["background"], "artboard background", name="Background")
    index: dict[str, dict[str, str]] = {}
    for shape in spec.get("shapes") or []:
        add_shape(board, shape, ids, index)
    anims: dict[str, str] = {}
    for anim in spec.get("animations") or []:
        if not anim.get("name") or anim["name"] in anims:
            raise SpecError(f"each animation needs a name that is unique ({anim.get('name')!r})")
        anims[anim["name"]] = add_animation(board, anim, ids, index)
    if spec.get("stateMachine") is not None:
        board.set("defaultStateMachineId", add_state_machine(board, spec["stateMachine"], ids, anims))
    return root


def rml_text(spec: dict[str, Any]) -> str:
    root = build_rml(spec)
    ET.indent(root, space="    ")
    return ET.tostring(root, encoding="unicode") + "\n"


def yaml_text(spec: dict[str, Any]) -> str:
    name = str(spec.get("name", "scene"))
    if not re.match(r"^[A-Za-z0-9_-]+$", name):
        raise SpecError(f"name {name!r}: use letters, digits, '-' and '_' only")
    board = str((spec.get("artboard") or {}).get("name", "Main"))
    return f"name: {name}\nmain: {json.dumps(board)}\n"


def write_project(spec: dict[str, Any], out: Path, force: bool = False) -> list[Path]:
    files = {out / "rive.yaml": yaml_text(spec), out / "scene.rml": rml_text(spec)}
    for path in files:
        if path.exists() and not force:
            raise SpecError(f"{path} exists (use --force to replace it)")
    out.mkdir(parents=True, exist_ok=True)
    for path, text in files.items():
        path.write_text(text, encoding="utf-8")
    return list(files)


# ---- check ----


def rml_files(paths: list[Path]) -> list[Path]:
    """Return the .rml files of the paths. A folder gives each .rml file in it, in path order."""
    found: list[Path] = []
    for path in paths:
        if path.is_dir():
            found.extend(sorted(p for p in path.rglob("*.rml")
                                if not any(part.startswith(".") for part in p.relative_to(path).parts)))
        else:
            found.append(path)
    return found


def check_root(root: ET.Element, where: str, errors: list[str], warnings: list[str]) -> None:
    if root.tag != "Rive":
        errors.append(f"{where}: the root element is <{root.tag}>, not <Rive>")
        return
    if root.get("version") != "1":
        warnings.append(f"{where}: version is {root.get('version')!r}; RML version 1 is the version that this check knows")
    kind = root.get("kind")
    if kind not in ("fragment", "bundle"):
        errors.append(f"{where}: kind must be \"fragment\" (a project file) or \"bundle\" (an Editor export)")
    if kind == "fragment" and root.find(".//Backboard") is not None:
        errors.append(f"{where}: a fragment must not have a <Backboard>; put its settings in rive.yaml")


def collect_ids(docs: list[tuple[str, ET.Element]], errors: list[str]) -> dict[str, ET.Element]:
    ids: dict[str, ET.Element] = {}
    for where, root in docs:
        for el in root.iter():
            value = el.get("id")
            if value is None:
                continue
            if not ID_RE.match(value):
                errors.append(f"{where}: <{el.tag}> id {value!r} is not two numbers with a colon (0:12)")
            elif value in ids:
                errors.append(f"{where}: id {value} is on <{ids[value].tag}> and on <{el.tag}>")
            else:
                ids[value] = el
    return ids


def check_refs(where: str, root: ET.Element, ids: dict[str, ET.Element], errors: list[str]) -> None:
    for el in root.iter():
        for attr, value in el.attrib.items():
            if attr == "id" or not attr.endswith("Id") or not ID_RE.match(value):
                continue
            if value not in ids:
                errors.append(f"{where}: <{el.tag} {attr}=\"{value}\"> points to no element")
        for attr in ("colorValue", "color"):
            value = el.get(attr)
            if value is not None and not COLOR_RE.match(value):
                errors.append(f"{where}: <{el.tag} {attr}=\"{value}\"> is not ARGB hex with no '#'")


def expect_tag(where: str, el: ET.Element, attr: str, tags: set[str], ids: dict[str, ET.Element],
               errors: list[str]) -> None:
    target = ids.get(el.get(attr, ""))
    if target is not None and target.tag not in tags:
        errors.append(f"{where}: <{el.tag} {attr}> points to <{target.tag}>, not to {' or '.join(sorted(tags))}")


def check_machines(where: str, root: ET.Element, ids: dict[str, ET.Element], errors: list[str],
                   warnings: list[str]) -> None:
    for board in root.iter("Artboard"):
        expect_tag(where, board, "defaultStateMachineId", {"StateMachine"}, ids, errors)
        if not board.get("width") or not board.get("height"):
            warnings.append(f"{where}: artboard {board.get('name', '')!r} has no width or height")
    for anim in root.iter("LinearAnimation"):
        duration = int(float(anim.get("duration", "60")))
        for key in anim.iter():
            if key.tag.startswith("KeyFrame") and int(float(key.get("frame", "0"))) > duration:
                warnings.append(f"{where}: animation {anim.get('name', '')!r} has a key after its duration {duration}")
    for machine in root.iter("StateMachine"):
        inputs = {el.get("id") for el in machine if el.tag in INPUT_TAGS}
        for layer in machine.iter("StateMachineLayer"):
            if layer.find("EntryState") is None:
                errors.append(f"{where}: layer {layer.get('name', '')!r} has no <EntryState>")
        for el in machine.iter():
            if el.tag == "AnimationState":
                expect_tag(where, el, "animationId", {"LinearAnimation"}, ids, errors)
            elif el.tag == "StateTransition":
                expect_tag(where, el, "stateToId", STATE_TAGS, ids, errors)
            elif el.tag in ("TransitionBoolCondition", "TransitionNumberCondition", "TransitionTriggerCondition"):
                if el.get("inputId") not in inputs:
                    errors.append(f"{where}: <{el.tag}> uses an input that is not in state machine {machine.get('name')!r}")


def check_project(dirs: list[Path]) -> list[str]:
    errors: list[str] = []
    for d in dirs:
        yaml = d / "rive.yaml"
        if not yaml.is_file():
            errors.append(f"{d}: no rive.yaml (the Rive CLI needs it, with a name: line)")
        elif not re.search(r"^name:\s*\S", yaml.read_text(encoding="utf-8"), re.M):
            errors.append(f"{yaml}: no name: line")
    return errors


def check(paths: list[Path]) -> dict[str, Any]:
    """Check the RML files of the paths as one document. Return the errors, the warnings and the counts."""
    errors = check_project([p for p in paths if p.is_dir()])
    warnings: list[str] = []
    docs: list[tuple[str, ET.Element]] = []
    files = rml_files(paths)
    if not files:
        errors.append("no .rml files")
    for path in files:
        try:
            docs.append((str(path), ET.parse(path).getroot()))
        except (ET.ParseError, OSError) as err:
            errors.append(f"{path}: {err}")
    for where, root in docs:
        check_root(root, where, errors, warnings)
    ids = collect_ids(docs, errors)
    for where, root in docs:
        check_refs(where, root, ids, errors)
        check_machines(where, root, ids, errors, warnings)
    counts: dict[str, int] = {}
    for _, root in docs:
        for tag in ("Artboard", "Shape", "LinearAnimation", "StateMachine", *sorted(INPUT_TAGS), "ViewModel"):
            counts[tag] = counts.get(tag, 0) + len(list(root.iter(tag)))
    return {"ok": not errors, "files": [str(p) for p in files], "counts": counts, "errors": errors, "warnings": warnings}


# ---- command line ----


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    w = sub.add_parser("write", help="write rive.yaml and scene.rml from a JSON spec")
    w.add_argument("spec", type=Path, help="the JSON spec ('-' reads stdin)")
    w.add_argument("out", type=Path, help="the project folder")
    w.add_argument("--force", action="store_true", help="replace rive.yaml and scene.rml when they exist")
    c = sub.add_parser("check", help="check the structure of .rml files or project folders")
    c.add_argument("paths", type=Path, nargs="+")
    args = parser.parse_args(argv)
    if args.command == "write":
        try:
            text = sys.stdin.read() if str(args.spec) == "-" else args.spec.read_text(encoding="utf-8")
            files = write_project(json.loads(text), args.out, args.force)
        except (OSError, ValueError) as err:
            print(f"error: {err}", file=sys.stderr)
            return 1
        report = check([args.out])
        print(json.dumps({"files": [str(f) for f in files], **report}, indent=2))
        return 0 if report["ok"] else 1
    report = check(args.paths)
    print(json.dumps(report, indent=2))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
