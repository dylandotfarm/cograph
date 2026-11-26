#!/usr/bin/env python3
"""Print the nodes, knobs and edges of a Nuke .nk script as JSON.

Nuke does not need to be installed. An edge is {"from", "to", "input"}.
Input 0 of a Merge2 is B, and input 1 is A.

Examples:
  python nk_inspect.py comp.nk               the full graph
  python nk_inspect.py comp.nk --io          only the Root range, Read and Write nodes
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

import nk


def io_view(script: nk.Script) -> dict[str, Any]:
    """Return the frame range of the Root and the file knobs of Read and Write nodes."""
    root = script.root
    out: dict[str, Any] = {
        "first": root.get("first_frame", "1") if root else None,
        "last": root.get("last_frame", "100") if root else None,
        "fps": root.get("fps") if root else None,
        "reads": [],
        "writes": [],
    }
    for n in script.nodes:
        if n.cls in ("Read", "Write"):
            row = {k: n.get(k) for k in ("file", "file_type", "first", "last", "channels") if n.knob(k)}
            row["name"] = n.path
            row["disabled"] = n.get("disable") == "true"
            out["reads" if n.cls == "Read" else "writes"].append(row)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("script", help="the .nk file")
    ap.add_argument("--io", action="store_true", help="print only the frame range, Read and Write nodes")
    args = ap.parse_args(argv)
    with open(args.script, encoding="utf-8") as f:
        text = f.read()
    try:
        script = nk.parse(text)
    except nk.NkError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    json.dump(io_view(script) if args.io else nk.summary(script), sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
