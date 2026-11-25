"""Shared helpers for the usd-edit CLI scripts."""

from __future__ import annotations

import json
import sys
from typing import Any, Callable

from usdedit import UsdEditError


def vec3(text: str) -> list[float]:
    """Read "x,y,z" from the command line."""
    parts = text.split(",")
    if len(parts) != 3:
        raise ValueError(f"expected x,y,z, not {text!r}")
    return [float(p) for p in parts]


def run(main: Callable[[], dict[str, Any]]) -> int:
    """Run a command, print its result as JSON, and return the exit code."""
    try:
        result = main()
    except (UsdEditError, ValueError, OSError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0
