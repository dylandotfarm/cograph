"""Read a REAPER project (.rpp) and print it as JSON.

Usage:
  python rpp_info.py project.rpp          tracks, items, markers, regions, render settings
  python rpp_info.py project.rpp --tree   the full chunk tree
  python rpp_info.py project.rpp --check  exit 1 when an item points to a missing file
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rpp  # noqa: E402


def tree(chunk):
    """Return a chunk as plain data: name, params, and children."""
    out = []
    for c in chunk.children:
        if isinstance(c, rpp.Chunk):
            out.append(tree(c))
        elif isinstance(c, str):
            out.append({"raw": c})
        else:
            out.append(c)
    return {"chunk": chunk.name, "params": chunk.params, "children": out}


def missing_files(info, base):
    paths = [i["file"] for t in info["tracks"] for i in t["items"] if i["file"]]
    return [p for p in paths if not os.path.exists(os.path.join(base, p))]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("project", help="the .rpp file")
    ap.add_argument("--tree", action="store_true", help="print the full chunk tree")
    ap.add_argument("--check", action="store_true", help="fail when a media file is missing")
    args = ap.parse_args(argv)
    with open(args.project, encoding="utf-8", errors="replace") as f:
        try:
            root = rpp.parse(f.read())
        except ValueError as e:
            ap.exit(1, f"rpp_info: {e}\n")
    if args.tree:
        print(json.dumps(tree(root), indent=2))
        return
    info = rpp.summary(root)
    base = os.path.dirname(os.path.abspath(args.project))
    info["missing"] = missing_files(info, base)
    print(json.dumps(info, indent=2))
    if args.check and info["missing"]:
        ap.exit(1, f"rpp_info: missing media: {', '.join(info['missing'])}\n")


if __name__ == "__main__":
    main()
