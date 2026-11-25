"""Tests of fcp7.py and of premiere.py on the FCP7 XML fixture. They need only the Python standard library.

Run them from the skill folder: python3 -m unittest discover -s tests
"""
import gzip
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))

import fcp7  # noqa: E402
import prproj  # noqa: E402

FIXTURE = HERE / "sequence.xml"


def clips(tree, track):
    return [(fcp7.text(c, "name"), fcp7.num(c, "start"), fcp7.num(c, "end"), fcp7.num(c, "in"), fcp7.num(c, "out"))
            for c in fcp7.track(fcp7.sequence(tree), track).findall("clipitem")]


def round_trip(tree):
    with tempfile.TemporaryDirectory() as d:
        fcp7.save(tree, Path(d) / "out.xml")
        text = (Path(d) / "out.xml").read_text()
        return text, fcp7.load(Path(d) / "out.xml")


class ReadTest(unittest.TestCase):
    def test_info_gives_the_tracks_the_clips_and_the_media(self):
        [seq] = fcp7.info(fcp7.load(FIXTURE))
        self.assertEqual((seq["name"], seq["timebase"], seq["duration"]), ("Edit_v3", 24, 288))
        self.assertEqual(seq["tracks"], ["V1", "A1", "A2"])
        v1 = [c for c in seq["clips"] if c["track"] == "V1"]
        self.assertEqual([c["name"] for c in v1], ["A001_C003.mov", "A002_C001.mov", "B001_C010.mov"])
        self.assertEqual(v1[0]["path"], "/Volumes/RAID/Footage/Day 1/A001_C003.mov")
        audio = [c for c in seq["clips"] if c["track"] == "A1"]
        self.assertEqual(audio[1]["path"], "/Volumes/RAID/Footage/Day 1/A002_C001.mov", "a <file> reference gets the path of its definition")

    def test_markers_of_the_sequence_and_of_a_clip(self):
        ms = fcp7.markers(fcp7.load(FIXTURE))
        self.assertEqual([(m["on"], m["frame"], m["name"]) for m in ms],
                         [("sequence", 96, "Scene 2"), ("sequence", 200, "Fix colour"), ("clipitem-1", 60, "Slate")])
        self.assertEqual(ms[1]["comment"], "The sky is too warm")

    def test_a_round_trip_keeps_the_doctype_and_each_effect(self):
        text, tree = round_trip(fcp7.load(FIXTURE))
        self.assertTrue(text.startswith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">'))
        self.assertIn("<effectid>basic</effectid>", text)
        self.assertIn("MZ.Sequence.EditingModeGUID", text)
        self.assertEqual(clips(tree, "V1"), clips(fcp7.load(FIXTURE), "V1"))

    def test_a_clip_by_name_by_id_or_by_place(self):
        seq = fcp7.sequence(fcp7.load(FIXTURE))
        self.assertEqual(fcp7.find_clip(seq, "A002_C001.mov").get("id"), "clipitem-2", "a name finds the video clip first")
        self.assertEqual(fcp7.find_clip(seq, "clipitem-5").get("id"), "clipitem-5")
        self.assertEqual(fcp7.find_clip(seq, "A1:3").get("id"), "clipitem-6")
        with self.assertRaisesRegex(fcp7.Error, "no clip"):
            fcp7.find_clip(seq, "Z.mov")

    def test_a_prproj_is_read(self):
        xml = ('<?xml version="1.0"?><PremiereData Version="3"><Project ObjectID="1" Version="42"/>'
               '<Sequence ObjectUID="a"><Name>Edit_v3</Name></Sequence>'
               '<Media ObjectUID="b"><FilePath>/Volumes/RAID/Footage/A001_C003.mov</FilePath></Media></PremiereData>')
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "job.prproj"
            p.write_bytes(gzip.compress(xml.encode()))
            [out] = prproj.info(prproj.load(p))
        self.assertEqual(out, {"version": "3", "sequences": ["Edit_v3"], "media": ["/Volumes/RAID/Footage/A001_C003.mov"]})


class ChangeTest(unittest.TestCase):
    def test_add_a_marker(self):
        tree = fcp7.load(FIXTURE)
        fcp7.add_marker(tree, 150, "Music cue", "Hit the beat")
        _, tree = round_trip(tree)
        ms = [m for m in fcp7.markers(tree) if m["on"] == "sequence"]
        self.assertEqual([(m["frame"], m["name"], m["comment"]) for m in ms][-1], (150, "Music cue", "Hit the beat"))

    def test_reorder_moves_the_linked_audio_and_fixes_the_links(self):
        tree = fcp7.load(FIXTURE)
        fcp7.reorder(tree, "V1", ["B001_C010.mov", "A001_C003.mov", "A002_C001.mov"])
        _, tree = round_trip(tree)
        self.assertEqual(clips(tree, "V1"), [("B001_C010.mov", 0, 120, 24, 144), ("A001_C003.mov", 120, 216, 48, 144), ("A002_C001.mov", 216, 288, 0, 72)])
        self.assertEqual([c[:3] for c in clips(tree, "A1")], [("B001_C010.mov", 0, 120), ("A001_C003.mov", 120, 216), ("A002_C001.mov", 216, 288)])
        self.assertEqual(clips(tree, "A2"), [("Music_Bed.wav", 0, 288, 0, 288)], "a clip with no link stays")
        seq = fcp7.sequence(tree)
        link = [lk for lk in fcp7.find_clip(seq, "clipitem-3").findall("link") if fcp7.text(lk, "linkclipref") == "clipitem-6"][0]
        self.assertEqual((fcp7.num(link, "trackindex"), fcp7.num(link, "clipindex")), (1, 1))

    def test_reorder_needs_each_clip_one_time(self):
        with self.assertRaisesRegex(fcp7.Error, "one time"):
            fcp7.reorder(fcp7.load(FIXTURE), "V1", ["A001_C003.mov", "A002_C001.mov"])

    def test_a_track_with_a_transition_is_refused(self):
        tree = fcp7.load(FIXTURE)
        fcp7.track(fcp7.sequence(tree), "V1").append(fcp7.ET.Element("transitionitem"))
        with self.assertRaisesRegex(fcp7.Error, "transition"):
            fcp7.reorder(tree, "V1", ["A001_C003.mov", "A002_C001.mov", "B001_C010.mov"])

    def test_reorder_refuses_a_transition_on_the_track_of_a_linked_clip(self):
        tree = fcp7.load(FIXTURE)
        fcp7.track(fcp7.sequence(tree), "A1").append(fcp7.ET.Element("transitionitem"))
        with self.assertRaisesRegex(fcp7.Error, "track A1 has a transition"):
            fcp7.reorder(tree, "V1", ["V1:3", "V1:1", "V1:2"])
        self.assertEqual(clips(tree, "V1"), clips(fcp7.load(FIXTURE), "V1"), "a refused reorder changes nothing")

    def test_reorder_refuses_an_overlap_with_a_clip_that_has_no_link(self):
        tree = fcp7.load(FIXTURE)
        seq = fcp7.sequence(tree)
        for cid in ("clipitem-3", "clipitem-6"):
            fcp7.shift(fcp7.find_clip(seq, cid), 32)
        sfx = fcp7.copy.deepcopy(fcp7.find_clip(seq, "clipitem-7"))
        sfx.set("id", "clipitem-8")
        fcp7.set_text(sfx, "name", "Whoosh.wav")
        fcp7.set_text(sfx, "start", 170)
        fcp7.set_text(sfx, "end", 190)
        fcp7.track(seq, "A1").append(sfx)
        with self.assertRaisesRegex(fcp7.Error, "on track A1, .* would overlap"):
            fcp7.reorder(tree, "V1", ["V1:1", "V1:2", "V1:3"])
        self.assertEqual(fcp7.num(fcp7.find_clip(seq, "clipitem-3"), "start"), 200, "a refused reorder changes nothing")

    def test_speed_refuses_a_speed_ramp(self):
        tree = fcp7.load(FIXTURE)
        fcp7.speed(tree, "A002_C001.mov", 50)
        clip = fcp7.find_clip(fcp7.sequence(tree), "clipitem-2")
        [p] = [p for p in clip.iter("parameter") if fcp7.text(p, "parameterid") == "variablespeed"]
        fcp7.set_text(p, "value", 1)
        with self.assertRaisesRegex(fcp7.Error, "speed ramp"):
            fcp7.speed(tree, "A002_C001.mov", 25)

    def test_conform_by_prefix_and_by_search(self):
        tree = fcp7.load(FIXTURE)
        changes = fcp7.conform(tree, maps=[("/Volumes/RAID/Footage/", "/mnt/media/footage/")])
        self.assertEqual([c["new"] for c in changes][:3], ["/mnt/media/footage/Day 1/A001_C003.mov", "/mnt/media/footage/Day 1/A002_C001.mov", "/mnt/media/footage/Day 2/B001_C010.mov"])
        self.assertIsNone(changes[3]["new"], "a path that no map matches stays, and the report says so")
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "audio").mkdir()
            (Path(d) / "audio" / "Music_Bed.wav").write_bytes(b"")
            fcp7.conform(tree, search=[d])
            _, tree = round_trip(tree)
            paths = fcp7.media_paths(tree)
            self.assertEqual(paths["file-4"], str(Path(d) / "audio" / "Music_Bed.wav"))
        url = fcp7.text(fcp7.file_defs(tree.getroot())["file-1"], "pathurl")
        self.assertEqual(url, "file://localhost/mnt/media/footage/Day%201/A001_C003.mov")

    def test_windows_paths_in_a_pathurl(self):
        self.assertEqual(fcp7.url_to_path("file://localhost/C%3a/Media/A.mov"), "C:/Media/A.mov")
        self.assertEqual(fcp7.path_to_url("D:\\Media\\B C.mov"), "file://localhost/D%3A/Media/B%20C.mov")

    def test_half_speed_doubles_the_clip_and_moves_the_later_clips(self):
        tree = fcp7.load(FIXTURE)
        fcp7.speed(tree, "A002_C001.mov", 50)
        _, tree = round_trip(tree)
        self.assertEqual(clips(tree, "V1"), [("A001_C003.mov", 0, 96, 48, 144), ("A002_C001.mov", 96, 240, 0, 144), ("B001_C010.mov", 240, 360, 24, 144)])
        self.assertEqual([c[:3] for c in clips(tree, "A1")][1:], [("A002_C001.mov", 96, 240), ("B001_C010.mov", 240, 360)])
        seq = fcp7.sequence(tree)
        clip = fcp7.find_clip(seq, "clipitem-2")
        self.assertEqual(fcp7.clip_speed(clip), 50)
        self.assertIsNone(clip.find("pproTicksIn"), "a retimed clip has no ticks, so Premiere reads the frames")
        self.assertEqual(fcp7.num(clip, "duration"), 480)
        self.assertEqual(fcp7.num(seq, "duration"), 360)

    def test_speed_back_to_100_removes_the_time_remap(self):
        tree = fcp7.load(FIXTURE)
        fcp7.speed(tree, "A001_C003.mov", 200)
        self.assertEqual(clips(tree, "V1")[0], ("A001_C003.mov", 0, 48, 24, 72))
        fcp7.speed(tree, "A001_C003.mov", 100)
        clip = fcp7.find_clip(fcp7.sequence(tree), "clipitem-1")
        self.assertEqual(clips(tree, "V1")[0], ("A001_C003.mov", 0, 96, 48, 144))
        self.assertEqual([f for f in clip.findall("filter") if fcp7.text(f, "effect/effectid") == "timeremap"], [])
        self.assertEqual(fcp7.num(clip, "pproTicksIn"), 48 * 10584000000)

    def test_split_gives_one_document_for_each_part(self):
        parts = fcp7.split(fcp7.load(FIXTURE), [120])
        self.assertEqual(len(parts), 2)
        _, one = round_trip(parts[0])
        _, two = round_trip(parts[1])
        self.assertEqual(clips(one, "V1"), [("A001_C003.mov", 0, 96, 48, 144), ("A002_C001.mov", 96, 120, 0, 24)])
        self.assertEqual(clips(two, "V1"), [("A002_C001.mov", 0, 48, 24, 72), ("B001_C010.mov", 48, 168, 24, 144)])
        self.assertEqual(clips(two, "A2"), [("Music_Bed.wav", 0, 168, 120, 288)])
        seq = fcp7.sequence(two)
        self.assertEqual((fcp7.text(seq, "name"), fcp7.num(seq, "duration")), ("Edit_v3 part 2", 168))
        self.assertEqual([(m["frame"], m["name"]) for m in fcp7.markers(two) if m["on"] == "sequence"], [(80, "Fix colour")])
        self.assertEqual(fcp7.num(fcp7.find_clip(seq, "clipitem-2-part2"), "pproTicksIn"), 24 * 10584000000)
        self.assertEqual(set(fcp7.media_paths(two)), {"file-2", "file-3", "file-4"}, "each file in a part has its full definition")
        link = fcp7.find_clip(seq, "clipitem-3-part2").findall("link")[1]
        self.assertEqual(fcp7.text(link, "linkclipref"), "clipitem-6-part2")


class CliTest(unittest.TestCase):
    def cli(self, *args):
        r = subprocess.run([sys.executable, str(SCRIPTS / "premiere.py"), *map(str, args)], capture_output=True, text=True)
        return r.returncode, r.stdout, r.stderr

    def test_reorder_writes_a_new_file_and_leaves_the_input(self):
        before = FIXTURE.read_text()
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "new.xml"
            code, stdout, _ = self.cli("reorder", FIXTURE, "--order", "V1:3,V1:1,V1:2", "--out", out)
            self.assertEqual(code, 0)
            self.assertEqual(json.loads(stdout), {"wrote": [str(out)]})
            self.assertEqual(clips(fcp7.load(out), "V1")[0][0], "B001_C010.mov")
        self.assertEqual(FIXTURE.read_text(), before)

    def test_markers_add_and_split(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "m.xml"
            self.assertEqual(self.cli("markers", FIXTURE, "--add", "10:Start:Check the slate", "--out", out)[0], 0)
            code, stdout, _ = self.cli("markers", out)
            self.assertIn({"on": "sequence", "frame": 10, "end": -1, "name": "Start", "comment": "Check the slate"}, json.loads(stdout))
            code, stdout, _ = self.cli("split", out, "--at", "96,168", "--out-dir", d)
            self.assertEqual([Path(p).name for p in json.loads(stdout)["wrote"]], ["m-part1.xml", "m-part2.xml", "m-part3.xml"])

    def test_errors_go_to_stderr(self):
        code, _, stderr = self.cli("speed", FIXTURE, "--clip", "V1:9", "--percent", "50", "--out", "/tmp/x.xml")
        self.assertEqual(code, 1)
        self.assertIn("no clip 9", stderr)
        code, _, stderr = self.cli("conform", FIXTURE, "--map", "a=b", "--out", FIXTURE)
        self.assertIn("must not be the input file", stderr)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "job.prproj"
            p.write_bytes(gzip.compress(b"<PremiereData/>"))
            code, _, stderr = self.cli("markers", p, "--add", "1:A", "--out", Path(d) / "x.prproj")
            self.assertIn("only read", stderr)


if __name__ == "__main__":
    unittest.main()
