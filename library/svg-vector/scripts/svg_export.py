"""Export an SVG to PNG, PDF or plain SVG with Inkscape 1.x, headless.

Usage:
  python svg_export.py in.svg -o out.png --dpi 192
  python svg_export.py in.svg -o logo.png --id Logo --area page
  python svg_export.py in.svg -o out.pdf --text-to-path
  python svg_export.py in.svg -o outlines.svg --text-to-path
  python svg_export.py in.svg -o out.png --actions --dry-run

The script makes one Inkscape command, prints it, and runs it. --dry-run
prints the command and does not run it. --actions writes the command as one
`--actions="...;export-do"` string in place of the export flags. The two
forms do the same export.

The script refuses an output that is the same file as the input. Inkscape
writes to a temporary file in the folder of the output, and the script moves
it to the output only when the export succeeds. A failed export does not
change the old output.

The script needs Inkscape 1.0 or later. Inkscape 0.92 uses different flags
(`--export-png`, `-z`), and the script stops with an error for it.
"""
import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

TYPES = ("png", "pdf", "svg", "eps", "ps")
AREAS = ("page", "drawing", "object")


class ExportError(RuntimeError):
    pass


def export_type(output, given=None):
    kind = given or os.path.splitext(output)[1].lstrip(".").lower()
    if kind not in TYPES:
        raise ExportError(f"cannot find the export type of {output!r}; use --type {'|'.join(TYPES)}")
    return kind


def export_options(output, kind, *, dpi=None, width=None, height=None, object_id=None,
                   id_only=True, area=None, background=None, background_opacity=None,
                   text_to_path=False, pdf_version=None):
    """Return the export options as an ordered list of (name, value).

    The names are the same for the flags and for the actions. A value of
    True is a switch (a flag with no value, or a Bool action).
    """
    opts = [("export-type", kind)]
    if area is None:
        area = "object" if object_id else "page"
    if area not in AREAS:
        raise ExportError(f"area must be one of {', '.join(AREAS)}")
    if area == "object" and not object_id:
        raise ExportError("area 'object' needs an id")
    if area == "page":
        opts.append(("export-area-page", True))
    elif area == "drawing":
        opts.append(("export-area-drawing", True))
    if object_id:
        opts.append(("export-id", object_id))
        if id_only:
            opts.append(("export-id-only", True))
    if dpi is not None:
        opts.append(("export-dpi", f"{dpi:g}"))
    if width is not None:
        opts.append(("export-width", str(int(width))))
    if height is not None:
        opts.append(("export-height", str(int(height))))
    if background:
        opts.append(("export-background", background))
    if background_opacity is not None:
        opts.append(("export-background-opacity", f"{background_opacity:g}"))
    if text_to_path:
        opts.append(("export-text-to-path", True))
    if kind == "svg":
        opts.append(("export-plain-svg", True))
    if pdf_version:
        opts.append(("export-pdf-version", pdf_version))
    opts.append(("export-filename", output))
    return opts


def flags_command(svg, opts, inkscape="inkscape"):
    """inkscape --export-type=png --export-dpi=96 --export-filename=out.png in.svg"""
    args = [inkscape]
    for name, value in opts:
        args.append(f"--{name}" if value is True else f"--{name}={value}")
    return args + [svg]


def actions_command(svg, opts, inkscape="inkscape"):
    """inkscape --actions="export-type:png;export-dpi:96;export-filename:out.png;export-do" in.svg"""
    for name, value in opts:
        if value is not True and ";" in value:
            raise ExportError(f"the value of {name} has ';'; use the export flags, not --actions")
    parts = [name if value is True else f"{name}:{value}" for name, value in opts]
    return [inkscape, "--actions=" + ";".join(parts + ["export-do"]), svg]


def inkscape_version(inkscape="inkscape"):
    """Return the version of Inkscape as a tuple of ints, for example (1, 2, 2)."""
    r = subprocess.run([inkscape, "--version"], capture_output=True, text=True, timeout=60)
    m = re.search(r"Inkscape\s+(\d+)\.(\d+)(?:\.(\d+))?", r.stdout + r.stderr)
    if not m:
        raise ExportError(f"cannot read the Inkscape version from: {r.stdout.strip() or r.stderr.strip()}")
    return tuple(int(g or 0) for g in m.groups())


def svg_ids(svg):
    return {el.get("id") for el in ET.parse(svg).getroot().iter() if el.get("id")}


def same_file(a, b):
    """Return True when the two paths name the same file."""
    if os.path.exists(a) and os.path.exists(b):
        return os.path.samefile(a, b)
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def check_paths(svg, output):
    if same_file(svg, output):
        raise ExportError(f"the output {output!r} is the input file; give a different output")


def with_filename(opts, path):
    return [(name, path if name == "export-filename" else value) for name, value in opts]


def run_export(svg, opts, object_id=None, inkscape="inkscape", build=flags_command):
    """Check the input, run Inkscape, and check the output.

    Inkscape writes to a temporary file in the folder of the output. The
    script moves the temporary file to the output only when the export
    succeeds. Thus a failed export does not remove an old output.
    """
    output = dict(opts)["export-filename"]
    check_paths(svg, output)
    if shutil.which(inkscape) is None:
        raise ExportError(f"{inkscape} is not on PATH")
    version = inkscape_version(inkscape)
    if version < (1, 0):
        raise ExportError(f"Inkscape {'.'.join(map(str, version))} is older than 1.0; the export flags are different")
    if object_id and object_id not in svg_ids(svg):
        raise ExportError(f"the SVG has no element with id {object_id!r}")
    folder = os.path.dirname(os.path.abspath(output))
    fd, temp = tempfile.mkstemp(prefix=".svg_export-", suffix=os.path.splitext(output)[1], dir=folder)
    os.close(fd)
    try:
        r = subprocess.run(build(svg, with_filename(opts, temp), inkscape),
                           capture_output=True, text=True, timeout=600)
        if r.returncode != 0 or os.path.getsize(temp) == 0:
            raise ExportError(f"Inkscape did not write {output} (exit {r.returncode}): {r.stderr.strip()}")
        os.replace(temp, output)
    finally:
        if os.path.exists(temp):
            os.remove(temp)
    return r


def main(argv=None):
    p = argparse.ArgumentParser(description="Export an SVG with Inkscape 1.x (PNG, PDF, plain SVG).")
    p.add_argument("svg", help="the SVG file")
    p.add_argument("-o", "--output", required=True, help="the output file; the extension sets the type")
    p.add_argument("--type", choices=TYPES, help="the export type, when the extension does not show it")
    p.add_argument("--dpi", type=float, help="the resolution of a PNG, and of rasterized filters in a PDF (default 96)")
    p.add_argument("--width", type=int, help="the PNG width in pixels (Inkscape keeps the aspect)")
    p.add_argument("--height", type=int, help="the PNG height in pixels")
    p.add_argument("--id", dest="object_id", help="export only the layer or object with this id")
    p.add_argument("--show-all", action="store_true", help="with --id: do not hide the other objects in the area")
    p.add_argument("--area", choices=AREAS, help="page (default), drawing, or object (default with --id)")
    p.add_argument("--background", help="the PNG background color, for example #ffffff")
    p.add_argument("--background-opacity", type=float, help="the PNG background opacity, 0 to 1")
    p.add_argument("--text-to-path", action="store_true", help="change text to outlines (PDF, PS, EPS, SVG)")
    p.add_argument("--pdf-version", choices=("1.4", "1.5"), help="the PDF version (Inkscape default 1.5)")
    p.add_argument("--actions", action="store_true", help="use one --actions string, not the export flags")
    p.add_argument("--inkscape", default="inkscape", help="the Inkscape program (default: inkscape)")
    p.add_argument("--dry-run", action="store_true", help="print the command and do not run it")
    args = p.parse_args(argv)
    try:
        kind = export_type(args.output, args.type)
        opts = export_options(
            args.output, kind, dpi=args.dpi, width=args.width, height=args.height,
            object_id=args.object_id, id_only=not args.show_all, area=args.area,
            background=args.background, background_opacity=args.background_opacity,
            text_to_path=args.text_to_path, pdf_version=args.pdf_version)
        check_paths(args.svg, args.output)
        build = actions_command if args.actions else flags_command
        print(shlex.join(build(args.svg, opts, args.inkscape)))
        if not args.dry_run:
            run_export(args.svg, opts, args.object_id, args.inkscape, build)
            print(f"wrote {args.output}")
    except (ExportError, OSError, ET.ParseError, subprocess.TimeoutExpired) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
