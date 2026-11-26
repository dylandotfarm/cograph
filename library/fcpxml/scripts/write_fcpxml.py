#!/usr/bin/env python3
"""Write an FCPXML file for Final Cut Pro from a JSON edit description.

The output is an .fcpxml file, or an .fcpxmld bundle when the name ends in .fcpxmld.
The script checks the document before it writes it, and stops on an error.
"""

import argparse
import json
import sys
from pathlib import Path

from fcpxml_build import DEFAULT_VERSION, VERSIONS, EditError, build_fcpxml, to_string
from fcpxml_validate import check


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("edit", help="the JSON edit description, or - for stdin")
    parser.add_argument("output", help="the .fcpxml file or the .fcpxmld bundle to write, or - for stdout")
    parser.add_argument("--version", default=DEFAULT_VERSION, choices=VERSIONS,
                        help=f"the FCPXML version (default {DEFAULT_VERSION}); use the version that the Final Cut Pro of the person reads")
    args = parser.parse_args(argv)
    text = sys.stdin.read() if args.edit == "-" else Path(args.edit).read_text(encoding="utf-8")
    try:
        root = build_fcpxml(json.loads(text), args.version)
    except (EditError, ValueError) as err:
        print(f"write_fcpxml: {err}", file=sys.stderr)
        return 2
    document = to_string(root)
    errors = check(root, args.version)
    if errors:
        print("write_fcpxml: the document did not pass the checks:", *errors, sep="\n  ", file=sys.stderr)
        return 1
    if args.output == "-":
        sys.stdout.write(document)
        return 0
    out = Path(args.output)
    if out.suffix == ".fcpxmld":
        out.mkdir(parents=True, exist_ok=True)
        out = out / "Info.fcpxml"
    out.write_text(document, encoding="utf-8")
    print(f"wrote {out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
