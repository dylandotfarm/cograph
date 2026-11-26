#!/usr/bin/env python3
"""Write a Nuke .nk script from a JSON node graph.

The JSON has a "root" (format, fps, first, last) and a list of "nodes".
Each node has "class", "name", "inputs" (names, input 0 first, null for an
empty input), "knobs" and "pos" [x, y]. Nuke does not need to be installed.

Example:
  python nk_build.py graph.json -o comp.nk
"""

from __future__ import annotations

import argparse
import json
import sys

import nk


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("graph", help="the JSON graph file, or - for stdin")
    ap.add_argument("-o", "--output", help="the .nk file to write (default: stdout)")
    args = ap.parse_args(argv)
    src = sys.stdin if args.graph == "-" else open(args.graph, encoding="utf-8")
    with src:
        graph = json.load(src)
    try:
        text = nk.build(graph)
        nk.parse(text)
    except nk.NkError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
