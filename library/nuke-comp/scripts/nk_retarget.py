#!/usr/bin/env python3
"""Change the Read file paths and the frame range of a Nuke .nk script.

The script keeps all other text as it is. Nuke does not need to be installed.

Examples:
  python nk_retarget.py in.nk -o out.nk --replace /jobs/arcade/=/mnt/arcade/
  python nk_retarget.py in.nk -o out.nk --set-file Read_BG=/plates/sh020.####.exr
  python nk_retarget.py in.nk -o out.nk --frames 1001-1100 --read-range --write-range
"""

from __future__ import annotations

import argparse
import sys

import nk


def _pair(value: str) -> tuple[str, str]:
    if "=" not in value:
        raise argparse.ArgumentTypeError(f"use OLD=NEW, not {value!r}")
    a, b = value.split("=", 1)
    return a, b


def _frames(value: str) -> tuple[int, int]:
    try:
        a, b = (int(p) for p in value.split("-", 1)) if value.count("-") == 1 else (None, None)
    except ValueError:
        a = b = None
    if a is None or b is None or b < a:
        raise argparse.ArgumentTypeError(f"use FIRST-LAST with FIRST <= LAST, not {value!r}")
    return a, b


def retarget(
    text: str,
    replace: list[tuple[str, str]] = (),
    set_file: list[tuple[str, str]] = (),
    write_replace: list[tuple[str, str]] = (),
    frames: tuple[int, int] | None = None,
    read_range: bool = False,
    write_range: bool = False,
) -> tuple[str, list[str]]:
    """Return the changed text and a list of the changes."""
    ed = nk.Editor(text)
    log: list[str] = []

    def put(node: nk.Node, knob: str, value: object) -> None:
        raw = nk.encode(value)
        old = node.knob(knob)
        if old is None or old.raw != raw:
            ed.set_knob(node, knob, raw)
            log.append(f"{node.path}.{knob}: {old.raw if old else '(none)'} -> {raw}")

    for node in ed.script.nodes:
        for knob, pairs in (("file", replace if node.cls == "Read" else write_replace if node.cls == "Write" else []),
                            ("proxy", replace if node.cls == "Read" else [])):
            cur = node.get(knob)
            if cur is None:
                continue
            new = cur
            for old, rep in pairs:
                new = new.replace(old, rep)
            if new != cur:
                put(node, knob, new)
    for path, value in set_file:
        put(ed.script.node(path), "file", value)
    if frames:
        first, last = frames
        if ed.script.root is None:
            raise nk.NkError("the script has no Root node")
        put(ed.script.root, "first_frame", first)
        put(ed.script.root, "last_frame", last)
        if ed.script.root.knob("frame"):
            put(ed.script.root, "frame", first)
        for node in ed.script.nodes:
            if read_range and node.cls == "Read":
                for k, v in (("first", first), ("last", last), ("origfirst", first), ("origlast", last)):
                    put(node, k, v)
            if write_range and node.cls == "Write":
                put(node, "first", first)
                put(node, "last", last)
                put(node, "use_limit", True)
    return ed.result(), log


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("script", help="the .nk file to read")
    ap.add_argument("-o", "--output", required=True, help="the .nk file to write (it can be the input file)")
    ap.add_argument("--replace", type=_pair, action="append", default=[], metavar="OLD=NEW",
                    help="replace text in the file and proxy knobs of each Read node")
    ap.add_argument("--set-file", type=_pair, action="append", default=[], metavar="NODE=PATH",
                    help="set the file knob of one node (use Group.Node in a group)")
    ap.add_argument("--write-replace", type=_pair, action="append", default=[], metavar="OLD=NEW",
                    help="replace text in the file knob of each Write node")
    ap.add_argument("--frames", type=_frames, metavar="FIRST-LAST", help="set the frame range of the Root")
    ap.add_argument("--read-range", action="store_true", help="with --frames, also set first and last of each Read")
    ap.add_argument("--write-range", action="store_true", help="with --frames, also limit each Write to the range")
    args = ap.parse_args(argv)
    if (args.read_range or args.write_range) and not args.frames:
        ap.error("--read-range and --write-range need --frames")
    with open(args.script, encoding="utf-8") as f:
        text = f.read()
    try:
        out, log = retarget(text, args.replace, args.set_file, args.write_replace,
                            args.frames, args.read_range, args.write_range)
    except nk.NkError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    with open(args.output, "w", encoding="utf-8") as f:
        f.write(out)
    for line in log:
        print(line)
    if not log:
        print("no change", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
