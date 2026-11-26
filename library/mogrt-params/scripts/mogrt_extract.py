#!/usr/bin/env python3
"""Extract the After Effects project (.aep) and its footage from a .mogrt file.

The script reads project.aegraphic, the inner ZIP file, and writes its files
into the output folder. It prints JSON: the path of the .aep, the name of the
composition, and the list of files. Use the .aep as template.src of a
nexrender job in aep mode.

Example:
  python3 mogrt_extract.py lower-third.mogrt work/lower-third
"""
import argparse
import json
import sys

from mogrt import MogrtError, extract_project


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mogrt", help="the .mogrt file (made in After Effects)")
    ap.add_argument("dest", help="the output folder")
    args = ap.parse_args(argv)
    try:
        result = extract_project(args.mogrt, args.dest)
    except (MogrtError, OSError) as e:
        print(f"mogrt_extract: error: {e}", file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, indent=2, ensure_ascii=False)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
