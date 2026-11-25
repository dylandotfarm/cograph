import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

from tests.helpers import SCRIPTS, SVG_NS, fixture

import json
from svg_build import build_svg
from svg_export import (ExportError, actions_command, export_options, export_type,
                        flags_command, inkscape_version, run_export)

HAS_INKSCAPE = shutil.which("inkscape") is not None
NO_INKSCAPE = "inkscape is not on PATH"


class CommandTest(unittest.TestCase):
    def test_png_flags(self):
        opts = export_options("out.png", "png", dpi=192)
        self.assertEqual(flags_command("in.svg", opts), [
            "inkscape", "--export-type=png", "--export-area-page", "--export-dpi=192",
            "--export-filename=out.png", "in.svg"])

    def test_png_actions(self):
        opts = export_options("out.png", "png", dpi=192)
        self.assertEqual(actions_command("in.svg", opts), [
            "inkscape",
            "--actions=export-type:png;export-area-page;export-dpi:192;export-filename:out.png;export-do",
            "in.svg"])

    def test_one_layer(self):
        opts = export_options("logo.png", "png", object_id="Logo", area="page", background="#000000",
                              background_opacity=0)
        self.assertEqual(flags_command("in.svg", opts)[1:-1], [
            "--export-type=png", "--export-area-page", "--export-id=Logo", "--export-id-only",
            "--export-background=#000000", "--export-background-opacity=0", "--export-filename=logo.png"])
        self.assertIn("export-id:Logo;export-id-only;", actions_command("in.svg", opts)[1])

    def test_object_area_is_default_with_id(self):
        opts = export_options("logo.png", "png", object_id="Logo", id_only=False)
        self.assertEqual(flags_command("in.svg", opts)[1:-1], [
            "--export-type=png", "--export-id=Logo", "--export-filename=logo.png"])

    def test_pdf_and_outlines(self):
        opts = export_options("out.pdf", "pdf", text_to_path=True, pdf_version="1.4")
        self.assertEqual(flags_command("in.svg", opts)[1:-1], [
            "--export-type=pdf", "--export-area-page", "--export-text-to-path",
            "--export-pdf-version=1.4", "--export-filename=out.pdf"])
        svg = flags_command("in.svg", export_options("o.svg", "svg", text_to_path=True))
        self.assertIn("--export-plain-svg", svg)
        self.assertIn("--export-text-to-path", svg)

    def test_errors(self):
        with self.assertRaises(ExportError):
            export_type("out.jpg")
        self.assertEqual(export_type("out.PNG"), "png")
        with self.assertRaises(ExportError):
            export_options("o.png", "png", area="object")
        with self.assertRaises(ExportError):
            actions_command("in.svg", export_options("a;b.png", "png"))

    def test_dry_run_cli(self):
        r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "svg_export.py"), "in.svg", "-o", "my out.png",
                            "--id", "Bar", "--area", "page", "--actions", "--dry-run", "--inkscape", "/nowhere/inkscape"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(),
                         "/nowhere/inkscape '--actions=export-type:png;export-area-page;export-id:Bar;"
                         "export-id-only;export-filename:my out.png;export-do' in.svg")

    def test_missing_inkscape(self):
        with self.assertRaises(ExportError) as ctx:
            run_export("in.svg", export_options("out.png", "png"), inkscape="/nowhere/inkscape")
        self.assertIn("not on PATH", str(ctx.exception))


FAKE_INKSCAPE = '''#!/bin/sh
# A fake Inkscape 1.2: it prints the version. It fails each export, unless FAKE_OK is set.
case "$1" in --version) echo "Inkscape 1.2.2 (b0a8486541, 2022-12-01)"; exit 0;; esac
for arg in "$@"; do
  case "$arg" in --export-filename=*) out="${arg#--export-filename=}";; esac
done
if [ -n "$FAKE_OK" ]; then echo new > "$out"; exit 0; fi
echo "fake export failure" >&2
exit 1
'''


class OutputSafetyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.svg = os.path.join(self.tmp, "art.svg")
        with open(self.svg, "w", encoding="utf-8") as f:
            f.write('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
        self.fake = os.path.join(self.tmp, "inkscape")
        with open(self.fake, "w", encoding="utf-8") as f:
            f.write(FAKE_INKSCAPE)
        os.chmod(self.fake, 0o755)

    def run_cli(self, *args, ok=False):
        env = dict(os.environ, FAKE_OK="1") if ok else None
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "svg_export.py"), *args],
                              capture_output=True, text=True, cwd=self.tmp, env=env)

    def test_good_export_replaces_the_old_output(self):
        out = os.path.join(self.tmp, "art.png")
        with open(out, "wb") as f:
            f.write(b"old")
        r = self.run_cli("art.svg", "-o", out, "--inkscape", self.fake, ok=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(out, "rb") as f:
            self.assertEqual(f.read(), b"new\n")
        self.assertEqual(sorted(os.listdir(self.tmp)), ["art.png", "art.svg", "inkscape"])

    def test_refuses_output_that_is_the_input(self):
        for out in ("art.svg", "./art.svg", self.svg):
            with self.subTest(out=out):
                r = self.run_cli("art.svg", "-o", out, "--inkscape", self.fake)
                self.assertEqual(r.returncode, 2)
                self.assertIn("is the input file", r.stderr)
                self.assertTrue(os.path.exists(self.svg))
        r = self.run_cli("art.svg", "-o", "art.svg", "--dry-run")
        self.assertEqual(r.returncode, 2)

    def test_failed_export_keeps_the_old_output(self):
        out = os.path.join(self.tmp, "art.png")
        with open(out, "wb") as f:
            f.write(b"old")
        r = self.run_cli("art.svg", "-o", out, "--inkscape", self.fake)
        self.assertEqual(r.returncode, 2)
        self.assertIn("fake export failure", r.stderr)
        with open(out, "rb") as f:
            self.assertEqual(f.read(), b"old")
        self.assertEqual(sorted(os.listdir(self.tmp)), ["art.png", "art.svg", "inkscape"])


@unittest.skipUnless(HAS_INKSCAPE, NO_INKSCAPE)
class InkscapeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        with open(fixture("lower_third.json"), encoding="utf-8") as f:
            self.svg = os.path.join(self.tmp, "lower_third.svg")
            with open(self.svg, "w", encoding="utf-8") as out:
                out.write(build_svg(json.load(f)))

    def export(self, name, **kw):
        out = os.path.join(self.tmp, name)
        actions = kw.pop("actions", False)
        opts = export_options(out, export_type(out), **kw)
        run_export(self.svg, opts, kw.get("object_id"), build=actions_command if actions else flags_command)
        return out

    def png_size(self, path):
        with open(path, "rb") as f:
            head = f.read(24)
        self.assertEqual(head[:8], b"\x89PNG\r\n\x1a\n")
        return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")

    def test_version_is_1x(self):
        self.assertGreaterEqual(inkscape_version(), (1, 0))

    def test_png_page_at_dpi(self):
        self.assertEqual(self.png_size(self.export("page.png", dpi=48)), (960, 540))

    def test_png_with_actions(self):
        self.assertEqual(self.png_size(self.export("page2.png", dpi=48, actions=True)), (960, 540))

    def test_one_layer_object_area(self):
        w, h = self.png_size(self.export("dot.png", object_id="Dot"))
        self.assertLess(w, 40)
        self.assertLess(h, 40)

    def test_pdf(self):
        with open(self.export("page.pdf", text_to_path=True), "rb") as f:
            self.assertEqual(f.read(5), b"%PDF-")

    def test_plain_svg_outlines(self):
        root = ET.parse(self.export("outlines.svg", text_to_path=True)).getroot()
        self.assertEqual(root.findall(f".//{SVG_NS}text"), [])


if __name__ == "__main__":
    unittest.main()
