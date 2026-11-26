"""Tests of otio_ops.py on the OTIO fixture, and of the convert command. They need requirements.txt.

Run them from the skill folder: python3 -m unittest discover -s tests
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))

import opentimelineio as otio  # noqa: E402

import otio_ops  # noqa: E402
from fcp7 import Error  # noqa: E402

FIXTURE = HERE / "sequence.otio"


def clips(timeline, label):
    [seq] = otio_ops.info(timeline)
    return [(c["name"], c["start"], c["end"], c["in"], c["out"]) for c in seq["clips"] if c["track"] == label]


def round_trip(timeline):
    with tempfile.TemporaryDirectory() as d:
        otio_ops.save(timeline, Path(d) / "out.otio")
        return otio_ops.load(Path(d) / "out.otio")


class OtioTest(unittest.TestCase):
    def test_info_gives_the_tracks_the_clips_and_the_media(self):
        [seq] = otio_ops.info(otio_ops.load(FIXTURE))
        self.assertEqual((seq["name"], seq["rate"], seq["duration"]), ("Edit_v3", 24, 288))
        self.assertEqual(seq["tracks"], ["V1", "A1", "A2"])
        self.assertEqual(clips(otio_ops.load(FIXTURE), "V1"),
                         [("A001_C003.mov", 0, 96, 48, 144), ("A002_C001.mov", 96, 168, 0, 72), ("B001_C010.mov", 168, 288, 24, 144)])
        self.assertEqual(seq["clips"][0]["path"], "/Volumes/RAID/Footage/Day 1/A001_C003.mov")

    def test_markers_read_and_add(self):
        t = otio_ops.load(FIXTURE)
        self.assertEqual([(m["on"], m["frame"], m["name"]) for m in otio_ops.markers(t)],
                         [("sequence", 96, "Scene 2"), ("sequence", 200, "Fix colour"), ("A001_C003.mov", 60, "Slate")])
        otio_ops.add_marker(t, 150, "Music cue", "Hit the beat")
        m = [m for m in otio_ops.markers(round_trip(t)) if m["name"] == "Music cue"][0]
        self.assertEqual((m["frame"], m["comment"]), (150, "Hit the beat"))

    def test_reorder_moves_the_partner_audio(self):
        t = otio_ops.load(FIXTURE)
        otio_ops.reorder(t, "V1", ["B001_C010.mov", "V1:1", "A002_C001.mov"])
        t = round_trip(t)
        self.assertEqual([c[:3] for c in clips(t, "V1")], [("B001_C010.mov", 0, 120), ("A001_C003.mov", 120, 216), ("A002_C001.mov", 216, 288)])
        self.assertEqual([c[:3] for c in clips(t, "A1")], [("B001_C010.mov", 0, 120), ("A001_C003.mov", 120, 216), ("A002_C001.mov", 216, 288)])
        self.assertEqual(clips(t, "A2"), [("Music_Bed.wav", 0, 288, 0, 288)])
        with self.assertRaisesRegex(Error, "one time"):
            otio_ops.reorder(t, "V1", ["V1:1"])

    def test_reorder_refuses_a_partner_track_that_does_not_match(self):
        t = otio_ops.load(FIXTURE)
        a1 = otio_ops.track(t, "A1")
        sfx = a1[0].clone()
        sfx.name = "Whoosh.wav"
        a1.append(sfx)
        with self.assertRaisesRegex(Error, "track A1 .* out of sync"):
            otio_ops.reorder(t, "V1", ["V1:3", "V1:1", "V1:2"])
        self.assertEqual(clips(t, "V1"), clips(otio_ops.load(FIXTURE), "V1"), "a refused reorder changes nothing")

    def test_a_clip_name_with_a_colon_is_a_name(self):
        t = otio_ops.load(FIXTURE)
        otio_ops.find_clip(t, "A002_C001.mov").name = "Take:2"
        self.assertEqual(otio_ops.find_clip(t, "Take:2").name, "Take:2")

    def test_a_track_with_a_transition_is_refused(self):
        t = otio_ops.load(FIXTURE)
        v1 = otio_ops.track(t, "V1")
        v1.insert(1, otio.schema.Transition(in_offset=otio.opentime.RationalTime(6, 24), out_offset=otio.opentime.RationalTime(6, 24)))
        with self.assertRaisesRegex(Error, "transition"):
            otio_ops.speed(t, "A002_C001.mov", 50)

    def test_conform(self):
        t = otio_ops.load(FIXTURE)
        changes = otio_ops.conform(t, maps=[("/Volumes/RAID/", "/mnt/raid/")])
        self.assertTrue(all(c["new"].startswith("/mnt/raid/") for c in changes))
        url = otio_ops.load(FIXTURE).find_clips()[0].media_reference.target_url
        self.assertEqual(url, "file://localhost/Volumes/RAID/Footage/Day%201/A001_C003.mov")
        self.assertEqual(round_trip(t).find_clips()[0].media_reference.target_url, "file://localhost/mnt/raid/Footage/Day%201/A001_C003.mov")

    def test_half_speed(self):
        t = otio_ops.load(FIXTURE)
        otio_ops.speed(t, "A002_C001.mov", 50)
        t = round_trip(t)
        self.assertEqual([c[:3] for c in clips(t, "V1")], [("A001_C003.mov", 0, 96), ("A002_C001.mov", 96, 240), ("B001_C010.mov", 240, 360)])
        self.assertEqual([c[:3] for c in clips(t, "A1")][1], ("A002_C001.mov", 96, 240))
        clip = otio_ops.find_clip(t, "A002_C001.mov")
        self.assertEqual(otio_ops.clip_speed(clip), 50)
        otio_ops.speed(t, "A002_C001.mov", 100)
        self.assertEqual(clips(t, "V1")[1][:3], ("A002_C001.mov", 96, 168))
        self.assertEqual(list(otio_ops.find_clip(t, "A002_C001.mov").effects), [])

    def test_split(self):
        parts = otio_ops.split(otio_ops.load(FIXTURE), [120])
        self.assertEqual(len(parts), 2)
        two = round_trip(parts[1])
        self.assertEqual(two.name, "Edit_v3 part 2")
        self.assertEqual(clips(two, "V1"), [("A002_C001.mov", 0, 48, 24, 72), ("B001_C010.mov", 48, 168, 24, 144)])
        self.assertEqual(clips(two, "A2"), [("Music_Bed.wav", 0, 168, 120, 288)])
        self.assertEqual([(m["frame"], m["name"]) for m in otio_ops.markers(two) if m["on"] == "sequence"], [(80, "Fix colour")])
        self.assertEqual([(m["frame"], m["name"]) for m in otio_ops.markers(parts[0]) if m["on"] == "sequence"], [(96, "Scene 2")])

    def test_convert_xml_to_otio_and_back(self):
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, str(SCRIPTS / "premiere.py"), "convert", str(HERE / "sequence.xml"), f"{d}/a.otio"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(json.loads(r.stdout), {"wrote": [f"{d}/a.otio"]})
            t = otio_ops.load(f"{d}/a.otio")
            self.assertEqual(clips(t, "V1"), clips(otio_ops.load(FIXTURE), "V1"))
            otio_ops.convert(FIXTURE, f"{d}/b.xml")
            self.assertIn("<xmeml", Path(f"{d}/b.xml").read_text())

    def test_convert_refuses_the_input_and_an_unknown_extension(self):
        for args, message in ((["convert", str(FIXTURE), str(FIXTURE)], "must not be the input"), (["convert", str(FIXTURE), "/tmp/x.edl"], "takes a .xml")):
            r = subprocess.run([sys.executable, str(SCRIPTS / "premiere.py"), *args], capture_output=True, text=True)
            self.assertEqual(r.returncode, 1)
            self.assertIn(message, r.stderr)
            self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main()
