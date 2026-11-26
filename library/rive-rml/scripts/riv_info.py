#!/usr/bin/env python3
"""List the artboards, animations, state machines, inputs and view models of a .riv file.

The script reads the binary runtime format that rive.app/docs/runtimes/advanced-topic/format
describes. It needs no Rive runtime and no WASM. The type keys and the backing type of each
property come from riv_core_keys.json (gen_core_keys.py writes it from rive-runtime).

Usage:
    riv_info.py scene.riv                 JSON on stdout
    riv_info.py scene.riv --objects       also give the count of each object type

The script returns 1 when the file is not a .riv file. When it cannot read past an object, it
stops there, keeps what it read, and adds the problem to "problems".
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

KEYS_PATH = Path(__file__).with_name("riv_core_keys.json")
TOC_FIELDS = {0: "uint", 1: "string", 2: "float", 3: "color"}
LOOPS = {0: "oneShot", 1: "loop", 2: "pingPong"}
INPUT_KINDS = {"StateMachineNumber": "number", "StateMachineBool": "boolean", "StateMachineTrigger": "trigger"}


class RivError(Exception):
    """The data is not a .riv file that this reader can read."""


@dataclass
class Reader:
    data: bytes
    pos: int = 0

    def byte(self) -> int:
        if self.pos >= len(self.data):
            raise RivError(f"the file ends at byte {self.pos}")
        value = self.data[self.pos]
        self.pos += 1
        return value

    def varuint(self) -> int:
        result = shift = 0
        while True:
            b = self.byte()
            result |= (b & 0x7F) << shift
            if not b & 0x80:
                return result
            shift += 7

    def take(self, size: int) -> bytes:
        if self.pos + size > len(self.data):
            raise RivError(f"the file ends inside a value at byte {self.pos}")
        chunk = self.data[self.pos : self.pos + size]
        self.pos += size
        return chunk

    def done(self) -> bool:
        return self.pos >= len(self.data)


@dataclass
class CoreKeys:
    types: dict[int, str]
    parents: dict[str, str]
    fields: dict[int, tuple[str, str]]

    def is_a(self, type_name: str, base: str) -> bool:
        name = type_name
        while name:
            if name == base:
                return True
            name = self.parents.get(name, "")
        return False


def load_keys(path: Path = KEYS_PATH) -> CoreKeys:
    raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    types = {int(k): str(v["name"]) for k, v in raw["types"].items()}
    parents = {str(v["name"]): str(v["parent"]) for v in raw["types"].values()}
    fields = {int(k): (str(v["name"]), str(v["field"])) for k, v in raw["properties"].items()}
    return CoreKeys(types, parents, fields)


def read_header(r: Reader) -> tuple[dict[str, int], dict[int, str]]:
    if r.take(4) != b"RIVE":
        raise RivError('the file does not start with "RIVE"')
    header = {"major": r.varuint(), "minor": r.varuint(), "fileId": r.varuint()}
    keys: list[int] = []
    while (key := r.varuint()) != 0:
        keys.append(key)
    toc: dict[int, str] = {}
    bits, current = 8, 0
    for key in keys:
        if bits == 8:
            current = struct.unpack("<I", r.take(4))[0]
            bits = 0
        toc[key] = TOC_FIELDS[(current >> bits) & 3]
        bits += 2
    return header, toc


def read_value(r: Reader, kind: str) -> Any:
    if kind == "string":
        raw = r.take(r.varuint())
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            return raw.hex()
    if kind == "float":
        return round(struct.unpack("<f", r.take(4))[0], 6)
    if kind == "color":
        return f"{struct.unpack('<I', r.take(4))[0]:08X}"
    if kind == "bool":
        return r.byte() == 1
    value = r.varuint()
    if kind == "int":
        return (value >> 1) ^ -(value & 1)
    return value


@dataclass
class RivObject:
    type_key: int
    type_name: str
    props: dict[str, Any] = field(default_factory=dict)


def read_objects(r: Reader, keys: CoreKeys, toc: dict[int, str], problems: list[str]) -> list[RivObject]:
    objects: list[RivObject] = []
    while not r.done():
        start = r.pos
        try:
            type_key = r.varuint()
            obj = RivObject(type_key, keys.types.get(type_key, f"Unknown{type_key}"))
            while (prop := r.varuint()) != 0:
                # A known property uses its own type, as in the C++ runtime. The ToC covers the rest.
                name, kind = keys.fields.get(prop, (f"p{prop}", toc.get(prop, "")))
                if not kind:
                    raise RivError(f"property key {prop} of {obj.type_name} has no known type")
                obj.props[name] = read_value(r, kind)
        except RivError as err:
            problems.append(f"stopped at byte {start}: {err}")
            break
        objects.append(obj)
    return objects


def _input(obj: RivObject) -> dict[str, Any]:
    entry: dict[str, Any] = {"name": obj.props.get("name", ""), "type": INPUT_KINDS.get(obj.type_name, obj.type_name)}
    if "value" in obj.props:
        entry["value"] = obj.props["value"]
    elif obj.type_name == "StateMachineBool":
        entry["value"] = False
    elif obj.type_name == "StateMachineNumber":
        entry["value"] = 0.0
    return entry


def _animation(obj: RivObject) -> dict[str, Any]:
    p = obj.props
    return {
        "name": p.get("name", ""),
        "fps": p.get("fps", 60),
        "duration": p.get("duration", 60),
        "speed": p.get("speed", 1.0),
        "loop": LOOPS.get(int(p.get("loopValue", 0)), p.get("loopValue")),
    }


def _artboard(obj: RivObject) -> dict[str, Any]:
    return {
        "name": obj.props.get("name", ""),
        "width": obj.props.get("width", 0.0),
        "height": obj.props.get("height", 0.0),
        "animations": [],
        "stateMachines": [],
        "objects": {},
    }


def summarize(objects: list[RivObject], keys: CoreKeys) -> dict[str, Any]:
    """Group the flat object list the way the runtime does: each object belongs to the last parent read."""
    out: dict[str, Any] = {"artboards": [], "viewModels": [], "assets": []}
    board: dict[str, Any] | None = None
    machine: dict[str, Any] | None = None
    model: dict[str, Any] | None = None
    for obj in objects:
        name = obj.type_name
        if name == "Artboard":
            board, machine = _artboard(obj), None
            out["artboards"].append(board)
        elif name == "ViewModel":
            model = {"name": obj.props.get("name", ""), "properties": []}
            out["viewModels"].append(model)
        elif keys.is_a(name, "ViewModelProperty") and model is not None:
            kind = name.removeprefix("ViewModelProperty") or "Property"
            model["properties"].append({"name": obj.props.get("name", ""), "type": kind[0].lower() + kind[1:]})
        elif keys.is_a(name, "FileAsset"):
            out["assets"].append({"name": obj.props.get("name", ""), "type": name})
        if board is None:
            continue
        board["objects"][name] = board["objects"].get(name, 0) + 1
        if name == "LinearAnimation":
            board["animations"].append(_animation(obj))
        elif name == "StateMachine":
            machine = {"name": obj.props.get("name", ""), "inputs": [], "layers": []}
            board["stateMachines"].append(machine)
        elif machine is not None and keys.is_a(name, "StateMachineInput"):
            machine["inputs"].append(_input(obj))
        elif machine is not None and name == "StateMachineLayer":
            machine["layers"].append(obj.props.get("name", ""))
    return out


def read_riv(data: bytes, keys: CoreKeys | None = None, with_objects: bool = False) -> dict[str, Any]:
    """Return a JSON-ready summary of the .riv data."""
    keys = keys or load_keys()
    r = Reader(data)
    header, toc = read_header(r)
    problems: list[str] = []
    objects = read_objects(r, keys, toc, problems)
    result: dict[str, Any] = {"version": f"{header['major']}.{header['minor']}", "fileId": header["fileId"]}
    result.update(summarize(objects, keys))
    if not with_objects:
        for board in result["artboards"]:
            board.pop("objects")
    result["problems"] = problems
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("riv", type=Path, help="the .riv file")
    parser.add_argument("--objects", action="store_true", help="give the count of each object type for each artboard")
    args = parser.parse_args(argv)
    try:
        info = read_riv(args.riv.read_bytes(), with_objects=args.objects)
    except (OSError, RivError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    json.dump(info, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
