"""Set the transform of a prim in a .usda stage, and animate it from a JSON keyframe list.

  usd_xform.py shot.usda /World/logo --translate 0,10,0 --rotate 0,45,0 --scale 1,1,1
  usd_xform.py edits.usda /World/logo --keys logo_keys.json

The script uses the ops xformOp:translate, xformOp:rotateXYZ and xformOp:scale,
in that order. Rotation is in degrees. When the prim has other ops (for example
xformOp:transform from an app), the new op order drops them, and the output
names them in "droppedOps". A static value erases the time samples of the
same op in the root layer, and the output names the op in "clearedSamples".
The keys file is a JSON list:
  [{"time": 1, "translate": [0, 0, 0]}, {"time": 24, "translate": [0, 50, 0], "rotate": [0, 90, 0]}]
"""

from __future__ import annotations

import argparse
import sys

import usdedit
from _cli import run, vec3


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("stage", help="the .usda file to change (the root layer gets the edits)")
    p.add_argument("path", help="the prim path, for example /World/logo")
    p.add_argument("--translate", type=vec3, help="x,y,z in scene units")
    p.add_argument("--rotate", type=vec3, help="x,y,z in degrees")
    p.add_argument("--scale", type=vec3, help="x,y,z")
    p.add_argument("--keys", help="a JSON keyframe file")
    p.add_argument("--define", action="store_true", help="define the prim as an Xform when it does not exist")
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)

    def command() -> dict:
        stage = usdedit.open_stage(args.stage)
        if args.define and not stage.GetPrimAtPath(args.path).IsValid():
            usdedit.define_xform(stage, args.path)
        keys = usdedit.load_keys(args.keys) if args.keys else []
        result = usdedit.set_transform(stage, args.path, args.translate, args.rotate, args.scale, keys)
        usdedit.save(stage)
        return result

    return run(command)


if __name__ == "__main__":
    sys.exit(main())
