import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

from tests.helpers import fixture
import ale


class AleTest(unittest.TestCase):
    def test_reads_the_fixture(self):
        data = ale.parse(ale.read_text(fixture("rushes.ale")))
        self.assertEqual(data["heading"]["FPS"], "25")
        self.assertEqual(data["columns"][:4], ["Name", "Tracks", "Start", "End"])
        self.assertEqual(len(data["rows"]), 3)
        self.assertEqual(data["rows"][0]["Comments"], "good take")
        self.assertEqual(data["rows"][1]["Comments"], "")
        self.assertEqual(data["rows"][2]["Source File"], "A002C001_230412_R2CD.mov")
        self.assertEqual(ale.validate(data), [])

    def test_round_trip(self):
        data = ale.parse(ale.read_text(fixture("rushes.ale")))
        data["rows"][0]["Comments"] = "tab\there"
        again = ale.parse(ale.format_ale(data, "\r\n"))
        self.assertEqual(again["columns"], data["columns"])
        self.assertEqual(again["rows"][0]["Comments"], "tab here")
        self.assertEqual(again["rows"][1:], data["rows"][1:])

    def test_empty_column_name_keeps_the_positions(self):
        text = ("Heading\nFPS\t25\n\nColumn\nName\t\tTracks\tStart\tEnd\t\n\n"
                "Data\nA001\tjunk\tV\t01:00:00:00\t01:00:01:00\t\n")
        data = ale.parse(text)
        self.assertEqual(data["columns"], ["Name", "", "Tracks", "Start", "End"])
        self.assertEqual(data["rows"][0], {"Name": "A001", "Tracks": "V",
                                           "Start": "01:00:00:00", "End": "01:00:01:00"})
        again = ale.parse(ale.format_ale(data))
        self.assertEqual(again["columns"], data["columns"])
        self.assertEqual(again["rows"], data["rows"])

    def test_validate_finds_problems(self):
        bad = {"heading": {"FPS": "25"}, "columns": ["Name", "Start"],
               "rows": [{"Name": "", "Start": "01:00:00:30"}]}
        problems = ale.validate(bad)
        self.assertTrue(any("'Tracks'" in p for p in problems))
        self.assertTrue(any("Name is empty" in p for p in problems))
        self.assertTrue(any("out of range" in p for p in problems))

    def test_cli_write_adds_columns_and_refuses_overwrite(self):
        spec = {"heading": {"FPS": "24"},
                "rows": [{"Name": "SH010_v003", "Tracks": "V", "Start": "01:00:00:00",
                          "End": "01:00:04:00", "Source File": "SH010_v003.mov"}]}
        with tempfile.TemporaryDirectory() as tmp:
            src, out = os.path.join(tmp, "in.json"), os.path.join(tmp, "out.ale")
            with open(src, "w") as f:
                json.dump(spec, f)
            with redirect_stdout(io.StringIO()):
                self.assertEqual(ale.main(["write", src, "-o", out]), 0)
            data = ale.parse(ale.read_text(out))
            self.assertEqual(data["heading"]["FIELD_DELIM"], "TABS")
            self.assertEqual(data["heading"]["FPS"], "24")
            self.assertIn("Source File", data["columns"])
            with redirect_stderr(io.StringIO()):
                self.assertEqual(ale.main(["write", src, "-o", out]), 1)


if __name__ == "__main__":
    unittest.main()
