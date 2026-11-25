"""Tests for the rational time module."""

import unittest
from fractions import Fraction

from tests import helpers  # noqa: F401  (adds scripts/ to sys.path)

from fcpxml_time import (
    format_frame_duration,
    format_time,
    frames_to_timecode,
    on_grid,
    parse_rate,
    parse_time,
    timecode_to_frames,
)

NTSC30 = Fraction(30000, 1001)


class RateTest(unittest.TestCase):
    def test_ntsc_floats_map_to_exact_fractions(self):
        self.assertEqual(parse_rate(29.97), NTSC30)
        self.assertEqual(parse_rate("23.976"), Fraction(24000, 1001))
        self.assertEqual(parse_rate(59.94), Fraction(60000, 1001))
        self.assertEqual(parse_rate("30000/1001"), NTSC30)

    def test_integer_rates(self):
        self.assertEqual(parse_rate(25), Fraction(25))
        self.assertEqual(parse_rate("24"), Fraction(24))

    def test_bad_rates(self):
        for bad in (27.5, 0, "x", True, None):
            with self.assertRaises(ValueError):
                parse_rate(bad)

    def test_frame_duration_in_fcp_style(self):
        self.assertEqual(format_frame_duration(NTSC30), "1001/30000s")
        self.assertEqual(format_frame_duration(Fraction(24000, 1001)), "1001/24000s")
        self.assertEqual(format_frame_duration(Fraction(25)), "100/2500s")


class TimeTest(unittest.TestCase):
    def test_format_time(self):
        self.assertEqual(format_time(0, NTSC30), "0s")
        self.assertEqual(format_time(1, NTSC30), "1001/30000s")
        self.assertEqual(format_time(30, NTSC30), "30030/30000s")
        self.assertEqual(format_time(50, Fraction(25)), "2s")
        self.assertEqual(format_time(3, Fraction(25)), "300/2500s")

    def test_parse_time(self):
        self.assertEqual(parse_time("3600s"), Fraction(3600))
        self.assertEqual(parse_time("1001/30000s"), Fraction(1001, 30000))
        self.assertEqual(parse_time(None), 0)
        with self.assertRaises(ValueError):
            parse_time("1/0s")

    def test_frame_boundaries(self):
        self.assertTrue(on_grid(parse_time("2002/30000s"), NTSC30))
        self.assertFalse(on_grid(parse_time("1/30s"), NTSC30))
        # 3600s is one hour, but not a whole number of frames at 29.97 fps.
        self.assertFalse(on_grid(Fraction(3600), NTSC30))
        self.assertTrue(on_grid(Fraction(3600), Fraction(25)))

    def test_round_trip_frames_and_text(self):
        for frames in (0, 1, 29, 30, 1799, 107892):
            self.assertEqual(parse_time(format_time(frames, NTSC30)) * NTSC30, frames)


class TimecodeTest(unittest.TestCase):
    def test_non_drop(self):
        self.assertEqual(timecode_to_frames("01:00:00:00", Fraction(25)), 90000)
        self.assertEqual(timecode_to_frames("01:00:00:00", NTSC30), 108000)
        self.assertEqual(frames_to_timecode(90001, Fraction(25)), "01:00:00:01")

    def test_drop_frame(self):
        self.assertEqual(timecode_to_frames("00:01:00;02", NTSC30), 1800)
        self.assertEqual(timecode_to_frames("01:00:00;00", NTSC30), 107892)
        self.assertEqual(frames_to_timecode(1800, NTSC30, drop=True), "00:01:00;02")
        for frames in (0, 1799, 1800, 17982, 107892, 123456):
            tc = frames_to_timecode(frames, NTSC30, drop=True)
            self.assertEqual(timecode_to_frames(tc, NTSC30), frames, tc)

    def test_bad_timecode(self):
        for bad in ("1:00:00", "00:00:00:30", "00:00:00;01x"):
            with self.assertRaises(ValueError):
                timecode_to_frames(bad, NTSC30)
        with self.assertRaises(ValueError):
            timecode_to_frames("00:00:00;01", Fraction(25))

    def test_drop_frame_refuses_skipped_labels(self):
        # Drop-frame skips the labels ;00 and ;01 at the start of each minute, except each tenth minute.
        for bad in ("00:01:00;00", "00:01:00;01", "01:09:00;01"):
            with self.assertRaises(ValueError):
                timecode_to_frames(bad, NTSC30)
        self.assertEqual(timecode_to_frames("00:10:00;00", NTSC30), 17982)
        self.assertEqual(timecode_to_frames("00:00:00;00", NTSC30), 0)
        with self.assertRaises(ValueError):
            timecode_to_frames("00:01:00;03", Fraction(60000, 1001))


if __name__ == "__main__":
    unittest.main()
