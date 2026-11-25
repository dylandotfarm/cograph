#!/usr/bin/env python3
"""Read and write an Avid Log Exchange (ALE) file.

An ALE file is tab-separated text with three sections:
  Heading  one "KEY<TAB>value" pair on each line (FIELD_DELIM, VIDEO_FORMAT, FPS ...)
  Column   one line with the column names
  Data     one line for each clip, with one value for each column

Usage:
  ale.py read  clips.ale                 print the file as JSON
  ale.py write clips.json -o clips.ale   write an ALE from JSON

The JSON has the form:
  {"heading": {"FPS": "25", ...}, "columns": ["Name", ...], "rows": [{"Name": "A001C003", ...}]}
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import timecode  # noqa: E402

REQUIRED = ["Name", "Tracks", "Start", "End"]
DEFAULT_HEADING = {"FIELD_DELIM": "TABS", "VIDEO_FORMAT": "1080", "AUDIO_FORMAT": "48khz", "FPS": "25"}
TC_COLUMNS = ("Start", "End", "Auxiliary TC1", "Sound TC")


def read_text(path):
    """Return the text of a file. Try UTF-8 first, then Latin-1 (old Avid exports)."""
    with open(path, "rb") as f:
        data = f.read()
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def parse(text):
    """Return {"heading", "columns", "rows"} from the text of an ALE file.

    A column without a name keeps its position in "columns" as "". The rows do not
    contain its values, so each value stays under the correct header.
    """
    heading, columns, rows = {}, [], []
    section = None
    for raw in text.splitlines():
        line = raw.rstrip("\r\n")
        word = line.strip()
        if word in ("Heading", "Column", "Data"):
            section = word
            continue
        if not word:
            continue
        cells = line.split("\t")
        if section == "Heading":
            heading[cells[0].strip()] = cells[1].strip() if len(cells) > 1 else ""
        elif section == "Column":
            columns = [c.strip() for c in cells]
            while columns and not columns[-1]:
                columns.pop()
        elif section == "Data":
            cells += [""] * (len(columns) - len(cells))
            rows.append({name: cells[i].strip() for i, name in enumerate(columns) if name})
    if not any(columns):
        raise ValueError("the file has no Column section")
    return {"heading": heading, "columns": columns, "rows": rows}


def validate(ale):
    """Return a list of problems that stop Media Composer from importing the data."""
    problems = []
    for name in REQUIRED:
        if name not in ale["columns"]:
            problems.append(f"the column {name!r} is missing")
    fps = timecode.tc_base(ale["heading"].get("FPS", "25"))
    for n, row in enumerate(ale["rows"], 1):
        if not row.get("Name"):
            problems.append(f"row {n}: the Name is empty")
        for col in TC_COLUMNS:
            value = row.get(col, "")
            if value:
                try:
                    timecode.to_frames(value, fps, timecode.is_drop(value))
                except ValueError as e:
                    problems.append(f"row {n}: {col}: {e}")
    return problems


def _clean(value):
    return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")


def complete(ale):
    """Return a copy with the default heading and all the columns that the rows use."""
    heading = dict(DEFAULT_HEADING)
    heading.update(ale.get("heading", {}))
    columns = list(ale.get("columns") or REQUIRED)
    for row in ale.get("rows", []):
        columns += [k for k in row if k not in columns]
    return {"heading": heading, "columns": columns, "rows": list(ale.get("rows", []))}


def format_ale(ale, newline="\n"):
    """Return the text of an ALE file. Columns that the rows use but the list omits go last."""
    ale = complete(ale)
    heading, columns = ale["heading"], ale["columns"]
    lines = ["Heading"]
    lines += [f"{_clean(k)}\t{_clean(v)}" for k, v in heading.items()]
    lines += ["", "Column", "\t".join(_clean(c) for c in columns), "", "Data"]
    for row in ale["rows"]:
        lines.append("\t".join(_clean(row.get(c, "")) for c in columns))
    return newline.join(lines) + newline


def load_json(path):
    """Return the JSON of a file, or of stdin when the path is "-"."""
    if path == "-":
        return json.load(sys.stdin)
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("read", help="print an ALE file as JSON")
    r.add_argument("ale")
    w = sub.add_parser("write", help="write an ALE file from JSON")
    w.add_argument("json", help="the JSON file, or - for stdin")
    w.add_argument("-o", "--output", required=True)
    w.add_argument("--crlf", action="store_true", help="end the lines with CR LF")
    w.add_argument("--force", action="store_true", help="replace the output file when it exists")
    args = p.parse_args(argv)

    if args.cmd == "read":
        ale = parse(read_text(args.ale))
        for problem in validate(ale):
            print(f"warning: {problem}", file=sys.stderr)
        json.dump(ale, sys.stdout, indent=2)
        print()
        return 0

    ale = complete(load_json(args.json))
    problems = validate(ale)
    if problems:
        for problem in problems:
            print(f"error: {problem}", file=sys.stderr)
        return 1
    if os.path.exists(args.output) and not args.force:
        print(f"error: {args.output} exists. Use --force to replace it.", file=sys.stderr)
        return 1
    with open(args.output, "w", encoding="utf-8", newline="") as f:
        f.write(format_ale(ale, "\r\n" if args.crlf else "\n"))
    print(args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
