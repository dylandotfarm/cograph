#!/usr/bin/env python3
"""Read and change a sequence that Premiere Pro exported, and write a file for Premiere to import.

The extension of the file selects the format: .xml (FCP7 XML), .otio
(OpenTimelineIO) or .prproj (a Premiere project, which this script only reads).
All times are frames in the timebase of the sequence. Each command that reads
prints JSON. Each command that changes the file writes to --out, and never
changes the input file.

  premiere.py info FILE
  premiere.py markers FILE [--add FRAME:NAME[:COMMENT] ...] [--out OUT]
  premiere.py reorder FILE --track V1 --order CLIP,CLIP,... --out OUT
  premiere.py conform FILE (--map OLD=NEW ... | --search DIR ...) --out OUT
  premiere.py speed FILE --clip CLIP --percent 50 --out OUT
  premiere.py split FILE --at FRAME,FRAME,... --out-dir DIR
  premiere.py convert IN OUT
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import fcp7  # noqa: E402


def backend(path):
    suffix = Path(path).suffix.lower()
    if suffix == ".xml":
        return fcp7
    if suffix == ".otio":
        import otio_ops
        return otio_ops
    if suffix == ".prproj":
        import prproj
        return prproj
    raise fcp7.Error(f"{path}: give a .xml (FCP7 XML), a .otio or a .prproj file")


def frame_list(value):
    return [int(x) for x in value.split(",") if x.strip()]


def parse_args(argv):
    p = argparse.ArgumentParser(prog="premiere.py", description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("info", "markers", "reorder", "conform", "speed", "split"):
        s = sub.add_parser(name)
        s.add_argument("file")
        s.add_argument("--sequence", help="the name of the sequence, when an XML file has more than one")
        if name in ("markers", "reorder", "conform", "speed"):
            s.add_argument("--out", help="the file to write")
    sub.choices["markers"].add_argument("--add", action="append", default=[], metavar="FRAME:NAME[:COMMENT]")
    sub.choices["reorder"].add_argument("--track", default="V1")
    sub.choices["reorder"].add_argument("--order", required=True, help="the clips in the new order: names, IDs or TRACK:N, with commas between them")
    sub.choices["conform"].add_argument("--map", action="append", default=[], metavar="OLD=NEW", help="replace the start OLD of a media path with NEW")
    sub.choices["conform"].add_argument("--search", action="append", default=[], metavar="DIR", help="find each media file by its name in DIR")
    sub.choices["speed"].add_argument("--clip", required=True, help="a clip name, a clip ID or TRACK:N")
    sub.choices["speed"].add_argument("--percent", type=float, required=True)
    sub.choices["split"].add_argument("--at", type=frame_list, required=True, help="the frames to cut at, with commas between them")
    sub.choices["split"].add_argument("--out-dir", required=True)
    c = sub.add_parser("convert")
    c.add_argument("src")
    c.add_argument("dst")
    return p.parse_args(argv)


def need_out(args):
    if not args.out:
        raise fcp7.Error("give the file to write with --out")
    if Path(args.out).resolve() == Path(args.file).resolve():
        raise fcp7.Error("write to a new file: --out must not be the input file")
    if Path(args.out).suffix.lower() != Path(args.file).suffix.lower():
        raise fcp7.Error("--out must have the extension of the input file. To change the format, use the convert command")


def run(args):
    if args.command == "convert":
        import otio_ops
        otio_ops.convert(args.src, args.dst)
        return {"wrote": [args.dst]}
    b = backend(args.file)
    if b.SUFFIX == ".prproj" and args.command != "info":
        raise fcp7.Error("a .prproj file is only read. Export the sequence from Premiere as FCP7 XML or OTIO, and change that file")
    doc = b.load(args.file)
    if args.command == "info":
        return b.info(doc, args.sequence)
    if args.command == "markers" and not args.add:
        return b.markers(doc, args.sequence)
    if args.command == "split":
        out_dir = Path(args.out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        wrote = []
        for i, part in enumerate(b.split(doc, args.at, args.sequence), 1):
            path = out_dir / f"{Path(args.file).stem}-part{i}{b.SUFFIX}"
            b.save(part, path)
            wrote.append(str(path))
        return {"wrote": wrote}
    need_out(args)
    result = change(b, doc, args)
    b.save(doc, args.out)
    return {"wrote": [args.out], **({"changes": result} if result is not None else {})}


def change(b, doc, args):
    if args.command == "markers":
        for spec in args.add:
            frame, _, rest = spec.partition(":")
            name, _, comment = rest.partition(":")
            if not frame.strip().isdigit() or not name:
                raise fcp7.Error(f"--add {spec!r}: write FRAME:NAME or FRAME:NAME:COMMENT")
            b.add_marker(doc, int(frame), name, comment, args.sequence)
        return None
    if args.command == "reorder":
        b.reorder(doc, args.track, [x.strip() for x in args.order.split(",") if x.strip()], args.sequence)
        return None
    if args.command == "conform":
        if not args.map and not args.search:
            raise fcp7.Error("give --map OLD=NEW or --search DIR")
        maps = []
        for m in args.map:
            old, sep, new = m.partition("=")
            if not sep or not old:
                raise fcp7.Error(f"--map {m!r}: write OLD=NEW")
            maps.append((old, new))
        return b.conform(doc, maps, args.search)
    if args.command == "speed":
        b.speed(doc, args.clip, args.percent, args.sequence)
        return None
    raise fcp7.Error(f"unknown command {args.command}")


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    try:
        result = run(args)
    except fcp7.Error as e:
        print(f"premiere.py: {e}", file=sys.stderr)
        return 1
    except ModuleNotFoundError as e:
        print(f"premiere.py: {e}. Install the packages: pip install -r requirements.txt", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
