#!/usr/bin/env python3
"""Print the clips and markers of an FCPXML file (1.9 to 1.15) as JSON.

The input is an .fcpxml file or an .fcpxmld bundle.
Each item has its time in the sequence (seconds, frames and timecode) and its source range.
"""

import argparse
import json
import sys
import xml.etree.ElementTree as ET

from fcpxml_parse import load, read


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", help="the .fcpxml file or the .fcpxmld bundle")
    parser.add_argument("--markers", action="store_true", help="print only the markers of each project")
    args = parser.parse_args(argv)
    try:
        data = read(load(args.input))
    except (OSError, ValueError, ET.ParseError) as err:
        print(f"read_fcpxml: {err}", file=sys.stderr)
        return 2
    if args.markers:
        data = {"version": data["version"],
                "projects": [{"name": p["name"], "markers": p["markers"]} for p in data["projects"]]}
    json.dump(data, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
