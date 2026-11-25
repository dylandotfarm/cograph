import json
import os
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

from tests.helpers import SCRIPTS, SVG_NS, INK_NS, fixture

import svg_build
from svg_build import SpecError, build_svg, make_id


def load_spec():
    with open(fixture("lower_third.json"), encoding="utf-8") as f:
        return json.load(f)


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.text = build_svg(load_spec())
        self.root = ET.fromstring(self.text)

    def layers(self):
        return [g for g in self.root if g.tag == SVG_NS + "g"]

    def test_root_has_size_and_viewbox(self):
        self.assertEqual(self.root.get("width"), "1920")
        self.assertEqual(self.root.get("height"), "1080")
        self.assertEqual(self.root.get("viewBox"), "0 0 1920 1080")
        self.assertEqual(self.root.find(SVG_NS + "title").text, "Lower third: Ana Ruiz")

    def test_layers_are_named_groups(self):
        layers = self.layers()
        self.assertEqual([g.get("id") for g in layers], ["Guides", "Bar", "Text", "Bar_2"])
        self.assertEqual([g.get(INK_NS + "label") for g in layers], ["Guides", "Bar", "Text", "Bar"])
        self.assertTrue(all(g.get(INK_NS + "groupmode") == "layer" for g in layers))
        self.assertEqual(layers[3].get("data-name"), "Bar")
        self.assertEqual(layers[0].get("style"), "display:none")
        self.assertEqual(layers[0].get("{http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd}insensitive"), "true")

    def test_names_become_illustrator_ids(self):
        group = self.root.find(f".//{SVG_NS}g[@data-name='Name & role']")
        self.assertEqual(group.get("id"), "Name___role")
        self.assertEqual(group.get(INK_NS + "label"), "Name & role")
        safe = self.root.find(f".//{SVG_NS}rect[@data-name='Title safe']")
        self.assertEqual(safe.get("id"), "Title_safe")
        self.assertEqual(make_id("01 Logo"), "_01_Logo")

    def test_colors_are_srgb_hex(self):
        for el in self.root.iter():
            for prop in ("fill", "stroke", "stop-color"):
                v = el.get(prop)
                if v and v != "none" and not v.startswith("url("):
                    self.assertRegex(v, r"^#[0-9a-f]{6}$", f"{el.tag} {prop}")
        self.assertEqual(self.root.find(f".//{SVG_NS}rect[@id='Title_safe']").get("stroke"), "#00ffff")
        self.assertEqual(self.root.find(f".//{SVG_NS}circle").get("fill"), "#ffffff")
        role = self.root.find(f".//{SVG_NS}text[@id='Role']")
        self.assertEqual(role.get("fill"), "#ffffff")
        self.assertEqual(role.get("fill-opacity"), "0.8")
        stops = self.root.findall(f".//{SVG_NS}stop")
        self.assertEqual(stops[1].get("stop-opacity"), "0")

    def test_text_stays_text(self):
        name = self.root.find(f".//{SVG_NS}text[@id='Name']")
        self.assertEqual(name.text, "Ana Ruiz")
        self.assertEqual(name.get("font-family"), "Inter")
        self.assertEqual(name.get("font-weight"), "700")
        spans = self.root.findall(f".//{SVG_NS}text[@id='Role']/{SVG_NS}tspan")
        self.assertEqual([s.text for s in spans], ["Director of Photography", "Studio Norte"])
        self.assertEqual(spans[1].get("dy"), "35")
        # The indent must not add whitespace inside <text>: it would show as spaces.
        role = ET.tostring(self.root.find(f".//{SVG_NS}text[@id='Role']"), encoding="unicode")
        self.assertNotIn("\n", role.strip())

    def test_no_style_block_and_no_external_refs(self):
        self.assertIsNone(self.root.find(f".//{SVG_NS}style"))
        self.assertNotIn("http://", self.text.replace("http://www.w3.org/2000/svg", "")
                         .replace("http://www.inkscape.org/namespaces/inkscape", "")
                         .replace("http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd", ""))

    def test_gradient_reference(self):
        bar = self.root.find(f".//{SVG_NS}rect[@id='Bar_fill']")
        self.assertEqual(bar.get("fill"), "url(#barFade)")
        self.assertEqual(bar.get("rx"), "6")
        self.assertIsNotNone(self.root.find(f"{SVG_NS}defs/{SVG_NS}linearGradient[@id='barFade']"))

    def test_output_passes_the_check(self):
        import svg_check
        self.assertEqual([w.line() for w in svg_check.check_svg(self.text)], [])


class SpecErrorTest(unittest.TestCase):
    def base(self, **extra):
        spec = {"width": 100, "height": 100, "layers": [{"name": "A", "children": []}]}
        spec.update(extra)
        return spec

    def test_bad_specs(self):
        cases = [
            ({"width": None}, "width and height"),
            ({"layers": []}, "layers"),
            ({"layers": [{"children": []}]}, "needs a name"),
            ({"layers": [{"name": "A", "children": [{"type": "star"}]}]}, "unknown type"),
            ({"layers": [{"name": "A", "children": [{"type": "rect", "x": 0}]}]}, "needs 'y'"),
            ({"layers": [{"name": "A", "children": [{"type": "circle", "cx": 1, "cy": 1, "r": 1, "fill": "hsl(0,0%,0%)"}]}]}, "not a hex"),
            ({"layers": [{"name": "A", "children": [{"type": "path", "d": "M0 0", "fill": "url(#nope)"}]}]}, "no gradient"),
            ({"layers": [{"name": "A", "id": "x"}, {"name": "B", "id": "x"}]}, "two times"),
            ({"unit": "furlong"}, "spec.unit"),
            ({"layers": [{"name": "A", "children": [{"type": "text", "x": 0, "y": 0, "fontSize": "2em",
                                                     "text": ["a", "b"]}]}]}, "needs a size in px"),
            ({"layers": [{"name": "A", "children": [{"type": "text", "x": 0, "y": 0, "lineHeight": "2",
                                                     "text": ["a", "b"]}]}]}, "lineHeight"),
        ]
        for extra, message in cases:
            with self.subTest(message=message):
                with self.assertRaises(SpecError) as ctx:
                    build_svg(self.base(**extra))
                self.assertIn(message, str(ctx.exception))

    def test_string_font_size_on_lines(self):
        text = {"type": "text", "x": 0, "y": 0, "fontSize": "20px", "text": ["a", "b"]}
        root = ET.fromstring(build_svg(self.base(layers=[{"name": "A", "children": [text]}])))
        el = root.find(f".//{SVG_NS}text")
        self.assertEqual(el.get("font-size"), "20px")
        self.assertEqual(el.findall(SVG_NS + "tspan")[1].get("dy"), "24")

    def test_units(self):
        root = ET.fromstring(build_svg(self.base(width=210, height=297, unit="mm")))
        self.assertEqual(root.get("width"), "210mm")
        self.assertEqual(root.get("viewBox"), "0 0 210 297")


class CliTest(unittest.TestCase):
    def test_cli_writes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "out.svg")
            r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "svg_build.py"), fixture("lower_third.json"), "-o", out],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(ET.parse(out).getroot().get("viewBox"), "0 0 1920 1080")

    def test_cli_reports_spec_error(self):
        r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "svg_build.py"), "-"],
                           input='{"width": 1}', capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("error:", r.stderr)


if __name__ == "__main__":
    unittest.main()
