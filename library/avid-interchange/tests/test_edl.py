import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

from tests.helpers import fixture
import edl
import timecode


def read_fixture():
    with open(fixture("cut1.edl")) as f:
        return edl.parse(f.read(), 25)


class EdlReadTest(unittest.TestCase):
    def test_header_and_events(self):
        data = read_fixture()
        self.assertEqual(data["title"], "CUT 1 V3")
        self.assertFalse(data["drop"])
        self.assertEqual([e["event"] for e in data["events"]], [1, 2, 2, 3, 4])
        self.assertEqual(data["events"][0]["from_clip_name"], "A001C003_230412_R1AB.mov")

    def test_dissolve_speed_and_markers(self):
        data = read_fixture()
        dissolve = data["events"][2]
        self.assertEqual(dissolve["transition"], "D")
        self.assertEqual(dissolve["transition_frames"], 25)
        self.assertEqual(dissolve["to_clip_name"], "A002C001_230412_R2CD.mov")
        self.assertEqual(data["events"][3]["speed_fps"], 50.0)
        self.assertEqual(data["events"][4]["reel"], "BL")
        self.assertEqual([(m["color"], m["comment"]) for m in data["markers"]],
                         [("RED", "fix the sky"), ("GREEN", "approved")])
        self.assertEqual(data["markers"][0]["record_frame"], 90025)


class EdlWriteTest(unittest.TestCase):
    SPEC = {"title": "SH010 CUT", "fps": 25, "start": "01:00:00:00",
            "events": [{"reel": "A001", "source_in": "14:02:10:05", "duration": 50,
                        "clip_name": "A001C003.mov"},
                       {"reel": "A002_LONG_NAME", "source_in": "15:00:00:00", "source_out": "15:00:02:00"}],
            "markers": [{"timecode": 90010, "color": "blue", "comment": "fix the sky"}]}

    def test_write_then_read(self):
        warnings = []
        text = edl.format_edl(self.SPEC, warn=warnings.append)
        self.assertEqual(len(warnings), 1)
        self.assertIn("8 characters", warnings[0])
        lines = text.splitlines()
        self.assertEqual(lines[0], "TITLE: SH010 CUT")
        self.assertEqual(lines[1], "FCM: NON-DROP FRAME")
        self.assertEqual(lines[3], "001  A001     V     C        14:02:10:05 14:02:12:05 01:00:00:00 01:00:02:00")
        data = edl.parse(text, 25)
        self.assertEqual(len(data["events"]), 2)
        self.assertEqual(data["events"][1]["reel"], "A002_LON")
        self.assertEqual(data["events"][1]["record_in"], data["events"][0]["record_out"])
        self.assertEqual(data["events"][1]["duration"], 50)
        self.assertEqual(data["markers"][0]["timecode"], "01:00:00:10")
        self.assertEqual(data["markers"][0]["color"], "BLUE")

    def test_drop_frame(self):
        spec = {"fps": "29.97", "drop": True, "start": "01:00:00;00",
                "events": [{"reel": "A001", "source_in": "00:00:59;28", "duration": 4}]}
        data = edl.parse(edl.format_edl(spec, warn=lambda m: None), 30)
        self.assertTrue(data["drop"])
        ev = data["events"][0]
        self.assertEqual(ev["source_out"], "00:01:00;04")
        self.assertEqual(ev["duration"], 4)

    def test_rejects_reversed_event(self):
        spec = {"events": [{"reel": "A", "source_in": "01:00:00:00", "source_out": "00:59:59:00"}]}
        with self.assertRaises(ValueError):
            edl.format_edl(spec, warn=lambda m: None)

    def test_round_trip_of_the_fixture(self):
        data = read_fixture()
        data["fps"] = 25
        warnings = []
        again = edl.parse(edl.format_edl(data, warn=warnings.append), 25)
        self.assertEqual(len(warnings), 3)  # the empty event, the dissolve, the speed
        self.assertEqual([e["event"] for e in again["events"]], [1, 2, 3, 4])
        self.assertEqual([e["record_in"] for e in again["events"]],
                         ["01:00:00:00", "01:00:02:00", "01:00:06:00", "01:00:08:12"])
        self.assertEqual(again["events"][2]["source_out"], "14:02:17:12")
        self.assertEqual(again["events"][1]["from_clip_name"], "A002C001_230412_R2CD.mov")
        self.assertEqual(again["markers"], data["markers"])

    def test_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, out = os.path.join(tmp, "cut.json"), os.path.join(tmp, "cut.edl")
            with open(src, "w") as f:
                json.dump(self.SPEC, f)
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(edl.main(["write", src, "-o", out, "--long-reels"]), 0)
            with open(out) as f:
                data = edl.parse(f.read(), 25)
            self.assertEqual(data["events"][1]["reel"], "A002_LONG_NAME")
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(edl.main(["read", out]), 0)
            self.assertEqual(json.loads(buf.getvalue())["title"], "SH010 CUT")
            self.assertEqual(timecode.to_frames(data["events"][1]["record_out"], 25), 90100)


DROP_EDL = """TITLE: DF CUT
FCM: DROP FRAME

001  A001     V     C        00:00:59;28 00:01:00;04 01:00:00;00 01:00:00;04
"""


class EdlRateTest(unittest.TestCase):
    def test_read_gives_the_rate(self):
        self.assertEqual(read_fixture()["fps"], 25)

    def test_30_fps_round_trip_on_the_cli(self):
        spec = {"fps": 30, "events": [{"reel": "A001", "source_in": "01:00:00:29", "duration": 31}]}
        with tempfile.TemporaryDirectory() as tmp:
            first, src, again = (os.path.join(tmp, n) for n in ("a.edl", "a.json", "b.edl"))
            with open(first, "w") as f:
                f.write(edl.format_edl(spec, warn=lambda m: None))
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(edl.main(["read", first, "--fps", "30"]), 0)
            data = json.loads(buf.getvalue())
            self.assertEqual((data["fps"], data["drop"]), (30, False))
            with open(src, "w") as f:
                json.dump(data, f)
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(edl.main(["write", src, "-o", again]), 0)
            with open(first) as a, open(again) as b:
                self.assertEqual(a.read(), b.read())

    def test_drop_frame_read_without_fps(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "df.edl")
            with open(path, "w") as f:
                f.write(DROP_EDL)
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(edl.main(["read", path]), 0)
            data = json.loads(buf.getvalue())
            self.assertEqual((data["fps"], data["drop"]), (30, True))
            self.assertEqual(data["events"][0]["duration"], 4)
            err = io.StringIO()
            with redirect_stdout(io.StringIO()), redirect_stderr(err):
                self.assertEqual(edl.main(["read", path, "--fps", "25"]), 1)
            self.assertIn("--fps 29.97", err.getvalue())
            self.assertEqual(edl.format_edl(data, warn=lambda m: None), edl.format_edl(
                edl.parse(DROP_EDL), warn=lambda m: None))
            self.assertIn("01:00:00;00 01:00:00;04", edl.format_edl(data, warn=lambda m: None))


if __name__ == "__main__":
    unittest.main()
