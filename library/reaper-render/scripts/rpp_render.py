"""Render a REAPER project with REAPER, with no screen (headless).

Usage: python rpp_render.py project.rpp [--out mix.wav] [--cfgfile reaper.ini]
                            [--no-xvfb] [--timeout 600] [--dry-run]

The script copies the project, sets RENDER_FILE in the copy when you give
--out, and runs:
  xvfb-run -a reaper -newinst -nosplash -ignoreerrors -cfgfile <ini> -renderproject <copy>
REAPER renders with the render settings of the project and then exits.
Without --cfgfile, the script makes an empty reaper.ini in a temporary folder,
so the render does not use or change the configuration of the person.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rpp  # noqa: E402


def set_render_file(root, out):
    for child in root.children:
        if isinstance(child, list) and child and child[0] == "RENDER_FILE":
            child[1:] = [out]
            return
    root.children.insert(0, ["RENDER_FILE", out])


def command(reaper, project, cfgfile, xvfb):
    cmd = [reaper, "-newinst", "-nosplash", "-ignoreerrors",
           "-cfgfile", cfgfile, "-renderproject", project]
    if xvfb:
        cmd = ["xvfb-run", "-a"] + cmd
    return cmd


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("project", help="the .rpp file")
    ap.add_argument("--out", help="the file to render (sets RENDER_FILE in a copy)")
    ap.add_argument("--cfgfile", help="the reaper.ini to use (default: a new empty one)")
    ap.add_argument("--reaper", default=shutil.which("reaper") or "reaper")
    ap.add_argument("--no-xvfb", action="store_true", help="do not wrap in xvfb-run")
    ap.add_argument("--timeout", type=int, default=600, help="seconds (default 600)")
    ap.add_argument("--dry-run", action="store_true", help="print the command only")
    args = ap.parse_args(argv)

    src = os.path.abspath(args.project)
    with open(src, encoding="utf-8", errors="replace") as f:
        root = rpp.parse(f.read())
    out = os.path.abspath(args.out) if args.out else None
    if out:
        set_render_file(root, out)
    # The copy goes next to the original, so relative media paths still resolve.
    fd, copy = tempfile.mkstemp(suffix=".rpp", prefix=".render-", dir=os.path.dirname(src))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(rpp.serialize(root))
    tmp = tempfile.mkdtemp(prefix="reaper-cfg-")
    cfg = args.cfgfile or os.path.join(tmp, "reaper.ini")
    if not args.cfgfile:
        open(cfg, "w").close()
    cmd = command(args.reaper, copy, cfg, not args.no_xvfb)
    try:
        if args.dry_run:
            print(" ".join(cmd))
            return
        if not args.no_xvfb and not shutil.which("xvfb-run"):
            ap.exit(1, "rpp_render: xvfb-run is not on PATH (install xvfb, or use --no-xvfb)\n")
        r = subprocess.run(cmd, timeout=args.timeout)
        if r.returncode != 0:
            ap.exit(1, f"rpp_render: reaper exited with code {r.returncode}\n")
        if out and not os.path.exists(out):
            ap.exit(1, f"rpp_render: reaper wrote no file at {out}\n")
        print(out or rpp.summary(root)["render"]["file"])
    finally:
        os.remove(copy)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
