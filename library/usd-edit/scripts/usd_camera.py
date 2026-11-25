"""Add or change a camera (UsdGeom.Camera) in a .usda stage, with an optional animation.

  usd_camera.py shot.usda /World/cam --focal-length 35 --h-aperture 36 --v-aperture 24 \
      --near 1 --far 100000 --focus-distance 500 --fstop 2.8 --keys cam_keys.json

Give the focal length and the apertures in millimetres. The script changes them
to tenths of a scene unit, as the USD camera schema requires. Give the clipping
range and the focus distance in scene units. The keys file is a JSON list:
  [{"time": 1, "translate": [0, 150, 600], "rotate": [-10, 0, 0], "focalLength": 35}, ...]
A key can also hold "scale", "focusDistance" and "fStop".
"""

from __future__ import annotations

import argparse
import sys

import usdedit
from _cli import run, vec3


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("stage", help="the .usda file to change (the root layer gets the edits)")
    p.add_argument("path", help="the prim path of the camera, for example /World/cam")
    p.add_argument("--focal-length", type=float, help="mm")
    p.add_argument("--h-aperture", type=float, help="horizontal aperture (sensor width), mm")
    p.add_argument("--v-aperture", type=float, help="vertical aperture (sensor height), mm")
    p.add_argument("--near", type=float, help="near clipping distance, scene units")
    p.add_argument("--far", type=float, help="far clipping distance, scene units")
    p.add_argument("--focus-distance", type=float, help="scene units")
    p.add_argument("--fstop", type=float, help="0 turns depth of field off")
    p.add_argument("--projection", choices=["perspective", "orthographic"])
    p.add_argument("--translate", type=vec3, help="x,y,z")
    p.add_argument("--rotate", type=vec3, help="x,y,z in degrees, rotateXYZ")
    p.add_argument("--keys", help="a JSON keyframe file")
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)

    def command() -> dict:
        stage = usdedit.open_stage(args.stage)
        keys = usdedit.load_keys(args.keys) if args.keys else []
        lens = {"focalLength": args.focal_length, "horizontalAperture": args.h_aperture,
                "verticalAperture": args.v_aperture, "near": args.near, "far": args.far,
                "focusDistance": args.focus_distance, "fStop": args.fstop,
                "projection": args.projection, "translate": args.translate, "rotate": args.rotate}
        result = usdedit.set_camera(stage, args.path, lens, keys)
        usdedit.save(stage)
        return result

    return run(command)


if __name__ == "__main__":
    sys.exit(main())
