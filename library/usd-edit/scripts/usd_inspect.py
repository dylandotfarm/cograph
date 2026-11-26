"""List the metadata, prims, cameras and animated attributes of a USD stage as JSON.

  usd_inspect.py shot.usda
  usd_inspect.py edits.usda --time 48 --samples

The script reads the composed stage (each sublayer and reference). It changes
nothing. Camera lens values are in millimetres; positions are in scene units.
"""

from __future__ import annotations

import argparse
import sys

import usdedit
from _cli import run


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("stage", help="a .usda, .usdc or .usd file")
    p.add_argument("--time", type=float, help="the time code for camera values (default: the start time code)")
    p.add_argument("--samples", action="store_true", help="include each time sample of each animated attribute")
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    return run(lambda: usdedit.inspect(usdedit.open_stage(args.stage), args.time, args.samples))


if __name__ == "__main__":
    sys.exit(main())
