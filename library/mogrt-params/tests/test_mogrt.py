"""Tests for the mogrt-params scripts.

Each test builds a small .mogrt ZIP from a fixture definition.json. The inner
.aep is placeholder bytes: no test opens it in After Effects.
"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scripts"))

import mogrt  # noqa: E402
import mogrt_extract  # noqa: E402
import mogrt_job  # noqa: E402
import mogrt_params  # noqa: E402
import nexjob  # noqa: E402
from mogrt import MogrtError  # noqa: E402

FIXTURES = HERE / "fixtures"
AEP_BYTES = b"RIFX\x00\x00\x00\x10Egg!placeholder"


def _zip_bytes(files: dict) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


def make_ae_mogrt(path: Path, inner: dict | None = None) -> Path:
    inner = inner if inner is not None else {
        "LowerThird.aep": AEP_BYTES,
        "(Footage)/logo.png": b"\x89PNG\r\n\x1a\n",
        "LowerThirdReport.txt": "Report created",
    }
    path.write_bytes(_zip_bytes({
        "definition.json": (FIXTURES / "lower-third.definition.json").read_text(),
        "project.aegraphic": _zip_bytes(inner),
        "thumb.png": b"\x89PNG\r\n\x1a\n",
    }))
    return path


def make_ppro_mogrt(path: Path) -> Path:
    path.write_bytes(_zip_bytes({
        "definition.json": (FIXTURES / "premiere.definition.json").read_text(),
        "project.prgraphic": b"<PremiereData/>",
    }))
    return path


def run_cli(main, argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(argv)
    return code, out.getvalue(), err.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.mogrt = make_ae_mogrt(self.tmp / "lower-third.mogrt")
        self.definition = mogrt.read_definition(self.mogrt)

    def write_json(self, name, data):
        p = self.tmp / name
        p.write_text(json.dumps(data))
        return str(p)


class TestParams(Base):
    def test_describe_template(self):
        info = mogrt.describe(self.definition)
        self.assertEqual(info["name"], "Lower Third")
        self.assertEqual(info["composition"], "Lower Third Main")
        self.assertEqual((info["width"], info["height"], info["fps"]), (1920, 1080, 25.0))
        self.assertTrue(info["aeProject"])
        self.assertEqual(info["fonts"], ["Inter-Bold", "Inter-Regular"])

    def test_each_type(self):
        by = {p["name"]: p for p in mogrt.list_params(self.definition)}
        self.assertEqual(by["Name"]["type"], "text")
        self.assertEqual(by["Name"]["default"], "Ada Lovelace")
        self.assertEqual(by["Name"]["font"], {"name": "Inter-Bold", "size": 64, "fontEditable": True,
                                              "sizeEditable": True})
        self.assertEqual((by["Bar Width"]["min"], by["Bar Width"]["max"], by["Bar Width"]["default"]), (0, 1920, 640))
        self.assertEqual(by["Accent Color"]["default"], [0.0, 0.478, 1.0, 1.0])
        self.assertEqual(by["Style"]["options"], ["Flat", "Gradient", "Outline"])
        self.assertEqual(by["Style"]["defaultLabel"], "Flat")
        self.assertIs(by["Show Logo"]["default"], True)
        self.assertEqual(by["Logo Position"]["default"], [1700, 880])
        self.assertEqual(by["Logo Image"]["type"], "media")
        self.assertEqual((by["Logo Image"]["width"], by["Logo Image"]["height"]), (256, 256))
        self.assertEqual(by["Logo Scale"]["type"], "scale")
        self.assertEqual(by["Bar Tilt"]["type"], "angle")

    def test_groups(self):
        by = {p["name"]: p for p in mogrt.list_params(self.definition)}
        self.assertEqual(by["Logo"]["children"], ["Logo Image", "Logo Position", "Logo Scale"])
        self.assertEqual(by["Logo Image"]["group"], "Logo")
        self.assertIsNone(by["Name"]["group"])

    def test_cli_prints_json(self):
        code, out, _ = run_cli(mogrt_params.main, [str(self.mogrt), "--params-only"])
        self.assertEqual(code, 0)
        self.assertEqual(len(json.loads(out)), 11)

    def test_premiere_mogrt_lists_but_warns(self):
        p = make_ppro_mogrt(self.tmp / "title.mogrt")
        code, out, err = run_cli(mogrt_params.main, [str(p)])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["params"][0]["name"], "Title")
        self.assertAlmostEqual(json.loads(out)["fps"], 29.97)
        self.assertIn("cannot render", err)

    def test_not_a_zip(self):
        bad = self.tmp / "bad.mogrt"
        bad.write_text("not a zip")
        code, _, err = run_cli(mogrt_params.main, [str(bad)])
        self.assertEqual(code, 1)
        self.assertIn("not a ZIP", err)

    def test_missing_file(self):
        code, out, err = run_cli(mogrt_params.main, [str(self.tmp / "nope.mogrt")])
        self.assertEqual((code, out), (1, ""))
        self.assertIn("mogrt_params: error:", err)

    def test_bad_json(self):
        bad = self.tmp / "bad.mogrt"
        bad.write_bytes(_zip_bytes({"definition.json": "{bad"}))
        code, _, err = run_cli(mogrt_params.main, [str(bad)])
        self.assertEqual(code, 1)
        self.assertIn("not valid JSON", err)


class TestExtract(Base):
    def test_extract_aep(self):
        code, out, _ = run_cli(mogrt_extract.main, [str(self.mogrt), str(self.tmp / "work")])
        self.assertEqual(code, 0)
        result = json.loads(out)
        self.assertTrue(result["aep"].endswith("LowerThird.aep"))
        self.assertEqual(Path(result["aep"]).read_bytes(), AEP_BYTES)
        self.assertEqual(result["composition"], "Lower Third Main")
        self.assertTrue((self.tmp / "work" / "(Footage)" / "logo.png").exists())

    def test_premiere_refused(self):
        p = make_ppro_mogrt(self.tmp / "title.mogrt")
        with self.assertRaisesRegex(MogrtError, "not 'aefx'"):
            mogrt.extract_project(p, self.tmp / "w")

    def test_zip_slip_refused(self):
        p = make_ae_mogrt(self.tmp / "evil.mogrt", {"../evil.aep": b"x"})
        with self.assertRaisesRegex(MogrtError, "outside"):
            mogrt.extract_project(p, self.tmp / "w")
        self.assertFalse((self.tmp / "evil.aep").exists())

    def test_zip_slip_writes_nothing(self):
        inner = {"LowerThird.aep": AEP_BYTES, "(Footage)/logo.png": b"png", "../evil.txt": b"x"}
        p = make_ae_mogrt(self.tmp / "evil.mogrt", inner)
        with self.assertRaisesRegex(MogrtError, "outside"):
            mogrt.extract_project(p, self.tmp / "w")
        self.assertFalse((self.tmp / "w").exists())
        self.assertFalse((self.tmp / "evil.txt").exists())

    def test_cli_missing_file(self):
        code, out, err = run_cli(mogrt_extract.main, [str(self.tmp / "nope.mogrt"), str(self.tmp / "w")])
        self.assertEqual((code, out), (1, ""))
        self.assertIn("mogrt_extract: error:", err)

    def test_cli_bad_json(self):
        bad = self.tmp / "bad.mogrt"
        bad.write_bytes(_zip_bytes({"definition.json": "{bad", "project.aegraphic": b""}))
        code, _, err = run_cli(mogrt_extract.main, [str(bad), str(self.tmp / "w")])
        self.assertEqual(code, 1)
        self.assertIn("not valid JSON", err)

    def test_inner_not_a_zip(self):
        bad = self.tmp / "bad.mogrt"
        definition = (FIXTURES / "lower-third.definition.json").read_text()
        bad.write_bytes(_zip_bytes({"definition.json": definition, "project.aegraphic": b"junk"}))
        code, _, err = run_cli(mogrt_extract.main, [str(bad), str(self.tmp / "w")])
        self.assertEqual(code, 1)
        self.assertIn("project.aegraphic is not a ZIP", err)

    def test_no_aep(self):
        p = make_ae_mogrt(self.tmp / "empty.mogrt", {"readme.txt": b"x"})
        with self.assertRaisesRegex(MogrtError, "no .aep"):
            mogrt.extract_project(p, self.tmp / "w")


VALUES = {
    "Name": {"Text": "Grace Hopper", "Size": 72},
    "Role": "Rear Admiral",
    "Accent Color": "#ff8000",
    "Bar Width": 800,
    "Style": "Outline",
    "Show Logo": True,
    "Logo Image": "https://files.example/logos/navy.png",
    "Logo Position": {"x": 1600, "y": 900},
    "Logo Scale": 80,
}


class TestMogrtJob(Base):
    def job(self, values=VALUES, *extra):
        code, out, err = run_cli(mogrt_job.main, [str(self.mogrt), self.write_json("v.json", values),
                                                  "--src", "https://files.example/lower-third.mogrt", *extra])
        self.assertEqual(code, 0, err)
        return json.loads(out)

    def test_mogrt_mode_job(self):
        job = self.job(VALUES, "--output", "//render/out/gh.mp4", "--output-module", "H.264", "--output-ext", "mp4")
        self.assertEqual(nexjob.validate(job), [])
        t = job["template"]
        self.assertEqual((t["src"], t["composition"]), ("https://files.example/lower-third.mogrt", "__mogrt__"))
        self.assertEqual((t["outputModule"], t["outputExt"]), ("H.264", "mp4"))
        action = job["actions"]["predownload"][0]
        self.assertEqual(action["module"], "@nexrender/action-mogrt")
        params = action["params"]
        self.assertEqual(params["Name"], {"Text": "Grace Hopper", "Size": 72})
        self.assertEqual(params["Accent Color"], [1.0, 0.502, 0.0, 1])
        self.assertEqual(params["Style"], 3)
        self.assertEqual(params["Logo"]["Logo Position"], [1600, 900])
        self.assertEqual(params["Logo"]["Logo Scale"], [80, 80])
        self.assertNotIn("Logo Image", params)
        ref = params["Logo"]["Logo Image"]
        self.assertEqual(ref, "$ref-logo-image.png")
        self.assertEqual(job["assets"], [{"type": "image", "src": "https://files.example/logos/navy.png",
                                          "layerName": ref}])
        modules = [a["module"] for a in job["actions"]["postrender"]]
        self.assertEqual(modules, ["@nexrender/action-encode", "@nexrender/action-copy"])
        self.assertEqual(job["actions"]["postrender"][1]["input"], job["actions"]["postrender"][0]["output"])

    def test_video_media(self):
        job = self.job({"Logo Image": "file:///W:/media/loop.mov"})
        self.assertEqual(job["assets"][0]["type"], "video")

    def test_no_output_no_postrender(self):
        self.assertEqual(self.job({"Role": "x"})["actions"]["postrender"], [])

    def test_bad_values(self):
        cases = [({"Nope": 1}, "no parameter"), ({"Bar Width": 5000}, "outside the range"),
                 ({"Style": "Neon"}, "not an option"), ({"Style": 4}, "from 1 to 3"),
                 ({"Show Logo": "yes"}, "true or false"), ({"Accent Color": [2, 0, 0]}, "0 to 1"),
                 ({"Logo Position": [1]}, r"\[x, y\]"), ({"Role": {"expression": "time"}}, "aep mode")]
        for values, message in cases:
            with self.subTest(values=values), self.assertRaisesRegex(MogrtError, message):
                nexjob.build_job(self.definition, values, mode="mogrt", src="x.mogrt")

    def test_src_must_be_mogrt(self):
        with self.assertRaisesRegex(MogrtError, "must end with .mogrt"):
            nexjob.build_job(self.definition, {}, mode="mogrt", src="https://x/LowerThird.aep")

    def test_premiere_job_refused(self):
        p = make_ppro_mogrt(self.tmp / "title.mogrt")
        code, _, err = run_cli(mogrt_job.main, [str(p), self.write_json("v.json", {"Title": "x"})])
        self.assertEqual(code, 1)
        self.assertIn("only an After Effects MOGRT", err)


class TestAepJob(Base):
    MAP = {
        "Name": {"layerName": "Name", "property": "Source Text"},
        "Accent Color": {"layerName": "Controls", "property": "Effects.Accent Color.Color"},
        "Logo Image": {"layerName": "logo.png", "composition": "Lower Third Main->Logo"},
        "Bar Tilt": {"layerName": "Bar", "property": "Rotation"},
    }

    def test_aep_mode_job(self):
        values = {"Name": {"Text": "Grace Hopper", "Size": 72}, "Accent Color": [1, 0, 0],
                  "Logo Image": "file:///W:/media/navy.png", "Bar Tilt": {"expression": "time * 10"}}
        code, out, err = run_cli(mogrt_job.main, [
            str(self.mogrt), self.write_json("v.json", values), "--mode", "aep",
            "--src", "file:///W:/work/LowerThird.aep", "--map", self.write_json("m.json", self.MAP),
            "--output", "W:/out/gh.mov", "--no-encode"])
        self.assertEqual(code, 0, err)
        job = json.loads(out)
        self.assertEqual(nexjob.validate(job), [])
        self.assertEqual(job["template"]["composition"], "Lower Third Main")
        self.assertNotIn("predownload", job["actions"])
        self.assertEqual(job["assets"], [
            {"type": "data", "layerName": "Name", "property": "Source Text", "value": "Grace Hopper"},
            {"type": "data", "layerName": "Name", "property": "Source Text.fontSize", "value": 72},
            {"type": "data", "layerName": "Controls", "property": "Effects.Accent Color.Color", "value": [1, 0, 0, 1]},
            {"type": "image", "src": "file:///W:/media/navy.png", "layerName": "logo.png",
             "composition": "Lower Third Main->Logo"},
            {"type": "data", "layerName": "Bar", "property": "Rotation", "expression": "time * 10"},
        ])
        self.assertEqual(job["actions"]["postrender"], [{"module": "@nexrender/action-copy", "output": "W:/out/gh.mov"}])

    def test_unmapped_param(self):
        with self.assertRaisesRegex(MogrtError, "no layerName"):
            nexjob.build_job(self.definition, {"Role": "x"}, mode="aep", src="a.aep", composition="c", mapping=self.MAP)

    def test_aep_needs_src(self):
        code, _, err = run_cli(mogrt_job.main, [str(self.mogrt), self.write_json("v.json", {}), "--mode", "aep"])
        self.assertEqual(code, 1)
        self.assertIn("needs --src", err)


class TestValidate(unittest.TestCase):
    def test_finds_problems(self):
        job = {"template": {"src": "a.aep"}, "assets": [{"type": "data", "layerName": "x"}, {"type": "font"}],
               "actions": {"postrender": [{}]}}
        problems = nexjob.validate(job)
        self.assertEqual(len(problems), 4)


if __name__ == "__main__":
    unittest.main()
