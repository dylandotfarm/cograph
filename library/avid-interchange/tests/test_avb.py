"""Tests for avb_bin.py. The test makes its bin with pyavb.

make_master_mob() follows create_mastermob() in tests/test_create.py of pyavb
(https://github.com/markreidvfx/pyavb, MIT license, copyright 2022 Mark Reid).
"""
import hashlib
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

import avb

from tests import helpers  # noqa: F401
import avb_bin

EDIT_RATE = 25
LONG = 2147483647


def _track(f, index, component, kind="picture"):
    track = f.create.Track()
    track.index = index
    track.component = component
    if kind:
        track.filler_proxy = f.create.TrackRef(edit_rate=EDIT_RATE, media_kind=kind)
        track.filler_proxy.length = LONG
    return track


def make_master_mob(f, name, length, tape_start):
    tape = f.create.Composition(mob_type="SourceMob")
    tape.descriptor = f.create.TapeDescriptor()
    tape.descriptor.mob_kind = 2
    tape.name = "A001"
    tape.length = 10368000
    tc = f.create.Timecode(edit_rate=EDIT_RATE, media_kind="timecode")
    tc.length = 10368000
    tape.tracks.append(_track(f, 1, tc, kind=None))
    clip = f.create.SourceClip(edit_rate=EDIT_RATE, media_kind="picture")
    clip.length = length
    tape.tracks.append(_track(f, 1, clip))

    file_mob = f.create.Composition(mob_type="SourceMob")
    file_mob.descriptor = f.create.CDCIDescriptor()
    file_mob.descriptor.length = length
    file_mob.descriptor.mob_kind = 1
    file_mob.length = length
    clip = f.create.SourceClip(edit_rate=EDIT_RATE, media_kind="picture")
    clip.length, clip.track_id, clip.start_time, clip.mob_id = length, 1, tape_start, tape.mob_id
    file_mob.tracks.append(_track(f, 1, clip))

    mob = f.create.Composition(mob_type="MasterMob")
    mob.name = name
    clip = f.create.SourceClip(edit_rate=EDIT_RATE, media_kind="picture")
    clip.length, clip.track_id, clip.mob_id = length, 1, file_mob.mob_id
    mob.tracks.append(_track(f, 1, clip))
    mob.length = length
    for m in (mob, file_mob, tape):
        f.content.add_mob(m)
    return mob


def make_bin(path):
    """Write a bin with two master clips and one sequence "Cut 1" that starts at 01:00:00:00."""
    with avb.open() as f:
        a = make_master_mob(f, "A001C003", 200, 25 * 3600 * 14)
        b = make_master_mob(f, "A001C004", 300, 25 * 3600 * 15)
        comp = f.create.Composition(mob_type="CompositionMob")
        comp.name = "Cut 1"
        tc = f.create.Timecode(edit_rate=EDIT_RATE, media_kind="timecode")
        tc.start, tc.fps, tc.length = 90000, 25, 150
        comp.tracks.append(_track(f, 1, tc, kind=None))
        seq = f.create.Sequence(edit_rate=EDIT_RATE, media_kind="picture")
        seq.components.append(f.create.Filler(edit_rate=EDIT_RATE, media_kind="picture"))
        for mob, start, length in ((a, 25, 50), (b, 0, 100)):
            clip = f.create.SourceClip(edit_rate=EDIT_RATE, media_kind="picture")
            clip.track_id, clip.start_time, clip.length, clip.mob_id = 1, start, length, mob.mob_id
            seq.components.append(clip)
        seq.components.append(f.create.Filler(edit_rate=EDIT_RATE, media_kind="picture"))
        comp.tracks.append(_track(f, 1, seq))
        comp.length = seq.length
        f.content.add_mob(comp)
        f.write(path)


def digest(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


class AvbTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.project = os.path.join(self.tmp.name, "Spot")
        os.makedirs(os.path.join(self.project, "Bins"))
        open(os.path.join(self.project, "Spot.avp"), "w").close()
        self.bin = os.path.join(self.project, "Bins", "Rushes.avb")
        make_bin(self.bin)

    def tearDown(self):
        self.tmp.cleanup()

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = avb_bin.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def test_list(self):
        before = digest(self.bin)
        code, out, _ = self.run_cli("list", self.bin)
        self.assertEqual(code, 0)
        items = json.loads(out)["items"]
        self.assertEqual([(i["name"], i["type"]) for i in items],
                         [("A001C003", "MasterMob"), ("A001C004", "MasterMob"), ("Cut 1", "CompositionMob")])
        self.assertEqual(items[2]["start_tc"], "01:00:00:00")
        self.assertEqual(items[2]["tracks"], ["V1"])
        self.assertEqual(digest(self.bin), before)
        code, out, _ = self.run_cli("list", self.bin, "--all")
        self.assertEqual(len(json.loads(out)["items"]), 7)

    def test_sequence(self):
        code, out, _ = self.run_cli("sequence", self.bin, "Cut 1")
        self.assertEqual(code, 0)
        seq = json.loads(out)
        clips = seq["track_list"][0]["clips"]
        self.assertEqual([(c["clip_name"], c["record_tc"], c["duration"]) for c in clips],
                         [("A001C003", "01:00:00:00", 50), ("A001C004", "01:00:02:00", 100)])
        self.assertEqual(clips[0]["source_offset"], 25)
        code, _, err = self.run_cli("sequence", self.bin, "Cut 9")
        self.assertEqual(code, 2)
        self.assertIn("no sequence", err)

    def test_refuses_a_locked_bin(self):
        open(os.path.join(self.project, "Bins", "Rushes.lck"), "w").close()
        code, out, err = self.run_cli("list", self.bin)
        self.assertEqual(code, 2)
        self.assertEqual(out, "")
        self.assertIn("Rushes.lck", err)
        code, _, _ = self.run_cli("list", self.bin, "--force")
        self.assertEqual(code, 0)

    def test_refuses_a_lock_in_the_project_folder(self):
        open(os.path.join(self.project, "Spot.lck"), "w").close()
        self.assertEqual(self.run_cli("list", self.bin)[0], 2)

    def test_ignores_locks_outside_the_project(self):
        open(os.path.join(self.tmp.name, "other.lck"), "w").close()
        self.assertEqual(self.run_cli("list", self.bin)[0], 0)

    def test_refuses_a_file_that_is_not_a_bin(self):
        code, _, err = self.run_cli("list", os.path.join(self.project, "Spot.avp"))
        self.assertEqual(code, 2)
        self.assertIn("not an Avid bin", err)

    def test_script_has_no_write_call(self):
        with open(os.path.join(helpers.SCRIPTS, "avb_bin.py")) as fh:
            source = fh.read()
        self.assertNotIn(".write(", source)


if __name__ == "__main__":
    unittest.main()
