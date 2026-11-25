"""Tests for the FCPXML writer and the write_fcpxml.py command."""

import copy
import json
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path

from tests.helpers import FIXTURES, SCRIPTS

from fcpxml_build import EditError, build_fcpxml, to_string
from fcpxml_time import on_grid, parse_time
from fcpxml_validate import check

EDIT = json.loads((FIXTURES / "edit.json").read_text(encoding="utf-8"))


def build(edit: dict, version: str = "1.15") -> ET.Element:
    return ET.fromstring(to_string(build_fcpxml(edit, version)).split("\n", 2)[2])


class WriteTest(unittest.TestCase):
    def test_matches_the_expected_fixture(self):
        text = to_string(build_fcpxml(EDIT))
        self.assertEqual(text, (FIXTURES / "expected.fcpxml").read_text(encoding="utf-8"))

    def test_header_and_version(self):
        text = to_string(build_fcpxml(EDIT))
        self.assertTrue(text.startswith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n'))
        self.assertEqual(build(EDIT).get("version"), "1.15")
        self.assertEqual(build(EDIT, "1.11").get("version"), "1.11")
        with self.assertRaises(EditError):
            build_fcpxml(EDIT, "2.0")

    def test_passes_the_checks(self):
        self.assertEqual(check(build(EDIT), "1.15"), [])

    def test_structure(self):
        root = build(EDIT)
        self.assertEqual([el.tag for el in root], ["resources", "library"])
        self.assertEqual([el.tag for el in root.find("resources")], ["format", "asset", "asset", "effect"])
        for asset in root.iterfind("resources/asset"):
            self.assertEqual(asset.find("media-rep").get("kind"), "original-media")
        self.assertEqual(root.find("resources/asset/media-rep").get("src"), "file:///Volumes/Media/Day%201/A001_C003.mov")
        spine = root.find("library/event/project/sequence/spine")
        self.assertEqual([el.tag for el in spine], ["title", "asset-clip", "gap", "asset-clip", "asset-clip"])

    def test_spine_is_contiguous_and_on_frame_boundaries(self):
        root = build(EDIT)
        rate = Fraction(30000, 1001)
        seq = root.find("library/event/project/sequence")
        at = parse_time(seq.get("tcStart"))
        self.assertEqual(at * rate, 108000)
        for el in seq.find("spine"):
            self.assertEqual(parse_time(el.get("offset")), at)
            for name in ("offset", "start", "duration"):
                self.assertTrue(on_grid(parse_time(el.get(name)), rate), f"{el.tag} {name}")
            at += parse_time(el.get("duration"))
        self.assertEqual(at - parse_time(seq.get("tcStart")), parse_time(seq.get("duration")))

    def test_source_timecode_and_frame_counts(self):
        spine = build(EDIT).find("library/event/project/sequence/spine")
        rate = Fraction(30000, 1001)
        first = spine[1]
        # in "14:03:22:10" is the source timecode.
        self.assertEqual(parse_time(first.get("start")) * rate, ((14 * 60 + 3) * 60 + 22) * 30 + 10)
        self.assertEqual(parse_time(first.get("duration")) * rate, 110)
        # in 300 counts from the first frame of the media, 14:03:20:00.
        last = spine[4]
        self.assertEqual(parse_time(last.get("start")) * rate, ((14 * 60 + 3) * 60 + 20) * 30 + 300)

    def test_markers(self):
        spine = build(EDIT).find("library/event/project/sequence/spine")
        title = spine[0]
        self.assertEqual([c.tag for c in title], ["text", "text-style-def", "chapter-marker"])
        wide = spine[3]
        kinds = [(m.tag, m.get("value"), m.get("completed")) for m in wide]
        self.assertEqual(kinds, [("marker", "Grade", "0"), ("chapter-marker", "Product", None)])
        self.assertEqual(spine[4].find("marker").get("completed"), "1")
        for marker in spine.iter("marker"):
            self.assertEqual(marker.get("duration"), "1001/30000s")

    def test_drop_frame(self):
        edit = dict(EDIT, drop_frame=True, tc_start="01:00:00;00")
        seq = build(edit).find("library/event/project/sequence")
        self.assertEqual(seq.get("tcFormat"), "DF")
        self.assertEqual(parse_time(seq.get("tcStart")) * Fraction(30000, 1001), 107892)
        with self.assertRaises(EditError):
            build_fcpxml(dict(EDIT, fps=25, drop_frame=True))

    def test_integer_rate_and_custom_format(self):
        edit = {"fps": 25, "width": 1080, "height": 1350,
                "clips": [{"media": "/m/a.mov", "in": 0, "out": 50}]}
        root = build(edit)
        fmt = root.find("resources/format")
        self.assertIsNone(fmt.get("name"))
        self.assertEqual(fmt.get("frameDuration"), "100/2500s")
        self.assertEqual(root.find(".//asset-clip").get("duration"), "2s")
        self.assertEqual(check(root), [])


class ErrorTest(unittest.TestCase):
    def edit_with(self, **clip) -> dict:
        edit = copy.deepcopy(EDIT)
        edit["clips"][3].update(clip)
        return edit

    def test_errors(self):
        cases = {
            "rate": self.edit_with(fps=25),
            "out before in": self.edit_with(**{"in": 100, "out": 100}),
            "relative path": self.edit_with(media="clips/b.mov"),
            "marker outside": self.edit_with(markers=[{"at": 500}]),
            "marker kind": self.edit_with(markers=[{"at": 1, "kind": "red"}]),
            "no fps": {k: v for k, v in EDIT.items() if k != "fps"},
            "no clips": dict(EDIT, clips=[]),
            "sequence marker after the end": dict(EDIT, markers=[{"at": 5000}]),
        }
        for name, edit in cases.items():
            with self.subTest(name), self.assertRaises(EditError):
                build_fcpxml(edit)

    def test_in_before_media_start(self):
        with self.assertRaises(EditError):
            build_fcpxml(self.edit_with(media_tc="01:00:00:00", **{"in": "00:59:59:00", "out": "01:00:01:00"}))


class CommandTest(unittest.TestCase):
    def run_script(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(SCRIPTS / "write_fcpxml.py"), *args],
                              capture_output=True, text=True, check=False)

    def test_help(self):
        result = self.run_script("--help")
        self.assertEqual(result.returncode, 0)
        self.assertIn("JSON edit description", result.stdout)

    def test_writes_a_file_and_a_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "promo.fcpxml"
            self.assertEqual(self.run_script(str(FIXTURES / "edit.json"), str(out)).returncode, 0)
            self.assertEqual(ET.parse(out).getroot().get("version"), "1.15")
            bundle = Path(tmp) / "promo.fcpxmld"
            result = self.run_script(str(FIXTURES / "edit.json"), str(bundle), "--version", "1.13")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(ET.parse(bundle / "Info.fcpxml").getroot().get("version"), "1.13")

    def test_bad_edit_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text(json.dumps({"fps": 25, "clips": [{"media": "a.mov", "in": 0, "out": 5}]}))
            result = self.run_script(str(bad), "-")
            self.assertEqual(result.returncode, 2)
            self.assertIn("not absolute", result.stderr)


if __name__ == "__main__":
    unittest.main()
