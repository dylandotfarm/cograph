import unittest
from fractions import Fraction

from tests import helpers  # noqa: F401
import timecode


class TimecodeTest(unittest.TestCase):
    def test_non_drop_round_trip(self):
        for fps in (24, 25, 30, 50):
            for frames in (0, 1, fps * 3600, fps * 3600 * 14 + 1234):
                self.assertEqual(timecode.to_frames(timecode.to_tc(frames, fps), fps), frames)

    def test_known_values(self):
        self.assertEqual(timecode.to_frames("01:00:00:00", 25), 90000)
        self.assertEqual(timecode.to_tc(90061, 25), "01:00:02:11")

    def test_drop_frame(self):
        self.assertEqual(timecode.to_frames("00:01:00;02", 30, True), 1800)
        self.assertEqual(timecode.to_frames("00:10:00;00", 30, True), 17982)
        self.assertEqual(timecode.to_tc(1800, 30, True), "00:01:00;02")
        for frames in range(0, 120000, 997):
            self.assertEqual(timecode.to_frames(timecode.to_tc(frames, 30, True), 30, True), frames)

    def test_rejects_drop_frames_that_do_not_exist(self):
        for tc in ("00:01:00;00", "00:01:00;01", "01:59:00;01"):
            with self.assertRaises(ValueError):
                timecode.to_frames(tc, 30, True)
        with self.assertRaises(ValueError):
            timecode.to_frames("00:01:00;03", 60, True)
        self.assertEqual(timecode.to_frames("00:10:00;00", 30, True), 17982)
        self.assertEqual(timecode.to_frames("00:00:00;00", 30, True), 0)
        self.assertEqual(timecode.to_frames("00:01:00:00", 30), 1800)

    def test_rates(self):
        self.assertEqual(timecode.parse_rate("23.976"), Fraction(24000, 1001))
        self.assertEqual(timecode.parse_rate("30000/1001"), Fraction(30000, 1001))
        self.assertEqual(timecode.tc_base("29.97"), 30)

    def test_rejects_bad_text(self):
        with self.assertRaises(ValueError):
            timecode.to_frames("01:00:00:25", 25)
        with self.assertRaises(ValueError):
            timecode.to_frames("1h", 25)


if __name__ == "__main__":
    unittest.main()
