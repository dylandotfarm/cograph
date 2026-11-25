"""Tests for the usd-edit scripts: build a stage, edit a fixture through an override layer, and read both back."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent / "scripts"
FIXTURE = HERE / "fixtures" / "from_blender.usda"
sys.path.insert(0, str(SCRIPTS))

from pxr import Sdf, Usd, UsdGeom  # noqa: E402

import usdedit  # noqa: E402


def cli(script: str, *args: str) -> tuple[int, dict | None, str]:
    """Run a CLI script in a new process, so that each read opens the file again."""
    r = subprocess.run([sys.executable, str(SCRIPTS / script), *args],
                       capture_output=True, text=True, check=False)
    data = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else None
    return r.returncode, data, r.stderr


def write_json(path: Path, data: object) -> str:
    path.write_text(json.dumps(data), encoding="utf-8")
    return str(path)


def close(a, b, places: int = 4) -> bool:
    return all(abs(x - y) < 10 ** -places for x, y in zip(a, b))


class TestBuildStage(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.stage = str(self.dir / "shot.usda")

    def test_help(self) -> None:
        for script in ("usd_stage.py", "usd_camera.py", "usd_xform.py", "usd_inspect.py"):
            r = subprocess.run([sys.executable, str(SCRIPTS / script), "--help"],
                               capture_output=True, text=True, check=False)
            self.assertEqual(r.returncode, 0, script)
            self.assertIn("usage", r.stdout)

    def test_new_camera_and_animation(self) -> None:
        code, out, err = cli("usd_stage.py", "new", self.stage, "--up-axis", "Y",
                             "--meters-per-unit", "0.01", "--fps", "25", "--start", "1", "--end", "50")
        self.assertEqual(code, 0, err)
        self.assertEqual(out["timeCodesPerSecond"], 25.0)

        cam_keys = write_json(self.dir / "cam.json", [
            {"time": 1, "translate": [0, 150, 600], "rotate": [-10, 0, 0], "focalLength": 35},
            {"time": 75, "translate": [200, 150, 600], "rotate": [-10, 20, 0], "focalLength": 50},
        ])
        code, out, err = cli("usd_camera.py", self.stage, "/World/cams/main", "--focal-length", "35",
                             "--h-aperture", "36", "--v-aperture", "24", "--near", "1", "--far", "50000",
                             "--focus-distance", "600", "--fstop", "2.8", "--keys", cam_keys)
        self.assertEqual(code, 0, err)
        self.assertIn("focalLength", out["animated"])
        self.assertIn("xformOp:translate", out["animated"])

        code, out, err = cli("usd_xform.py", self.stage, "/World/logo", "--define", "--scale", "2,2,2",
                             "--keys", write_json(self.dir / "logo.json", [
                                 {"time": 1, "rotate": [0, 0, 0]}, {"time": 25, "rotate": [0, 360, 0]}]))
        self.assertEqual(code, 0, err)
        self.assertEqual(out["droppedOps"], [])

        code, info, err = cli("usd_inspect.py", self.stage, "--time", "38")
        self.assertEqual(code, 0, err)
        self.assertEqual(info["upAxis"], "Y")
        self.assertEqual(info["metersPerUnit"], 0.01)
        self.assertEqual(info["endTimeCode"], 75.0, "the keys extend the time range")
        types = {p["path"]: p["type"] for p in info["prims"]}
        self.assertEqual(types["/World/cams"], "Xform")
        self.assertEqual(types["/World/cams/main"], "Camera")
        cam = info["cameras"][0]
        self.assertAlmostEqual(cam["focalLengthMm"], 42.5, places=3)
        self.assertEqual(cam["horizontalApertureMm"], 36.0)
        self.assertEqual(cam["clippingRange"], [1.0, 50000.0])
        self.assertTrue(close(cam["worldPosition"], [100, 150, 600]))
        attrs = {a["attribute"]: a for a in info["animated"]}
        self.assertEqual(attrs["/World/logo.xformOp:rotateXYZ"]["count"], 2)

        stage = Usd.Stage.Open(self.stage)
        cam_prim = UsdGeom.Camera.Get(stage, "/World/cams/main")
        self.assertAlmostEqual(cam_prim.GetFocalLengthAttr().Get(1), 35.0, places=4)
        self.assertAlmostEqual(cam_prim.GetFStopAttr().Get(), 2.8, places=4)
        self.assertAlmostEqual(cam_prim.GetFocusDistanceAttr().Get(), 600.0)
        logo = UsdGeom.Xformable(stage.GetPrimAtPath("/World/logo"))
        self.assertEqual([op.GetOpName() for op in logo.GetOrderedXformOps()],
                         ["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"])
        rot = stage.GetAttributeAtPath("/World/logo.xformOp:rotateXYZ")
        self.assertTrue(close(rot.Get(13), [0, 180, 0]))
        self.assertTrue(close(rot.Get(100), [0, 360, 0]), "USD holds the last sample after the last key")
        self.assertTrue(close(stage.GetAttributeAtPath("/World/logo.xformOp:scale").Get(), [2, 2, 2]))

    def test_keys_again_replace_the_old_samples(self) -> None:
        usdedit.make_stage(self.stage)
        stage = usdedit.open_stage(self.stage)
        usdedit.define_xform(stage, "/World/a")
        usdedit.set_transform(stage, "/World/a", keys=[{"time": 1, "translate": [0, 0, 0]},
                                                       {"time": 10, "translate": [9, 0, 0]}])
        usdedit.set_transform(stage, "/World/a", keys=[{"time": 5, "translate": [1, 1, 1]}])
        attr = stage.GetAttributeAtPath("/World/a.xformOp:translate")
        self.assertEqual(attr.GetTimeSamples(), [5.0])

    def test_static_value_clears_old_samples(self) -> None:
        usdedit.make_stage(self.stage)
        keys = write_json(self.dir / "k.json", [{"time": 1, "translate": [0, 0, 0]},
                                                 {"time": 10, "translate": [9, 0, 0]}])
        code, _, err = cli("usd_xform.py", self.stage, "/World/a", "--define", "--keys", keys)
        self.assertEqual(code, 0, err)
        code, out, err = cli("usd_xform.py", self.stage, "/World/a", "--translate", "5,5,5")
        self.assertEqual(code, 0, err)
        self.assertEqual(out["clearedSamples"], ["xformOp:translate"])
        stage = Usd.Stage.Open(self.stage)
        attr = stage.GetAttributeAtPath("/World/a.xformOp:translate")
        self.assertEqual(attr.GetNumTimeSamples(), 0)
        self.assertTrue(close(attr.Get(5), [5, 5, 5]))

    def test_static_value_with_keys_in_one_call_keeps_keys(self) -> None:
        usdedit.make_stage(self.stage)
        stage = usdedit.open_stage(self.stage)
        usdedit.define_xform(stage, "/World/a")
        result = usdedit.set_transform(stage, "/World/a", translate=[5, 5, 5],
                                       keys=[{"time": 1, "translate": [0, 0, 0]},
                                             {"time": 10, "translate": [9, 0, 0]}])
        self.assertEqual(result["clearedSamples"], [])
        self.assertEqual(stage.GetAttributeAtPath("/World/a.xformOp:translate").GetTimeSamples(), [1.0, 10.0])

    def test_static_lens_value_clears_old_samples(self) -> None:
        usdedit.make_stage(self.stage)
        stage = usdedit.open_stage(self.stage)
        usdedit.set_camera(stage, "/World/cam", {}, [{"time": 1, "focalLength": 35},
                                                    {"time": 10, "focalLength": 50}])
        result = usdedit.set_camera(stage, "/World/cam", {"focalLength": 24})
        self.assertEqual(result["clearedSamples"], ["focalLength"])
        attr = UsdGeom.Camera.Get(stage, "/World/cam").GetFocalLengthAttr()
        self.assertEqual(attr.GetNumTimeSamples(), 0)
        self.assertAlmostEqual(attr.Get(5), 24.0, places=4)

    def test_lens_unit(self) -> None:
        stage = Usd.Stage.CreateInMemory()
        UsdGeom.SetStageMetersPerUnit(stage, 0.01)
        self.assertAlmostEqual(usdedit.lens_unit_factor(stage), 1.0)
        UsdGeom.SetStageMetersPerUnit(stage, 1.0)
        self.assertAlmostEqual(usdedit.lens_unit_factor(stage), 0.01)


class TestOverrideLayer(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.source = self.dir / "from_blender.usda"
        shutil.copy(FIXTURE, self.source)
        self.before = self.source.read_bytes()
        self.edits = str(self.dir / "edits.usda")

    def test_edit_through_override_layer(self) -> None:
        code, out, err = cli("usd_stage.py", "override", str(self.source), self.edits)
        self.assertEqual(code, 0, err)
        self.assertEqual(out["upAxis"], "Z", "the override layer keeps the metadata of the source")
        self.assertEqual(out["metersPerUnit"], 1.0)
        self.assertEqual(len(out["layers"]), 2)

        code, out, err = cli("usd_xform.py", self.edits, "/root/Logo", "--translate", "0,0,3",
                             "--keys", write_json(self.dir / "k.json", [
                                 {"time": 1, "scale": [1, 1, 1]}, {"time": 48, "scale": [2, 2, 2]}]))
        self.assertEqual(code, 0, err)
        self.assertEqual(out["droppedOps"], ["xformOp:transform"])

        code, out, err = cli("usd_camera.py", self.edits, "/root/Camera/Camera", "--focal-length", "35")
        self.assertEqual(code, 0, err)
        self.assertEqual(out["animated"], [])
        code, out, err = cli("usd_xform.py", self.edits, "/root/Camera", "--keys",
                             write_json(self.dir / "c.json", [{"time": 1, "rotate": [80, 0, 0]},
                                                              {"time": 96, "rotate": [80, 0, 45]}]))
        self.assertEqual(code, 0, err)

        self.assertEqual(self.source.read_bytes(), self.before, "the source file must not change")

        layer = Sdf.Layer.FindOrOpen(self.edits)
        self.assertEqual(layer.GetPrimAtPath("/root/Logo").specifier, Sdf.SpecifierOver)
        cam_spec = layer.GetPrimAtPath("/root/Camera/Camera")
        self.assertEqual(list(cam_spec.attributes.keys()), ["focalLength"],
                         "a lens edit writes no transform ops on the camera")
        self.assertEqual(list(layer.subLayerPaths), ["from_blender.usda"])

        code, info, err = cli("usd_inspect.py", self.edits, "--time", "48", "--samples")
        self.assertEqual(code, 0, err)
        cam = info["cameras"][0]
        self.assertAlmostEqual(cam["focalLengthMm"], 35.0, places=3)
        self.assertAlmostEqual(cam["horizontalApertureMm"], 36.0, places=3)
        self.assertEqual(info["endTimeCode"], 96.0)
        attrs = {a["attribute"]: a for a in info["animated"]}
        rot = attrs["/root/Camera.xformOp:rotateXYZ"]
        self.assertEqual([s[0] for s in rot["samples"]], [1.0, 96.0], "the edit layer samples win")

        stage = Usd.Stage.Open(self.edits)
        logo = UsdGeom.Xformable(stage.GetPrimAtPath("/root/Logo"))
        m = logo.ComputeLocalToWorldTransform(Usd.TimeCode(48))
        self.assertTrue(close(m.ExtractTranslation(), [0, 0, 3]))
        self.assertAlmostEqual(m.GetRow3(0).GetLength(), 2.0, places=4)
        cam_xf = stage.GetAttributeAtPath("/root/Camera.xformOp:translate")
        self.assertTrue(close(cam_xf.Get(), [0, -8, 1.5]), "a value from the source stays")
        mat = stage.GetPrimAtPath("/root/_materials/LogoMat/Principled_BSDF")
        self.assertEqual(mat.GetAttribute("info:id").Get(), "UsdPreviewSurface")


class TestErrors(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.stage = str(self.dir / "s.usda")
        usdedit.make_stage(self.stage)

    def test_missing_prim(self) -> None:
        code, _, err = cli("usd_xform.py", self.stage, "/World/none", "--translate", "1,2,3")
        self.assertEqual(code, 1)
        self.assertIn("no prim", err)

    def test_new_does_not_replace_a_file(self) -> None:
        code, _, err = cli("usd_stage.py", "new", self.stage)
        self.assertEqual(code, 1)
        self.assertIn("--force", err)
        code, _, err = cli("usd_stage.py", "new", self.stage, "--force", "--up-axis", "Z")
        self.assertEqual(code, 0, err)

    def test_bad_keys(self) -> None:
        bad = write_json(self.dir / "bad.json", [{"time": 1, "translate": [1, 2]}])
        code, _, err = cli("usd_xform.py", self.stage, "/World", "--keys", bad)
        self.assertEqual(code, 1)
        self.assertIn("3 numbers", err)

    def test_camera_on_mesh(self) -> None:
        stage = usdedit.open_stage(self.stage)
        UsdGeom.Mesh.Define(stage, "/World/m")
        with self.assertRaises(usdedit.UsdEditError):
            usdedit.set_camera(stage, "/World/m", {"focalLength": 35})

    def test_bad_clipping(self) -> None:
        stage = usdedit.open_stage(self.stage)
        with self.assertRaises(usdedit.UsdEditError):
            usdedit.set_camera(stage, "/World/c", {"near": 10, "far": 1})


if __name__ == "__main__":
    unittest.main()
