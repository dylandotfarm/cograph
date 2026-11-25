import os
import subprocess
import sys
import json
import tempfile
import unittest
import xml.etree.ElementTree as ET

from tests.helpers import SCRIPTS, SVG_NS, fixture

from svg_check import check_svg


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def codes(text):
    return sorted({w.code for w in check_svg(text)})


def wrap(body, root='width="100" height="100" viewBox="0 0 100 100"'):
    return f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" {root}>{body}</svg>'


class CheckTest(unittest.TestCase):
    def test_messy_fixture(self):
        with open(fixture("messy.svg"), encoding="utf-8") as f:
            found = codes(f.read())
        for code in ("no-viewbox", "external-css", "style-block", "filter", "filter-simple", "external-image",
                     "current-color", "color", "color-format", "script", "animation", "duplicate-id",
                     "unnamed-layer", "no-font"):
            self.assertIn(code, found)

    def test_clean_file_has_no_warnings(self):
        self.assertEqual(codes(wrap('<g id="Logo"><rect width="10" height="10" fill="#ff0000"/></g>')), [])

    def test_root_size(self):
        self.assertIn("no-size", codes(wrap("", 'viewBox="0 0 10 10"')))
        self.assertIn("percent-size", codes(wrap("", 'width="100%" height="100%" viewBox="0 0 10 10"')))
        self.assertIn("aspect", codes(wrap("", 'width="200" height="100" viewBox="0 0 100 100"')))
        self.assertNotIn("aspect", codes(wrap("", 'width="200mm" height="200mm" viewBox="0 0 100 100"')))

    def test_inherited_font_is_accepted(self):
        self.assertNotIn("no-font", codes(wrap('<g id="T" font-family="Inter"><text>Hi</text></g>')))
        self.assertIn("no-font", codes(wrap('<g id="T"><text>Hi</text></g>')))

    def test_elements(self):
        cases = {
            "foreign-object": '<foreignObject width="10" height="10"/>',
            "text-path": '<text font-family="Inter"><textPath href="#p">Hi</textPath></text>',
            "pattern": '<defs><pattern id="p" width="2" height="2"/></defs>',
            "external-use": '<use href="symbols.svg#star"/>',
            "css-var": '<rect width="1" height="1" style="fill:var(--brand)"/>',
            "font-face": '<style>@font-face { font-family: X; src: url(x.woff); }</style>',
        }
        for code, body in cases.items():
            with self.subTest(code=code):
                self.assertIn(code, codes(wrap(body)))

    def test_embedded_image_is_accepted(self):
        self.assertNotIn("external-image", codes(wrap('<image href="data:image/png;base64,AAAA" width="1" height="1"/>')))

    def test_not_svg(self):
        self.assertEqual(codes("<html/>"), ["not-svg"])


class FixTest(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "svg_check.py"), *args],
                              capture_output=True, text=True)

    def test_fix_messy(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "fixed.svg")
            r = self.run_cli(fixture("messy.svg"), "--fix", out, "--json")
            self.assertEqual(r.returncode, 1)
            left = {w["code"] for w in json.loads(r.stdout)}
            for code in ("no-viewbox", "script", "color-format"):
                self.assertNotIn(code, left)
            # The @import in the <style> block stays; the <?xml-stylesheet?> goes.
            self.assertNotIn("xml-stylesheet", read(out))
            # These need a person or a decision; --fix does not touch them.
            for code in ("style-block", "external-image", "filter", "color", "duplicate-id"):
                self.assertIn(code, left)
            root = ET.parse(out).getroot()
            self.assertEqual(root.tag, SVG_NS + "svg")
            self.assertEqual(root.get("viewBox"), "0 0 800 400")
            self.assertEqual(root.find(f".//{SVG_NS}rect").get("fill"), "#000080")
            styled = root.findall(f".//{SVG_NS}rect")[1].get("style")
            self.assertIn("fill:#ff0000", styled)
            self.assertIn("stroke:hsl(120, 50%, 50%)", styled)
            self.assertIsNone(root.find(f".//{SVG_NS}script"))
            self.assertIn("xlink:href", read(out))
            self.assertIn("removed a <script>", r.stderr)

    def test_viewbox_gives_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, out = os.path.join(tmp, "in.svg"), os.path.join(tmp, "out.svg")
            with open(src, "w", encoding="utf-8") as f:
                f.write(wrap('<g id="A"/>', 'viewBox="0 0 640 360"'))
            self.assertEqual(self.run_cli(src).returncode, 1)
            r = self.run_cli(src, "--fix", out)
            self.assertEqual(r.returncode, 0, r.stdout)
            root = ET.parse(out).getroot()
            self.assertEqual((root.get("width"), root.get("height")), ("640", "360"))

    def test_bad_xml(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "bad.svg")
            with open(src, "w") as f:
                f.write("<svg")
            self.assertEqual(self.run_cli(src).returncode, 2)


if __name__ == "__main__":
    unittest.main()
