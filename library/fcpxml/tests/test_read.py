"""Tests for the FCPXML reader and the read_fcpxml.py command."""

import json
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from tests.helpers import FIXTURES, SCRIPTS

from fcpxml_build import build_fcpxml
from fcpxml_parse import load, media_path, read

EDIT = json.loads((FIXTURES / "edit.json").read_text(encoding="utf-8"))


def by_name(project: dict) -> dict:
    return {item["name"]: item for item in project["items"]}


class ReadExportTest(unittest.TestCase):
    """An FCPXML 1.11 file in the form that Final Cut Pro exports."""

    def setUp(self):
        self.data = read(load(FIXTURES / "fcp_export_1_11.fcpxml"))
        self.project = self.data["projects"][0]

    def test_project(self):
        self.assertEqual(self.data["version"], "1.11")
        p = self.project
        self.assertEqual((p["event"], p["name"], p["fps"], p["width"]), ("Interview", "Interview cut 2", "25/1", 1920))
        self.assertEqual(p["duration_frames"], 750)

    def test_primary_and_connected_items(self):
        items = by_name(self.project)
        cam = items["Interview_CamA"]
        self.assertEqual(cam["media"], "/Users/edit/Movies/Interview Shoot/Interview_CamA.mov")
        self.assertEqual((cam["lane"], cam["source_in_frames"], cam["source_out_frames"]), (0, 3000, 3300))
        self.assertEqual(cam["sequence_in"]["timecode"], "01:00:00:00")
        broll = items["Broll_Street"]
        self.assertEqual((broll["lane"], broll["parent"]), (1, "Interview_CamA"))
        self.assertEqual(broll["sequence_in"]["frames"], 100)
        self.assertEqual(items["Music_Bed"]["lane"], -1)

    def test_clip_with_secondary_storyline(self):
        items = by_name(self.project)
        clip = items["Interview_CamA 2"]
        self.assertEqual(clip["kind"], "clip")
        self.assertEqual(clip["media"], "/Users/edit/Movies/Interview Shoot/Interview_CamA.mov")
        self.assertEqual(clip["sequence_in"]["frames"], 300)
        self.assertEqual(items["Broll_Street 2"]["sequence_in"]["timecode"], "01:00:17:00")
        self.assertEqual(items["Broll_Street 3"]["sequence_in"]["timecode"], "01:00:20:00")
        # The inner <video> of the clip is not a separate item.
        self.assertNotIn("video", [i["kind"] for i in self.project["items"]])

    def test_transition(self):
        kinds = [i["kind"] for i in self.project["items"] if i["lane"] == 0]
        self.assertEqual(kinds, ["asset-clip", "transition", "clip"])

    def test_markers_in_sequence_order(self):
        markers = [(m["kind"], m["value"], m["sequence_time"]["timecode"]) for m in self.project["markers"]]
        self.assertEqual(markers, [
            ("chapter", "Part one", "01:00:00:00"),
            ("marker", "Good answer", "01:00:01:00"),
            ("marker", "Street sign", "01:00:05:00"),
            ("todo", "Check sync", "01:00:22:00"),
        ])

    def test_bundle(self):
        data = read(load(FIXTURES / "review.fcpxmld"))
        self.assertEqual(data["version"], "1.10")
        self.assertEqual(len(data["projects"][0]["items"]), len(self.project["items"]))

    def test_not_fcpxml(self):
        with tempfile.TemporaryDirectory() as tmp:
            other = Path(tmp) / "x.xml"
            other.write_text("<xmeml version='5'/>")
            with self.assertRaises(ValueError):
                load(other)
            with self.assertRaises(ValueError):
                load(Path(tmp))


MIXED_RATE = """<?xml version="1.0" encoding="UTF-8"?>
<fcpxml version="1.11">
  <resources>
    <format id="r1" frameDuration="1001/30000s" width="1920" height="1080"/>
    <format id="r2" frameDuration="100/2500s" width="1920" height="1080"/>
    <asset id="r3" name="pal" start="0s" duration="10s" format="r2" hasVideo="1">
      <media-rep kind="original-media" src="file:///tmp/pal.mov"/>
    </asset>
  </resources>
  <project name="Mixed">
    <sequence format="r1" duration="2002/30000s" tcStart="0s" tcFormat="NDF">
      <spine>
        <asset-clip ref="r3" name="pal" offset="0s" start="41/25s" duration="2002/30000s"/>
      </spine>
    </sequence>
  </project>
</fcpxml>"""


class MixedRateTest(unittest.TestCase):
    def test_source_frames_use_the_rate_of_the_asset(self):
        project = read(ET.fromstring(MIXED_RATE))["projects"][0]
        clip = project["items"][0]
        self.assertEqual(project["fps"], "30000/1001")
        self.assertEqual(clip["source_in_frames"], 41)
        self.assertEqual(clip["sequence_out"]["frames"], 2)


class RoundTripTest(unittest.TestCase):
    def test_write_then_read(self):
        root = build_fcpxml(EDIT)
        project = read(ET.fromstring(ET.tostring(root)))["projects"][0]
        self.assertEqual((project["name"], project["event"], project["fps"]), ("Promo v3", "Spring campaign", "30000/1001"))
        clips = [i for i in project["items"] if i["kind"] == "asset-clip"]
        wide = clips[1]
        self.assertEqual((wide["source_in_frames"], wide["source_out_frames"]), (48, 168))
        self.assertEqual(wide["media"], "/Volumes/Media/Day 1/B002_C001.mov")
        frames = [(m["value"], m["sequence_time"]["frames"]) for m in project["markers"]]
        self.assertEqual(frames, [("Intro", 0), ("Logo reveal", 75), ("Grade", 185), ("Product", 200), ("Music out", 380)])
        self.assertEqual(project["items"][0]["text"], "Spring 2026")

    def test_media_path(self):
        self.assertEqual(media_path("file:///Users/a/My%20Clip.mov"), "/Users/a/My Clip.mov")
        self.assertEqual(media_path("https://x/y.mov"), "https://x/y.mov")
        self.assertIsNone(media_path(None))


class CommandTest(unittest.TestCase):
    def run_script(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(SCRIPTS / "read_fcpxml.py"), *args],
                              capture_output=True, text=True, check=False)

    def test_help(self):
        result = self.run_script("--help")
        self.assertEqual(result.returncode, 0)
        self.assertIn(".fcpxmld", result.stdout)

    def test_prints_json(self):
        result = self.run_script(str(FIXTURES / "expected.fcpxml"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["version"], "1.15")
        result = self.run_script("--markers", str(FIXTURES / "review.fcpxmld"))
        self.assertEqual(len(json.loads(result.stdout)["projects"][0]["markers"]), 4)

    def test_missing_file_exits_2(self):
        self.assertEqual(self.run_script("/no/such.fcpxml").returncode, 2)


if __name__ == "__main__":
    unittest.main()
