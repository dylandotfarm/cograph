"""Tests for the .rpp reader and writer, and the CLIs."""
import contextlib
import io
import json
import os
import shutil
import unittest

from tests import helpers  # noqa: F401  (adds scripts/ to sys.path)
import rpp
import rpp_build
import rpp_info
import rpp_render


def run_cli(module, argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        module.main(argv)
    return out.getvalue()


class TokenizeTest(unittest.TestCase):
    def test_quotes(self):
        self.assertEqual(rpp.tokenize('NAME \'VO "take 2"\' 1'), ["NAME", 'VO "take 2"', "1"])
        self.assertEqual(rpp.tokenize('FILE "a b.wav" `x`'), ["FILE", "a b.wav", "x"])
        self.assertEqual(rpp.tokenize('RENDER_PATTERN ""'), ["RENDER_PATTERN", ""])

    def test_quote(self):
        self.assertEqual(rpp.quote("plain"), "plain")
        self.assertEqual(rpp.quote("a b"), '"a b"')
        self.assertEqual(rpp.quote('say "hi"'), "'say \"hi\"'")
        self.assertEqual(rpp.quote(""), '""')
        self.assertEqual(rpp.quote(2.0), "2")
        self.assertEqual(rpp.quote(0.25), "0.25")


class HandFixtureTest(unittest.TestCase):
    def setUp(self):
        self.dir = helpers.workdir()
        self.path = os.path.join(self.dir, "hand.rpp")
        with open(self.path, encoding="utf-8") as f:
            self.text = f.read()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_summary(self):
        info = rpp.summary(rpp.parse(self.text))
        self.assertEqual(info["version"], "7.22/linux-x86_64")
        self.assertEqual(info["tempo"], 96)
        self.assertEqual(info["time_signature"], [3, 4])
        self.assertEqual(info["sample_rate"], 44100)
        self.assertEqual(info["render"]["file"], "/tmp/launch mix.wav")
        self.assertEqual(info["render"]["bounds"], 3)
        self.assertEqual(info["render"]["format"], "wav 24-bit")
        self.assertEqual([m["name"] for m in info["markers"]], ["Start", "Logo hit"])
        self.assertEqual(info["regions"], [{"index": 3, "start": 0.5, "name": "Body", "end": 2.0}])
        music, vo = info["tracks"]
        self.assertEqual((music["name"], music["volume"], music["pan"]), ("Music bed", 0.5, -0.25))
        self.assertEqual(vo["name"], 'VO "take 2"')
        self.assertTrue(vo["mute"])
        item = music["items"][0]
        self.assertEqual((item["position"], item["length"], item["offset"]), (0, 2, 0.25))
        self.assertEqual((item["source_type"], item["file"]), ("WAVE", "media/tone.wav"))
        self.assertEqual(vo["items"][0]["source_type"], "SECTION")
        self.assertEqual(vo["items"][0]["file"], "media/missing vo.wav")

    def test_raw_lines_stay(self):
        root = rpp.parse(self.text)
        vst = root.chunks("TRACK")[0].chunks("FXCHAIN")[0].chunks("VST")[0]
        self.assertEqual(len(vst.raw()), 2)
        self.assertEqual(root.chunks("NOTES")[0].raw(), ["|Spot for the launch film, v3."])

    def test_round_trip(self):
        root = rpp.parse(self.text)
        again = rpp.parse(rpp.serialize(root))
        self.assertEqual(again, root)

    def test_info_cli_and_check(self):
        info = json.loads(run_cli(rpp_info, [self.path]))
        self.assertEqual(info["missing"], ["media/missing vo.wav"])
        with self.assertRaises(SystemExit) as e, contextlib.redirect_stderr(io.StringIO()):
            run_cli(rpp_info, [self.path, "--check"])
        self.assertEqual(e.exception.code, 1)
        tree = json.loads(run_cli(rpp_info, [self.path, "--tree"]))
        self.assertEqual(tree["chunk"], "REAPER_PROJECT")

    def test_errors(self):
        with self.assertRaises(ValueError):
            rpp.parse("<REAPER_PROJECT 0.1\n  TEMPO 120 4 4\n")
        with self.assertRaises(ValueError):
            rpp.parse("TEMPO 120\n")


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.dir = helpers.workdir()
        self.out = os.path.join(self.dir, "built.rpp")
        run_cli(rpp_build, [os.path.join(self.dir, "spec.json"), self.out])
        with open(self.out, encoding="utf-8") as f:
            self.text = f.read()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_structure(self):
        lines = self.text.splitlines()
        self.assertTrue(lines[0].startswith("<REAPER_PROJECT 0.1 "))
        self.assertEqual(lines[-1], ">")
        self.assertIn("  TEMPO 110 4 4", lines)
        self.assertIn("  SAMPLERATE 48000 1 0", lines)
        self.assertIn("    ZXZhdxgAAA==", lines)
        self.assertIn('        FILE media/tone.wav', lines)

    def test_parse_back(self):
        info = rpp.summary(rpp.parse(self.text))
        self.assertEqual(info["tempo"], 110)
        self.assertEqual(info["render"]["file"], "renders/mix.wav")
        self.assertEqual(info["render"]["format"], "wav 24-bit")
        self.assertEqual(info["render"]["sample_rate"], 48000)
        self.assertEqual(info["render"]["bounds"], rpp.RANGE_BOUNDS["project"])
        self.assertEqual([(m["name"], m["position"]) for m in info["markers"]],
                         [("Start", 0), ("Logo hit", 0.75)])
        self.assertEqual(info["regions"], [{"index": 3, "start": 0.25, "name": "Tag line", "end": 1.0}])
        music, hits = info["tracks"]
        self.assertEqual((music["volume"], music["pan"]), (0.5, -0.25))
        self.assertAlmostEqual(music["items"][0]["length"], 1.5)
        click, tail = hits["items"]
        self.assertAlmostEqual(click["length"], 0.1)
        self.assertEqual(click["volume"], 0.8)
        self.assertEqual((tail["name"], tail["offset"], tail["length"]), ("tail", 0.5, 0.25))
        self.assertEqual(json.loads(run_cli(rpp_info, [self.out]))["missing"], [])

    def test_bad_spec(self):
        with self.assertRaises(ValueError):
            rpp.build({"tracks": [{"items": [{"file": "a.mp3"}]}]})
        with self.assertRaises(ValueError):
            rpp.build({"tracks": [{"items": [{"file": "a.xyz", "length": 1}]}]})
        with self.assertRaises(ValueError):
            rpp.build({"regions": [{"start": 2, "end": 1}]})
        with self.assertRaises(ValueError):
            rpp.build({"render": {"bits": 12}})


class RenderCommandTest(unittest.TestCase):
    def test_dry_run(self):
        d = helpers.workdir()
        try:
            out = run_cli(rpp_render, [os.path.join(d, "hand.rpp"), "--dry-run", "--reaper", "reaper"])
            self.assertTrue(out.startswith("xvfb-run -a reaper -newinst -nosplash -ignoreerrors -cfgfile "))
            self.assertIn("-renderproject ", out)
            self.assertEqual([n for n in os.listdir(d) if n.startswith(".render-")], [])
        finally:
            shutil.rmtree(d)

    def test_set_render_file(self):
        root = rpp.build({})
        rpp_render.set_render_file(root, "/x/out.wav")
        self.assertEqual(rpp.summary(root)["render"]["file"], "/x/out.wav")


@unittest.skipUnless(shutil.which("reaper"), "REAPER is not on PATH")
@unittest.skipUnless(shutil.which("xvfb-run"), "xvfb-run is not on PATH")
class RenderTest(unittest.TestCase):
    def test_render_wav(self):
        import wave
        d = helpers.workdir()
        try:
            project = os.path.join(d, "built.rpp")
            run_cli(rpp_build, [os.path.join(d, "spec.json"), project])
            out = os.path.join(d, "renders", "mix.wav")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            run_cli(rpp_render, [project, "--out", out])
            with wave.open(out, "rb") as w:
                self.assertEqual(w.getframerate(), 48000)
                self.assertEqual(w.getsampwidth(), 3)
                self.assertGreater(w.getnframes() / w.getframerate(), 1.2)
        finally:
            shutil.rmtree(d)


if __name__ == "__main__":
    unittest.main()
