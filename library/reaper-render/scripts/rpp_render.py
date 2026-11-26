"""Render a REAPER project with REAPER, with no screen (headless).

Usage: python rpp_render.py project.rpp [--out mix.wav] [--cfgfile reaper.ini]
                            [--no-xvfb] [--timeout 600] [--dry-run]

The script copies the project and runs REAPER on the copy:
  xvfb-run -a reaper -newinst -nosplash -ignoreerrors -cfgfile <ini> -renderproject <copy>
REAPER renders with the render settings of the project and then exits.
With --out, the copy has RENDER_FILE set to that file and an empty
RENDER_PATTERN. With no --out, the copy has `$project` in RENDER_PATTERN
changed to the name of the original project, not the name of the copy.
Without --cfgfile, the script makes an empty reaper.ini in a temporary folder,
so the render does not use or change the configuration of the person.
"""
import argparse
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rpp  # noqa: E402


# The `$project` wildcard, but not a longer wildcard such as `$projectfolder`.
PROJECT_WILDCARD = re.compile(r"\$project(?![A-Za-z])", re.IGNORECASE)


def set_line(root, key, value):
    """Set the value of the line KEY in root, or add the line."""
    for child in root.children:
        if isinstance(child, list) and child and child[0] == key:
            child[1:] = [value]
            return
    root.children.insert(0, [key, value])


def set_render_file(root, out):
    """Make REAPER render to the file out.

    REAPER uses RENDER_FILE as a folder when RENDER_PATTERN is not empty.
    Thus the function also sets an empty RENDER_PATTERN.
    """
    set_line(root, "RENDER_FILE", out)
    set_line(root, "RENDER_PATTERN", "")


def keep_project_name(root, src):
    """Make the render name follow the original project, not the copy.

    REAPER resolves `$project` from the name of the file that it renders.
    That file is the temporary copy, so the function puts the name of the
    original project in RENDER_PATTERN. It returns the new pattern.
    """
    name = os.path.splitext(os.path.basename(src))[0]
    pattern = (root.get("RENDER_PATTERN") or [""])[0]
    if not pattern and not (root.get("RENDER_FILE") or [""])[0]:
        # With no file and no pattern, REAPER also uses the project name.
        pattern = name
    else:
        pattern = PROJECT_WILDCARD.sub(lambda m: name, pattern)
    if root.get("RENDER_PATTERN") is not None or pattern:
        set_line(root, "RENDER_PATTERN", pattern)
    return pattern


def run(cmd, timeout):
    """Run cmd and return its exit code, or None after the timeout.

    The command starts in a new process group. At the timeout, the function
    stops the full group: xvfb-run, Xvfb and REAPER.
    """
    p = subprocess.Popen(cmd, start_new_session=True)
    try:
        return p.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(p.pid, sig)
            except ProcessLookupError:
                break
            try:
                p.wait(timeout=5)
                break
            except subprocess.TimeoutExpired:
                continue
        return None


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
    else:
        keep_project_name(root, src)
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
        code = run(cmd, args.timeout)
        if code is None:
            ap.exit(1, f"rpp_render: reaper did not stop in {args.timeout} s; "
                       "the script stopped it (look for a dialog, or increase --timeout)\n")
        if code != 0:
            ap.exit(1, f"rpp_render: reaper exited with code {code}\n")
        if out and os.path.isdir(out):
            ap.exit(1, f"rpp_render: {out} is a folder, not a file; reaper wrote no file there\n")
        if out and not os.path.isfile(out):
            ap.exit(1, f"rpp_render: reaper wrote no file at {out}\n")
        render = rpp.summary(root)["render"]
        print(out or os.path.join(render["file"], render["pattern"]))
    finally:
        os.remove(copy)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
