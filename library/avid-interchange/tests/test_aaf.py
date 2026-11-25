import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

import aaf2

from tests import helpers  # noqa: F401
import aaf_tool
import timecode

RATE = "24000/1001"


def _clip(f, name, tape_name, tape_tc, source_in, length, kind="picture"):
    """Make the tape, file and master mobs of a clip, as an Avid export has them."""
    tape = f.create.SourceMob()
    _slot, tc_slot = tape.create_tape_slots(tape_name, RATE, 24, media_kind=kind)
    tc_slot.segment.start = timecode.to_frames(tape_tc, 24)
    f.content.mobs.append(tape)
    file_mob = f.create.SourceMob()
    file_mob.descriptor = (aaf_tool.picture_descriptor(f, RATE, length + 100) if kind == "picture"
                           else _sound_descriptor(f, length + 100))
    slot = file_mob.create_empty_sequence_slot(RATE, media_kind=kind)
    slot.segment.components.append(tape.create_source_clip(slot_id=1, start=source_in, length=length + 100))
    f.content.mobs.append(file_mob)
    master = f.create.MasterMob(name)
    mslot = master.create_empty_sequence_slot(RATE, media_kind=kind)
    mslot.segment.components.append(file_mob.create_source_clip(slot_id=1))
    f.content.mobs.append(master)
    return master.create_source_clip(slot_id=1, start=10, length=length)


def _sound_descriptor(f, length):
    desc = f.create.PCMDescriptor()
    for key, value in (("BlockAlign", 3), ("AverageBPS", 144000), ("AudioSamplingRate", 48000),
                       ("Channels", 1), ("QuantizationBits", 24), ("SampleRate", RATE), ("Length", length)):
        desc[key].value = value
    return desc


def _dissolve(f, length):
    op_def = f.create.OperationDef("89d9b67e-5584-302d-9abd-8bd330c46841", "VideoDissolve_2", "")
    f.dictionary.register_def(op_def)
    op_def.media_kind = "picture"
    op_def["NumberInputs"].value = 2
    op_def["IsTimeWarp"].value = False
    transition = f.create.Transition()
    transition.media_kind = "picture"
    transition.length = length
    transition["CutPoint"].value = length // 2
    group = f.create.OperationGroup("VideoDissolve_2")
    group.media_kind = "picture"
    group.length = length
    transition["OperationGroup"].value = group
    return transition


def make_avid_like_aaf(path):
    """Write a two-track sequence with a dissolve and a marker, at 23.976 fps from 10:00:00:00."""
    with aaf2.open(path, "w") as f:
        comp = f.create.CompositionMob("Reel 1 v12")
        comp.usage = "Usage_TopLevel"
        f.content.mobs.append(comp)
        tc_slot = comp.create_timeline_slot(RATE)
        tc_slot.segment = f.create.Timecode(24, length=400)
        tc_slot.segment.start = timecode.to_frames("10:00:00:00", 24)
        video = comp.create_empty_sequence_slot(RATE, media_kind="picture")
        video["PhysicalTrackNumber"].value = 1
        seq = video.segment
        seq.components.append(f.create.Filler("picture", 24))
        seq.components.append(_clip(f, "A001C003", "A001", "20:00:00:00", 48, 100))
        seq.components.append(_dissolve(f, 12))
        seq.components.append(_clip(f, "A002C001", "A002", "21:00:00:00", 0, 80))
        audio = comp.create_empty_sequence_slot(RATE, media_kind="sound")
        audio["PhysicalTrackNumber"].value = 1
        audio.segment.components.append(_clip(f, "A001C003", "A001", "20:00:00:00", 48, 124, "sound"))
        aaf_tool._add_markers(f, comp, [{"frame": 30, "comment": "sky", "user": "ed", "color": "cyan"}], 1)


class AafReadTest(unittest.TestCase):
    def test_reads_tracks_clips_and_markers(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "reel1.aaf")
            make_avid_like_aaf(path)
            [seq] = aaf_tool.read_aaf(path)
        self.assertEqual(seq["name"], "Reel 1 v12")
        self.assertEqual(seq["start_tc"], "10:00:00:00")
        self.assertEqual(seq["edit_rate"], "24000/1001")
        v1, a1 = seq["tracks"]
        self.assertEqual((v1["track"], a1["track"]), ("V1", "A1"))
        clip_a, dissolve, clip_b = v1["items"]
        self.assertEqual(clip_a["clip_name"], "A001C003")
        self.assertEqual(clip_a["tape"], "A001")
        self.assertEqual(clip_a["record_tc"], "10:00:01:00")
        # 48 frames into the tape, then 10 frames into the master clip
        self.assertEqual(clip_a["source_tc"], "20:00:02:10")
        self.assertEqual(dissolve["kind"], "transition")
        self.assertEqual(dissolve["record_frame"], clip_a["record_frame"] + 100 - 12)
        self.assertEqual(clip_b["record_frame"], dissolve["record_frame"])
        self.assertEqual(clip_b["source_tc"], "21:00:00:10")
        self.assertEqual(a1["items"][0]["duration"], 124)
        self.assertEqual(seq["markers"], [{"frame": 30, "record_tc": "10:00:01:06", "comment": "sky",
                                           "user": "ed", "color": "cyan", "track": 1}])


class AafWriteTest(unittest.TestCase):
    SPEC = {"name": "Cut 1", "rate": "25", "start": "01:00:00:00",
            "clips": [{"name": "A001C003", "tape": "A001", "source_in": "14:02:10:05", "duration": 50,
                       "path": "file:///media/A001C003.mov"},
                      {"name": "A002C001", "tape": "A002", "source_in": "15:00:00:00",
                       "source_out": "15:00:02:00", "gap": 10},
                      {"name": "A001C004", "tape": "A001", "source_in": "14:05:00:00", "duration": 25}],
            "markers": [{"frame": 70, "comment": "fix the sky", "user": "cograph", "color": "green"}]}

    def test_write_then_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = aaf_tool.write_aaf(self.SPEC, os.path.join(tmp, "cut1.aaf"))
            [seq] = aaf_tool.read_aaf(path)
            with aaf2.open(path, "r") as f:
                self.assertEqual(len(list(f.content.mastermobs())), 3)
                tapes = [m.name for m in f.content.sourcemobs()
                         if isinstance(m.descriptor, aaf2.essence.TapeDescriptor)]
                self.assertEqual(sorted(tapes), ["A001", "A002"])
                locators = [m.descriptor.locator for m in f.content.sourcemobs()
                            if isinstance(m.descriptor, aaf2.essence.CDCIDescriptor)]
                self.assertEqual([loc["URLString"].value for ls in locators for loc in ls],
                                 ["file:///media/A001C003.mov"])
        self.assertEqual(seq["start_tc"], "01:00:00:00")
        items = seq["tracks"][0]["items"]
        self.assertEqual([i["clip_name"] for i in items], ["A001C003", "A002C001", "A001C004"])
        self.assertEqual([i["record_tc"] for i in items], ["01:00:00:00", "01:00:02:10", "01:00:04:10"])
        self.assertEqual([i["source_tc"] for i in items], ["14:02:10:05", "15:00:00:00", "14:05:00:00"])
        self.assertEqual(seq["markers"][0]["record_tc"], "01:00:02:20")
        self.assertEqual(seq["markers"][0]["color"], "green")

    def test_drop_frame_sequence(self):
        spec = {"name": "DF", "rate": "30000/1001", "drop": True, "start": "00:59:59;00",
                "clips": [{"name": "C1", "source_in": "00:00:59;28", "duration": 4}]}
        with tempfile.TemporaryDirectory() as tmp:
            [seq] = aaf_tool.read_aaf(aaf_tool.write_aaf(spec, os.path.join(tmp, "df.aaf")))
        self.assertTrue(seq["drop"])
        self.assertEqual(seq["tracks"][0]["items"][0]["source_tc"], "00:00:59;28")

    def test_rejects_empty_clip(self):
        spec = {"clips": [{"name": "C1", "source_in": "01:00:00:00", "duration": 0}]}
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ValueError):
            aaf_tool.write_aaf(spec, os.path.join(tmp, "bad.aaf"))

    def test_cli_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, out = os.path.join(tmp, "seq.json"), os.path.join(tmp, "seq.aaf")
            with open(src, "w") as f:
                json.dump(self.SPEC, f)
            with redirect_stdout(io.StringIO()):
                self.assertEqual(aaf_tool.main(["write", src, "-o", out]), 0)
            with redirect_stderr(io.StringIO()):
                self.assertEqual(aaf_tool.main(["write", src, "-o", out]), 1)
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(aaf_tool.main(["read", out]), 0)
            self.assertEqual(json.loads(buf.getvalue())[0]["name"], "Cut 1")


if __name__ == "__main__":
    unittest.main()
