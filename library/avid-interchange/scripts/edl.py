#!/usr/bin/env python3
"""Read and write a CMX 3600 edit decision list (EDL).

Usage:
  edl.py read  cut.edl --fps 25              print the events as JSON
  edl.py read  cut.edl                        25 fps, or 29.97 for a drop-frame EDL
  edl.py write cut.json -o cut.edl            write a cuts-only EDL from JSON

The JSON of "write" has the form:
  {"title": "CUT", "fps": 25, "drop": false, "start": "01:00:00:00",
   "events": [{"reel": "A001", "track": "V", "source_in": "01:00:01:00",
               "source_out": "01:00:03:00", "clip_name": "A001C003.mov"}],
   "markers": [{"timecode": "01:00:01:00", "color": "RED", "comment": "fix"}]}
An event can also give "duration" in place of "source_out", and "record_in".
Without "record_in", the writer puts the event after the event before it.
The output of "read" is also correct input for "write". It gives "fps" as the
timecode base (30 for 29.97) and "drop" as true for drop-frame timecode.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import timecode  # noqa: E402

_EVENT = re.compile(
    r"^(\d{3,6})\s+(\S+)\s+(\S+)\s+(C|D|W\d{3}|K[BO]?)\s+(\d{3})?\s*"
    r"(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*$")
_M2 = re.compile(r"^M2\s+(\S+)\s+(-?[\d.]+)\s+(\S+)\s*$")
_LOC = re.compile(r"^\*\s*LOC:\s*(\S+)\s+(\S+)\s*(.*)$")
_COMMENT = re.compile(r"^\*\s*(FROM CLIP NAME|TO CLIP NAME|SOURCE FILE|ASC_SOP|ASC_SAT)\s*:\s*(.*)$")


def parse(text, fps=None):
    """Return {"title", "fps", "drop", "events", "markers"} from the text of an EDL.

    fps is the integer timecode base. Without fps, the base is 30 (29.97) for a
    drop-frame EDL and 25 for all other EDLs.
    """
    fps = _base(text, fps)
    out = {"title": "", "fps": fps, "drop": False, "events": [], "markers": []}
    event = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("TITLE:"):
            out["title"] = line[6:].strip()
        elif line.startswith("FCM:"):
            out["drop"] = "NON" not in line.upper()
        elif _EVENT.match(line):
            event = _event(_EVENT.match(line), fps, out["drop"])
            out["events"].append(event)
        elif _M2.match(line) and event is not None:
            m = _M2.match(line)
            event["speed_fps"] = float(m.group(2))
        elif _LOC.match(line):
            m = _LOC.match(line)
            out["markers"].append({"timecode": m.group(1), "color": m.group(2),
                                   "comment": m.group(3).strip(),
                                   "record_frame": _frames(m.group(1), fps, out["drop"])})
        elif _COMMENT.match(line) and event is not None:
            m = _COMMENT.match(line)
            event[m.group(1).lower().replace(" ", "_")] = m.group(2).strip()
    return out


def _is_drop_edl(text):
    """Return True when an FCM line or an event timecode of the text uses drop frame."""
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("FCM:") and "NON" not in line.upper():
            return True
        m = _EVENT.match(line)
        if m and any(timecode.is_drop(tc) for tc in m.groups()[5:]):
            return True
    return False


def _base(text, fps):
    """Return the timecode base for the EDL. Refuse a base that cannot do drop frame."""
    drop = _is_drop_edl(text)
    if fps is None:
        return 30 if drop else 25
    if drop and fps not in (30, 60):
        raise ValueError(f"the EDL uses drop-frame timecode, and drop frame needs a 30 or 60 base, "
                         f"not {fps}. Give --fps 29.97 (or --fps 59.94).")
    return fps


def _frames(tc, fps, drop=False):
    return timecode.to_frames(tc, fps, drop or timecode.is_drop(tc))


def _event(m, fps, drop):
    num, reel, track, trans, dur, s_in, s_out, r_in, r_out = m.groups()
    ev = {"event": int(num), "reel": reel, "track": track, "transition": trans,
          "source_in": s_in, "source_out": s_out, "record_in": r_in, "record_out": r_out}
    if dur:
        ev["transition_frames"] = int(dur)
    ev["duration"] = _frames(r_out, fps, drop) - _frames(r_in, fps, drop)
    return ev


def format_edl(spec, warn=print):
    """Return the text of a cuts-only CMX 3600 EDL. Call warn() for each change to the data.

    An event with "record_in" starts there. An event without it starts at the end of
    the event before it, or at "start".
    """
    drop = bool(spec.get("drop", False))
    fps = timecode.tc_base(spec.get("fps", 30 if drop else 25))
    rec = timecode.to_frames(spec.get("start", "01:00:00:00"), fps, drop)
    lines = [f"TITLE: {spec.get('title', 'UNTITLED')[:70]}",
             f"FCM: {'DROP FRAME' if drop else 'NON-DROP FRAME'}", ""]
    n = 0
    for i, ev in enumerate(spec.get("events", []), 1):
        if ev.get("record_in"):
            rec = timecode.to_frames(ev["record_in"], fps, drop)
        event = _event_lines(ev, n + 1, rec, fps, drop, bool(spec.get("long_reels")), warn, i)
        if event is None:
            continue
        n += 1
        rec, text = event
        lines += text
    for mk in spec.get("markers", []):
        tc = mk["timecode"] if isinstance(mk["timecode"], str) else timecode.to_tc(mk["timecode"], fps, drop)
        lines.append(f"* LOC: {tc} {mk.get('color', 'RED').upper():<7} {mk.get('comment', '')}".rstrip())
    if n > 999:
        warn("more than 999 events: some readers stop at event 999")
    return "\n".join(lines) + "\n"


def _event_lines(ev, n, rec, fps, drop, long_reels, warn, index):
    """Return (record out, lines) of one cut, or None when the event has no duration."""
    s_in = timecode.to_frames(ev["source_in"], fps, drop)
    if "source_out" in ev:
        s_out = timecode.to_frames(ev["source_out"], fps, drop)
    else:
        s_out = s_in + int(ev["duration"])
    if s_out < s_in:
        raise ValueError(f"input event {index}: the source out is before the source in")
    if ev.get("transition", "C") != "C":
        warn(f"input event {index}: the writer makes a cut in place of the transition {ev['transition']}")
    if ev.get("record_in") and ev.get("record_out"):
        r_len = timecode.to_frames(ev["record_out"], fps, drop) - timecode.to_frames(ev["record_in"], fps, drop)
        if r_len != s_out - s_in:
            warn(f"input event {index}: the writer does not write the speed (M2); the event plays at 100%")
            s_out = s_in + r_len
    if s_out == s_in:
        warn(f"input event {index}: the event has no duration; the writer skips it")
        return None
    reel = _reel(ev.get("reel", "AX"), long_reels, index, warn)
    r_out = rec + (s_out - s_in)
    tcs = " ".join(timecode.to_tc(x, fps, drop) for x in (s_in, s_out, rec, r_out))
    lines = [f"{n:03d}  {reel:<8} {ev.get('track', 'V'):<5} C        {tcs}"]
    name = ev.get("clip_name") or ev.get("to_clip_name") or ev.get("from_clip_name")
    if name:
        lines.append(f"* FROM CLIP NAME: {name}")
    return r_out, lines


def _reel(name, long_reels, n, warn):
    clean = re.sub(r"\s+", "_", str(name)) or "AX"
    if len(clean) > 8 and not long_reels:
        warn(f"input event {n}: the reel {clean!r} has more than 8 characters; it becomes {clean[:8]!r}")
        return clean[:8]
    return clean


def load_json(path):
    """Return the JSON of a file, or of stdin when the path is "-"."""
    if path == "-":
        return json.load(sys.stdin)
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("read", help="print the events of an EDL as JSON")
    r.add_argument("edl")
    r.add_argument("--fps", help="the frame rate of the timecode (default 25, or 29.97 for a drop-frame EDL)")
    w = sub.add_parser("write", help="write a cuts-only EDL from JSON")
    w.add_argument("json", help="the JSON file, or - for stdin")
    w.add_argument("-o", "--output", required=True)
    w.add_argument("--long-reels", action="store_true", help="keep reel names longer than 8 characters")
    w.add_argument("--force", action="store_true", help="replace the output file when it exists")
    args = p.parse_args(argv)
    try:
        return _run(args)
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1


def _run(args):
    if args.cmd == "read":
        fps = timecode.tc_base(args.fps) if args.fps else None
        with open(args.edl, encoding="utf-8", errors="replace") as f:
            data = parse(f.read(), fps)
        json.dump(data, sys.stdout, indent=2)
        print()
        return 0

    spec = load_json(args.json)
    spec["long_reels"] = spec.get("long_reels") or args.long_reels
    if os.path.exists(args.output) and not args.force:
        print(f"error: {args.output} exists. Use --force to replace it.", file=sys.stderr)
        return 1
    text = format_edl(spec, warn=lambda m: print(f"warning: {m}", file=sys.stderr))
    with open(args.output, "w", encoding="ascii", errors="replace", newline="") as f:
        f.write(text)
    print(args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
