#!/usr/bin/env python3
"""Check the structure of an FCPXML file or an .fcpxmld bundle.

The checks are: the version, the resource refs, the primary storyline (no hole, no overlap),
the times on frame boundaries, and the order of the child elements.
The exit status is 0 when the file passes, and 1 when it has errors.
"""

import argparse
import sys
import xml.etree.ElementTree as ET

from fcpxml_parse import load
from fcpxml_validate import check


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", help="the .fcpxml file or the .fcpxmld bundle")
    parser.add_argument("--version", help="the FCPXML version that the file must have, for example 1.15")
    args = parser.parse_args(argv)
    try:
        root = load(args.input)
    except (OSError, ValueError, ET.ParseError) as err:
        print(f"check_fcpxml: {err}", file=sys.stderr)
        return 2
    errors = check(root, args.version)
    for error in errors:
        print(error)
    if not errors:
        print(f"{args.input}: FCPXML {root.get('version')}, no errors")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
