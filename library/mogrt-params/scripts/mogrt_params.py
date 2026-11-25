#!/usr/bin/env python3
"""List the Essential Graphics parameters of a .mogrt file as JSON.

The output has the template data (name, authorApp, composition, size, fps,
fonts) and one record for each parameter: name, type, default, id, and the
range of a slider, the options of a dropdown, or the size of a media control.

Example:
  python3 mogrt_params.py lower-third.mogrt
  python3 mogrt_params.py lower-third.mogrt --params-only --locale de_DE
"""
import argparse
import json
import sys

from mogrt import MogrtError, describe, read_definition


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mogrt", help="the .mogrt file")
    ap.add_argument("--locale", default="en_US", help="the locale of the names and strings (default en_US)")
    ap.add_argument("--params-only", action="store_true", help="write only the list of parameters")
    args = ap.parse_args(argv)
    try:
        info = describe(read_definition(args.mogrt), args.locale)
    except (MogrtError, OSError) as e:
        print(f"mogrt_params: error: {e}", file=sys.stderr)
        return 1
    if not info["aeProject"]:
        print(f"mogrt_params: warning: authorApp is {info['authorApp']!r}. nexrender cannot render this MOGRT",
              file=sys.stderr)
    json.dump(info["params"] if args.params_only else info, sys.stdout, indent=2, ensure_ascii=False)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
