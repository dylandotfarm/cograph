"""Tests for the structural checks and the check_fcpxml.py command.

The FCPXML 1.15 DTD is not on this machine, so these checks take its place.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from tests.helpers import FIXTURES, SCRIPTS

from fcpxml_build import build_fcpxml
from fcpxml_parse import load
from fcpxml_validate import check

EDIT = json.loads((FIXTURES / "edit.json").read_text(encoding="utf-8"))


def fresh() -> ET.Element:
    return ET.fromstring(ET.tostring(build_fcpxml(EDIT)))


def spine(root: ET.Element) -> ET.Element:
    return root.find("library/event/project/sequence/spine")


class CheckTest(unittest.TestCase):
    def assertError(self, root: ET.Element, text: str, version: str | None = None):
        errors = check(root, version)
        self.assertTrue(any(text in e for e in errors), f"no error with {text!r} in {errors}")

    def test_fixtures_pass(self):
        self.assertEqual(check(load(FIXTURES / "expected.fcpxml"), "1.15"), [])
        self.assertEqual(check(load(FIXTURES / "fcp_export_1_11.fcpxml")), [])
        self.assertEqual(check(load(FIXTURES / "review.fcpxmld")), [])

    def test_version(self):
        root = fresh()
        self.assertError(root, "not '1.14'", "1.14")
        root.set("version", "1.16")
        self.assertError(root, "is not one of")

    def test_time_off_the_frame_grid(self):
        root = fresh()
        spine(root)[2].set("duration", "1/2s")
        self.assertError(root, "not on a frame boundary")

    def test_marker_off_the_frame_grid(self):
        root = fresh()
        spine(root)[1].find("marker").set("start", "1519603086/30000s")
        self.assertError(root, "not on a frame boundary")

    def test_hole_and_overlap_in_the_spine(self):
        root = fresh()
        gap = spine(root)[2]
        spine(root).remove(gap)
        self.assertError(root, "there is a hole")
        root = fresh()
        spine(root)[3].set("offset", spine(root)[2].get("offset"))
        self.assertError(root, "there is an overlap")

    def test_sequence_duration(self):
        root = fresh()
        root.find(".//sequence").set("duration", "10s")
        self.assertError(root, "the sequence duration")

    def test_element_order(self):
        root = fresh()
        title = spine(root)[0]
        text = title.find("text")
        title.remove(text)
        title.append(text)
        self.assertError(root, "<text> is after")

    def test_bad_refs(self):
        root = fresh()
        spine(root)[1].set("ref", "r99")
        self.assertError(root, "has no resource")
        root = fresh()
        root.find(".//text-style[@ref]").set("ref", "ts9")
        self.assertError(root, "has no <text-style-def>")

    def test_asset_without_media_rep(self):
        root = fresh()
        asset = root.find("resources/asset")
        asset.remove(asset.find("media-rep"))
        self.assertError(root, "no <media-rep>")

    def test_marker_outside_the_item(self):
        root = fresh()
        spine(root)[3].find("marker").set("start", "0s")
        self.assertError(root, "not inside the item")

    def test_unknown_element_in_the_spine(self):
        root = fresh()
        ET.SubElement(spine(root), "marker", start="0s")
        self.assertError(root, "cannot be in the primary storyline")


class CommandTest(unittest.TestCase):
    def run_script(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(SCRIPTS / "check_fcpxml.py"), *args],
                              capture_output=True, text=True, check=False)

    def test_help(self):
        self.assertEqual(self.run_script("--help").returncode, 0)

    def test_pass_and_fail(self):
        self.assertEqual(self.run_script(str(FIXTURES / "expected.fcpxml"), "--version", "1.15").returncode, 0)
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.fcpxml"
            root = fresh()
            spine(root)[2].set("duration", "1/2s")
            ET.ElementTree(root).write(bad)
            result = self.run_script(str(bad))
            self.assertEqual(result.returncode, 1)
            self.assertIn("frame boundary", result.stdout)


@unittest.skipUnless(shutil.which("xmllint"), "xmllint is not installed")
class WellFormedTest(unittest.TestCase):
    """xmllint checks that the file is well-formed XML. It cannot check the DTD here."""

    def test_expected_fixture_is_well_formed(self):
        result = subprocess.run(["xmllint", "--noout", str(FIXTURES / "expected.fcpxml")],
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
