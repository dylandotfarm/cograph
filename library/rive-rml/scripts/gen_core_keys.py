#!/usr/bin/env python3
"""Write riv_core_keys.json from a checkout of rive-app/rive-runtime.

riv_info.py needs two tables to read a .riv file:
- the type key of each core object (Artboard is 1, StateMachine is 53, ...);
- the backing type of each property key (name is a string, x is a float, ...).

A .riv file does not list the backing type of the baseline properties, so the
reader must know them. This script takes the tables from the generated C++
headers of the runtime: include/rive/generated/**/*_base.hpp and
include/rive/generated/core_registry.hpp.

Usage:
    git clone --depth 1 https://github.com/rive-app/rive-runtime /tmp/rive-runtime
    python gen_core_keys.py /tmp/rive-runtime --commit <sha> -o riv_core_keys.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

CLASS_RE = re.compile(r"\bclass\s+(\w+)Base\b")
TYPE_RE = re.compile(r"static const uint16_t typeKey\s*=\s*(\d+);")
PROP_RE = re.compile(r"static const uint16_t (\w+)PropertyKey\s*=\s*(\d+);")
CASE_RE = re.compile(r"case\s+(\w+)Base::\s*(\w+)PropertyKey\s*:")
RETURN_RE = re.compile(r"return\s+Core(\w+)Type::id;")

# How each C++ field type is written in the binary file.
FIELD_KIND = {
    "Uint": "uint",
    "Id": "uint",
    "Int": "int",
    "FractionalIndex": "uint",
    "String": "string",
    "Bytes": "string",
    "Double": "float",
    "Color": "color",
    "Bool": "bool",
}


def read_headers(generated: Path) -> tuple[dict[str, int], dict[str, dict[str, int]], dict[str, str]]:
    """Return the type keys, the property keys and the parent class of each class."""
    type_keys: dict[str, int] = {}
    prop_keys: dict[str, dict[str, int]] = {}
    parents: dict[str, str] = {}
    for path in sorted(generated.rglob("*_base.hpp")):
        text = path.read_text(encoding="utf-8")
        match = CLASS_RE.search(text)
        if not match:
            continue
        name = match.group(1)
        parent = re.search(r"class\s+\w+Base\s*:\s*public\s+(\w+)", text)
        if parent:
            parents[name] = parent.group(1)
        found = TYPE_RE.search(text)
        if found:
            type_keys[name] = int(found.group(1))
        prop_keys[name] = {p: int(k) for p, k in PROP_RE.findall(text)}
    return type_keys, prop_keys, parents


def read_field_ids(registry: Path) -> list[tuple[str, str, str]]:
    """Return (class, property, field kind) from the propertyFieldId switch."""
    text = registry.read_text(encoding="utf-8")
    start = text.index("static int propertyFieldId(int propertyKey)")
    end = text.index("default:", start)
    body = " ".join(text[start:end].split())
    rows: list[tuple[str, str, str]] = []
    pending: list[tuple[str, str]] = []
    for token in re.finditer(r"case\s+\w+Base::\s*\w+PropertyKey\s*:|return\s+Core\w+Type::id;", body):
        piece = token.group(0)
        case = CASE_RE.match(piece)
        if case:
            pending.append((case.group(1), case.group(2)))
            continue
        kind = FIELD_KIND[RETURN_RE.match(piece).group(1)]
        rows.extend((cls, prop, kind) for cls, prop in pending)
        pending = []
    return rows


def build(root: Path, commit: str) -> dict[str, object]:
    generated = root / "include" / "rive" / "generated"
    type_keys, prop_keys, parents = read_headers(generated)
    properties: dict[str, dict[str, str]] = {}
    for cls, prop, kind in read_field_ids(generated / "core_registry.hpp"):
        key = prop_keys.get(cls, {}).get(prop)
        if key is None:
            raise SystemExit(f"error: no key for {cls}::{prop}")
        properties[str(key)] = {"name": prop, "owner": cls, "field": kind}
    types = {str(k): {"name": n, "parent": parents.get(n, "")} for n, k in type_keys.items()}
    return {
        "source": "https://github.com/rive-app/rive-runtime",
        "commit": commit,
        "types": dict(sorted(types.items(), key=lambda kv: int(kv[0]))),
        "properties": dict(sorted(properties.items(), key=lambda kv: int(kv[0]))),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("runtime", type=Path, help="a checkout of rive-app/rive-runtime")
    parser.add_argument("--commit", default="", help="the commit of the checkout, to record in the file")
    parser.add_argument("-o", "--output", type=Path, default=Path(__file__).with_name("riv_core_keys.json"))
    args = parser.parse_args(argv)
    data = build(args.runtime, args.commit)
    args.output.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
    print(f"{len(data['types'])} types, {len(data['properties'])} properties -> {args.output}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
