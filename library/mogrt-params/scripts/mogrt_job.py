#!/usr/bin/env python3
"""Write a nexrender job that renders a .mogrt with new Essential Graphics values.

The values file is JSON: {"<parameter name>": value}. Use the names that
mogrt_params.py prints. Value forms:
  text       "string", or {"Text": "string", "Size": 60}
  slider     number in the range;  angle: number (degrees)
  checkbox   true or false;         dropdown: option name or number from 1
  color      [r, g, b] from 0 to 1, or "#rrggbb"
  point      [x, y];                scale: number or [x, y] (percent)
  media      the URI of an image, video or audio file, as the worker sees it
  aep mode only: {"expression": "time * 10"} on any property that is not media

Modes:
  mogrt  template.src is the .mogrt. @nexrender/action-mogrt sets each value by name.
  aep    template.src is an extracted .aep. --map gives the layer and property of
         each parameter: {"<name>": {"layerName": "Title", "property": "Source Text"}}.

Examples:
  python3 mogrt_job.py lt.mogrt values.json --src https://files.example/lt.mogrt \\
      --output //render/out/lt.mp4 -o job.json
  python3 mogrt_job.py lt.mogrt values.json --mode aep --src file:///W:/lt/LowerThird.aep \\
      --map map.json --output W:/out/lt.mp4
"""
import argparse
import json
import sys
from pathlib import Path

from mogrt import MogrtError, read_definition, source_info
from nexjob import build_job, validate


def _args(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mogrt", help="the .mogrt file (the script reads its definition.json)")
    ap.add_argument("values", help="the JSON file of values, or - for stdin")
    ap.add_argument("--mode", choices=["mogrt", "aep"], default="mogrt")
    ap.add_argument("--src", help="template.src as the worker sees it (default: file URI of the .mogrt)")
    ap.add_argument("--map", help="aep mode: the JSON file that maps each parameter to a layer and property")
    ap.add_argument("--composition", help="aep mode: the composition (default: the comp of the MOGRT)")
    ap.add_argument("--output", help="the final file; adds encode and copy postrender actions")
    ap.add_argument("--no-encode", action="store_true", help="copy the aerender result without ffmpeg")
    ap.add_argument("--output-module", help="template.outputModule (After Effects 2023 and later needs one)")
    ap.add_argument("--output-ext", help="template.outputExt, for example mov or mp4")
    ap.add_argument("--locale", default="en_US")
    ap.add_argument("-o", "--out", help="write the job here (default: stdout)")
    return ap.parse_args(argv)


def _load(path):
    return json.load(sys.stdin if path == "-" else open(path, encoding="utf-8"))


def main(argv=None) -> int:
    args = _args(argv)
    try:
        definition = read_definition(args.mogrt)
        extra = {k: v for k, v in (("outputModule", args.output_module), ("outputExt", args.output_ext)) if v}
        comp = args.composition or source_info(definition, args.locale).get("name")
        src = args.src or Path(args.mogrt).resolve().as_uri()
        if args.mode == "aep" and not args.src:
            raise MogrtError("aep mode needs --src: the URI of the extracted .aep")
        job = build_job(definition, _load(args.values), mode=args.mode, src=src, composition=comp,
                        mapping=_load(args.map) if args.map else None, output=args.output,
                        encode=not args.no_encode, template_extra=extra, locale=args.locale)
    except (MogrtError, OSError, json.JSONDecodeError) as e:
        print(f"mogrt_job: {e}", file=sys.stderr)
        return 1
    problems = validate(job)
    if problems:
        print("mogrt_job: the job is not valid:\n  " + "\n  ".join(problems), file=sys.stderr)
        return 1
    text = json.dumps(job, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
