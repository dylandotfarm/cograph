"""Make a .usda stage, make an override layer, or change the stage metadata.

  usd_stage.py new shot.usda --up-axis Y --meters-per-unit 0.01 --fps 24 --start 1 --end 120
  usd_stage.py override from_blender.usda edits.usda
  usd_stage.py meta edits.usda --fps 25 --end 250

The override layer has the source file as a sublayer. Edit the override layer,
and the source file stays unchanged. The command prints the result as JSON.
"""

from __future__ import annotations

import argparse
import os
import sys

import usdedit
from _cli import run


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)

    new = sub.add_parser("new", help="make a new stage file")
    new.add_argument("path")
    new.add_argument("--up-axis", choices=["Y", "Z"], default="Y")
    new.add_argument("--meters-per-unit", type=float, default=0.01,
                     help="0.01 is centimetres (Maya, C4D, Unreal); 1 is metres (Blender, Houdini)")
    new.add_argument("--fps", type=float, default=24.0, help="time codes per second and frames per second")
    new.add_argument("--start", type=float, default=1.0)
    new.add_argument("--end", type=float, default=120.0)
    new.add_argument("--default-prim", default="World", help="the name of the root Xform; '' for none")

    over = sub.add_parser("override", help="make a layer that has a source file as its sublayer")
    over.add_argument("source")
    over.add_argument("path")
    for cmd in (new, over):
        cmd.add_argument("--force", action="store_true", help="replace the file when it exists")

    meta = sub.add_parser("meta", help="change the metadata in the root layer of a stage")
    meta.add_argument("path")
    meta.add_argument("--up-axis", choices=["Y", "Z"])
    meta.add_argument("--meters-per-unit", type=float)
    meta.add_argument("--fps", type=float)
    meta.add_argument("--start", type=float)
    meta.add_argument("--end", type=float)
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)

    def command() -> dict:
        if args.command in ("new", "override") and os.path.exists(args.path) and not args.force:
            raise usdedit.UsdEditError(f"{args.path} exists; use --force to replace it")
        if args.command == "new":
            stage = usdedit.make_stage(args.path, args.up_axis, args.meters_per_unit, args.fps,
                                       args.start, args.end, args.default_prim or None)
        elif args.command == "override":
            stage = usdedit.make_override_layer(args.source, args.path)
        else:
            stage = usdedit.open_stage(args.path)
            usdedit.set_stage_metadata(stage, args.up_axis, args.meters_per_unit, args.fps,
                                       args.start, args.end)
            usdedit.save(stage)
        info = usdedit.inspect(stage)
        return {k: info[k] for k in ("rootLayer", "layers", "upAxis", "metersPerUnit",
                                     "timeCodesPerSecond", "startTimeCode", "endTimeCode")}

    return run(command)


if __name__ == "__main__":
    sys.exit(main())
