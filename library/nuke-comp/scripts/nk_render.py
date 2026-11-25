#!/usr/bin/env python3
"""Render a Nuke .nk script with `nuke -x` on a machine that has Nuke.

The command is: nuke -x [-i] [-X WRITE] [-m THREADS] [--cont] -F FIRST-LAST script.nk
  -x  render the Write nodes. It takes a render license (nuke_r).
  -i  take an interactive license (nuke_i) in place of a render license.
  -X  render only the named Write node.
  -F  the frames. Repeat it for more ranges. 1001-1100x2 renders each second frame.
With --python FILE the command is `nuke -t [-i] FILE [ARGS]`: Nuke runs a Python
file with no GUI. Put the arguments for FILE after `--`. For `import nuke` in a normal Python, set NUKE_INTERACTIVE=1 to
take an interactive license.

Before the render, the script makes the folder of each Write file.

Examples:
  python nk_render.py comp.nk --frames 1001-1048 --dry-run
  python nk_render.py comp.nk --frames 1001-1048 --write Write_Comp
  python nk_render.py --python job.py --dry-run -- foo bar
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

import nk

FRAMES = re.compile(r"-?\d+(--?\d+(x\d+)?)?")


def nuke_command(script: str, frames: list[str], nuke: str = "nuke", write: str | None = None,
                 interactive: bool = False, threads: int | None = None, cont: bool = False) -> list[str]:
    """Return the argv for a `nuke -x` render. Each option comes before the script name."""
    cmd = [nuke, "-x"]
    if interactive:
        cmd.append("-i")
    if write:
        cmd += ["-X", write]
    if threads:
        cmd += ["-m", str(threads)]
    if cont:
        cmd.append("--cont")
    for f in frames:
        if not FRAMES.fullmatch(f):
            raise nk.NkError(f"bad frame range {f!r}: use 1001, 1001-1100 or 1001-1100x2")
        cmd += ["-F", f]
    return cmd + [script]


def terminal_command(py_file: str, args: list[str], nuke: str = "nuke", interactive: bool = False) -> list[str]:
    """Return the argv for `nuke -t`: run a Python file in Nuke with no GUI."""
    return [nuke, "-ti" if interactive else "-t", py_file, *args]


def write_folders(script: nk.Script, only: str | None = None) -> list[str]:
    """Return the folders of the Write files. Skip a path that has a Tcl expression."""
    out = []
    for n in script.of_class("Write"):
        if (only and n.path != only) or n.get("disable") == "true":
            continue
        path = n.get("file") or ""
        if path and "[" not in path and "$" not in path:
            folder = os.path.dirname(path)
            if folder and folder not in out:
                out.append(folder)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("script", nargs="?", help="the .nk file")
    ap.add_argument("--frames", action="append", default=[], help="a frame range; default: the Root range")
    ap.add_argument("--write", help="render only this Write node")
    ap.add_argument("--interactive", action="store_true", help="take an interactive license (-i)")
    ap.add_argument("--threads", type=int, help="the number of render threads (-m)")
    ap.add_argument("--cont", action="store_true", help="do not stop at an error")
    ap.add_argument("--python", metavar="FILE", help="run FILE with nuke -t, in place of a render")
    ap.add_argument("--nuke", default=os.environ.get("NUKE_BIN", "nuke"), help="the Nuke executable (env NUKE_BIN)")
    ap.add_argument("--dry-run", action="store_true", help="print the command and do not run it")
    argv = sys.argv[1:] if argv is None else list(argv)
    rest = argv[argv.index("--") + 1 :] if "--" in argv else []
    args, extra = ap.parse_known_args(argv[: argv.index("--")] if "--" in argv else argv)
    try:
        if args.python:
            extra = [args.script, *extra] if args.script else extra
            if extra:
                ap.error(f"with --python, put the arguments for {args.python} after --: {' '.join(extra)}")
            cmd = terminal_command(args.python, rest, args.nuke, args.interactive)
        else:
            if not args.script or extra or rest:
                ap.error("give one .nk script and only the options of nk_render.py")
            with open(args.script, encoding="utf-8") as f:
                script = nk.parse(f.read())
            frames = args.frames
            if not frames and script.root:
                frames = [f"{script.root.get('first_frame', '1')}-{script.root.get('last_frame', '100')}"]
            cmd = nuke_command(args.script, frames, args.nuke, args.write, args.interactive, args.threads, args.cont)
            if not args.dry_run:
                for folder in write_folders(script, args.write):
                    os.makedirs(folder, exist_ok=True)
    except nk.NkError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    if args.dry_run:
        print(json.dumps(cmd))
        return 0
    if shutil.which(cmd[0]) is None:
        print(f"error: {cmd[0]!r} is not on PATH. Run the render on a worker that has Nuke.", file=sys.stderr)
        return 127
    return subprocess.run(cmd).returncode


if __name__ == "__main__":
    sys.exit(main())
