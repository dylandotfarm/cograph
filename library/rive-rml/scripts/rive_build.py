#!/usr/bin/env python3
"""Check, inspect, screenshot or publish a Rive CLI project with the Rive CLI.

The script first checks the RML structure with rml.py. Then it runs one mode of the Rive CLI
(rive.app/docs/cli/reference/commands) and prints one JSON report.

Usage:
    rive_build.py verify out/logo                    rive out/logo --verify --format=json
    rive_build.py inspect out/logo                   rive inspect out/logo --json
    rive_build.py screenshot out/logo shot.png --advance 1s --viewport 800x600
    rive_build.py publish out/logo                   rive out/logo --publish --format=json (needs rive login)
    rive_build.py verify out/logo --dry-run          print the command, run nothing

The script finds the CLI in $RIVE_BIN, then on PATH, then in ~/.rive/bin. It returns the exit
code of the CLI, or 127 when there is no CLI, or 1 when the RML check finds an error.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rml  # noqa: E402

# The exit codes of the Rive CLI, from the command reference.
EXIT_CODES = {
    0: "ok",
    1: "build errors, or a failure with no more specific code",
    2: "a flag that the CLI does not know or does not accept",
    3: "not signed in, or the session was rejected (run rive login)",
    6: "test cases failed",
    7: "a service could not be reached; it is safe to try again",
    8: "the CLI is older than the published minimum (run rive update)",
    9: "the Workspace used its monthly CLI allowance",
    10: "no Workspace is chosen (run rive workspace <id>)",
    127: "the Rive CLI is not installed",
}
ADVANCE_RE = re.compile(r"^\d+(\.\d+)?(s|ms)$|^\d+$")
VIEWPORT_RE = re.compile(r"^\d+x\d+$")


def find_rive() -> str | None:
    """Return the path of the rive command, or None."""
    env = os.environ.get("RIVE_BIN")
    if env and Path(env).is_file():
        return env
    found = shutil.which("rive")
    if found:
        return found
    home = Path.home() / ".rive" / "bin" / "rive"
    return str(home) if home.is_file() else None


def command(mode: str, project: Path, rive: str = "rive", png: Path | None = None,
            advance: str | None = None, viewport: str | None = None, artboard: str | None = None) -> list[str]:
    """Return the Rive CLI command line for the mode. Raise ValueError for a bad value."""
    folder = str(project)
    if mode == "verify":
        return [rive, folder, "--verify", "--format=json"]
    if mode == "publish":
        return [rive, folder, "--publish", "--format=json"]
    if mode == "inspect":
        cmd = [rive, "inspect", folder, "--json"]
        return cmd + [f"--artboard={artboard}"] if artboard else cmd
    if mode != "screenshot":
        raise ValueError(f"unknown mode {mode!r}")
    if png is None:
        raise ValueError("screenshot needs a PNG path")
    # The CLI resolves the path against the current folder, so give it an absolute path.
    cmd = [rive, folder, f"--screenshot={png.resolve()}"]
    if advance is not None:
        if not ADVANCE_RE.match(advance):
            raise ValueError(f"--advance {advance!r}: use frames (60), seconds (1s) or milliseconds (250ms)")
        cmd.append(f"--advance={advance}")
    if viewport is not None:
        if not VIEWPORT_RE.match(viewport):
            raise ValueError(f"--viewport {viewport!r}: use WIDTHxHEIGHT, for example 800x600")
        cmd.append(f"--viewport={viewport}")
    if artboard:
        cmd.append(f"--artboard={artboard}")
    return cmd


def parse_output(stdout: str) -> Any:
    """Return the JSON of the CLI output, or the text when it is not JSON."""
    text = stdout.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


def run(args: argparse.Namespace) -> tuple[int, dict[str, Any]]:
    project: Path = args.project
    report: dict[str, Any] = {"mode": args.mode, "project": str(project)}
    structure = rml.check([project])
    report["check"] = {"ok": structure["ok"], "errors": structure["errors"], "warnings": structure["warnings"]}
    rive = find_rive() or "rive"
    cmd = command(args.mode, project, rive, args.png, args.advance, args.viewport, args.artboard)
    report["command"] = cmd
    if not structure["ok"]:
        return 1, report
    if args.dry_run:
        return 0, report
    if find_rive() is None:
        report["exit"] = {"code": 127, "meaning": EXIT_CODES[127]}
        return 127, report
    if args.png is not None:
        args.png.resolve().parent.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "RIVE_NO_TUI": "1"}
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=args.timeout)
    report["exit"] = {"code": proc.returncode, "meaning": EXIT_CODES.get(proc.returncode, "unknown")}
    report["output"] = parse_output(proc.stdout)
    if proc.stderr.strip():
        report["log"] = proc.stderr.strip().splitlines()[-40:]
    if args.png is not None:
        report["png"] = str(args.png.resolve()) if args.png.resolve().is_file() else None
    return proc.returncode, report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mode", choices=["verify", "inspect", "screenshot", "publish"])
    parser.add_argument("project", type=Path, help="the project folder (it has rive.yaml)")
    parser.add_argument("png", type=Path, nargs="?", help="the PNG path for screenshot")
    parser.add_argument("--advance", default="1",
                        help="screenshot: the time before the capture (60, 1s, 250ms). The default is 1 frame")
    parser.add_argument("--viewport", help="screenshot: the size, WIDTHxHEIGHT")
    parser.add_argument("--artboard", help="the artboard to show or inspect")
    parser.add_argument("--timeout", type=float, default=300, help="seconds before the script stops the CLI")
    parser.add_argument("--dry-run", action="store_true", help="check the RML and print the command, run nothing")
    args = parser.parse_args(argv)
    try:
        code, report = run(args)
    except (ValueError, subprocess.TimeoutExpired) as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2))
    return code


if __name__ == "__main__":
    sys.exit(main())
