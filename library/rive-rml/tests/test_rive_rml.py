"""Tests for the rive-rml scripts: write RML from a spec, check RML, read .riv files, and build with the Rive CLI."""

from __future__ import annotations

import copy
import io
import json
import math
import shutil
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures"
sys.path.insert(0, str(HERE.parent / "scripts"))

import rive_build  # noqa: E402
import riv_info  # noqa: E402
import rml  # noqa: E402

SPEC = json.loads((FIXTURES / "button.json").read_text(encoding="utf-8"))


def by_id(root: ET.Element) -> dict[str, ET.Element]:
    return {el.get("id", ""): el for el in root.iter() if el.get("id")}


class WriteRml(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def test_project_files(self) -> None:
        files = rml.write_project(SPEC, self.tmp / "button")
        self.assertEqual([f.name for f in files], ["rive.yaml", "scene.rml"])
        self.assertEqual((self.tmp / "button" / "rive.yaml").read_text(), 'name: button\nmain: "Button"\n')
        root = ET.parse(self.tmp / "button" / "scene.rml").getroot()
        self.assertEqual((root.tag, root.get("version"), root.get("kind")), ("Rive", "1", "fragment"))
        self.assertTrue(rml.check([self.tmp / "button"])["ok"])

    def test_no_overwrite_without_force(self) -> None:
        rml.write_project(SPEC, self.tmp / "p")
        with self.assertRaises(rml.SpecError):
            rml.write_project(SPEC, self.tmp / "p")
        rml.write_project(SPEC, self.tmp / "p", force=True)

    def test_artboard_and_shapes(self) -> None:
        root = rml.build_rml(SPEC)
        board = root.find("Artboard")
        assert board is not None
        self.assertEqual((board.get("width"), board.get("height"), board.get("name")), ("400", "200", "Button"))
        self.assertEqual(by_id(root)[board.get("styleId", "")].tag, "LayoutComponentStyle")
        self.assertEqual(board.find("Fill/SolidColor").get("colorValue"), "FF1D1D1D")
        pill, dot = board.findall("Shape")
        self.assertEqual(pill.find("Rectangle").get("cornerRadiusTL"), "36")
        self.assertEqual(pill.find("Stroke").get("thickness"), "3")
        self.assertEqual(dot.find("Ellipse").get("width"), "24")
        self.assertEqual(dot.find("Fill/SolidColor").get("colorValue"), "FFFF5A3C")

    def test_animation_keys(self) -> None:
        root = rml.build_rml(SPEC)
        ids = by_id(root)
        idle, press = root.iter("LinearAnimation")
        self.assertEqual((idle.get("loopValue"), idle.get("duration")), ("pingPong", "120"))
        self.assertEqual(press.get("duration"), "12")
        keyed = idle.find("KeyedObject")
        self.assertEqual(ids[keyed.get("objectId", "")].get("name"), "Dot")
        self.assertEqual(keyed.find("KeyedProperty").get("propertyKey"), "13")
        rotation = press.findall("KeyedObject")[1].find("KeyedProperty")
        self.assertEqual(rotation.get("propertyKey"), "15")
        last = rotation.findall("KeyFrameDouble")[-1]
        self.assertAlmostEqual(float(last.get("value", "0")), math.pi / 2, places=6)
        self.assertEqual(last.get("interpolationType"), "hold")

    def test_state_machine(self) -> None:
        root = rml.build_rml(SPEC)
        ids = by_id(root)
        board = root.find("Artboard")
        machine = ids[board.get("defaultStateMachineId", "")]
        self.assertEqual((machine.tag, machine.get("name")), ("StateMachine", "Main"))
        self.assertEqual([el.tag for el in machine][:3], ["StateMachineBool", "StateMachineNumber", "StateMachineTrigger"])
        self.assertEqual(machine.find("StateMachineNumber").get("value"), "2")
        layer = machine.find("StateMachineLayer")
        for tag in ("AnyState", "EntryState", "ExitState"):
            self.assertIsNotNone(layer.find(tag), tag)
        entry_to = ids[layer.find("EntryState/StateTransition").get("stateToId", "")]
        self.assertEqual(ids[entry_to.get("animationId", "")].get("name"), "Idle")
        idle, press = layer.findall("AnimationState")
        go = idle.find("StateTransition")
        self.assertEqual(go.get("duration"), "150")
        self.assertEqual(go.find("TransitionBoolCondition").get("opValue"), "equal")
        back = press.find("StateTransition")
        self.assertEqual(back.find("TransitionBoolCondition").get("opValue"), "notEqual")
        number = back.find("TransitionNumberCondition")
        self.assertEqual((number.get("opValue"), number.get("value")), ("lessThan", "5"))
        trigger = layer.find("AnyState/StateTransition/TransitionTriggerCondition")
        self.assertEqual(ids[trigger.get("inputId", "")].get("name"), "reset")

    def test_bad_specs(self) -> None:
        cases = [
            ("shapes", 0, "type", "star"),
            ("shapes", 0, "fill", "blue"),
            ("animations", 0, "loop", "forever"),
        ]
        for key, index, field, value in cases:
            spec = copy.deepcopy(SPEC)
            spec[key][index][field] = value
            with self.assertRaises(rml.SpecError, msg=f"{key}.{field}={value}"):
                rml.build_rml(spec)
        spec = copy.deepcopy(SPEC)
        spec["stateMachine"]["transitions"][0]["when"][0]["input"] = "missing"
        with self.assertRaises(rml.SpecError):
            rml.build_rml(spec)
        spec = copy.deepcopy(SPEC)
        spec["animations"][0]["keys"][0]["property"] = "skew"
        with self.assertRaises(rml.SpecError):
            rml.build_rml(spec)

    def test_cli_write(self) -> None:
        out = io.StringIO()
        with redirect_stdout(out):
            code = rml.main(["write", str(FIXTURES / "button.json"), str(self.tmp / "cli")])
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(out.getvalue())["ok"])


class CheckRml(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def write(self, name: str, text: str) -> Path:
        path = self.tmp / name
        path.write_text(text, encoding="utf-8")
        return path

    def test_official_sample_passes(self) -> None:
        report = rml.check([FIXTURES / "settle_probe.rml"])
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["counts"]["Artboard"], 2)
        self.assertEqual(report["counts"]["ViewModel"], 2)

    def test_errors(self) -> None:
        bad = self.write("bad.rml", """<Rive version="1" kind="fragment">
  <Backboard/>
  <Artboard width="10" height="10" defaultStateMachineId="0:99" name="A" id="0:1">
    <Shape name="S" id="0:1"><Fill><SolidColor colorValue="#FF0000"/></Fill></Shape>
    <LinearAnimation duration="10" name="L" id="0:3"/>
    <StateMachine name="M" id="0:4">
      <StateMachineLayer name="Layer" id="0:5">
        <AnimationState animationId="0:1" id="0:6">
          <StateTransition stateToId="0:3"><TransitionTriggerCondition inputId="0:3"/></StateTransition>
        </AnimationState>
      </StateMachineLayer>
    </StateMachine>
  </Artboard>
</Rive>""")
        errors = "\n".join(rml.check([bad])["errors"])
        for text in ("Backboard", "id 0:1 is on", "0:99", "ARGB", "no <EntryState>",
                     "points to <Artboard>, not to LinearAnimation", "not to AnimationState",
                     "an input that is not in state machine"):
            self.assertIn(text, errors)

    def test_root_and_xml(self) -> None:
        self.assertIn("not <Rive>", rml.check([self.write("a.rml", "<Scene/>")])["errors"][0])
        self.assertIn("kind", rml.check([self.write("b.rml", '<Rive version="1"/>')])["errors"][0])
        self.assertFalse(rml.check([self.write("c.rml", "<Rive")])["ok"])

    def test_project_folder_needs_yaml_and_shares_ids(self) -> None:
        folder = self.tmp / "proj"
        (folder / "data").mkdir(parents=True)
        (folder / "scene.rml").write_text('<Rive version="1" kind="fragment">'
                                          '<Artboard viewModelId="0:40" width="1" height="1" id="0:2"/></Rive>')
        (folder / "data" / "vm.rml").write_text('<Rive version="1" kind="fragment"><ViewModel id="0:40"/></Rive>')
        report = rml.check([folder])
        self.assertIn("no rive.yaml", report["errors"][0])
        (folder / "rive.yaml").write_text("name: proj\n")
        report = rml.check([folder])
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(len(report["files"]), 2)


class ReadRiv(unittest.TestCase):
    """The fixtures are test files of rive-app/rive-runtime (MIT); its unit tests give the expected values."""

    def read(self, name: str, **kw: bool) -> dict:
        return riv_info.read_riv((FIXTURES / name).read_bytes(), **kw)

    def test_multiple_state_machines(self) -> None:
        info = self.read("multiple_state_machines.riv")
        self.assertEqual(info["problems"], [])
        self.assertEqual(info["version"].split(".")[0], "7")
        (board,) = info["artboards"]
        self.assertEqual((board["width"], board["height"]), (500.0, 500.0))
        self.assertEqual(len(board["animations"]), 1)
        self.assertEqual([m["name"] for m in board["stateMachines"]], ["four", "three", "two", "one"])
        self.assertTrue(all(m["layers"] == ["Layer 1"] for m in board["stateMachines"]))

    def test_trigger_input(self) -> None:
        info = self.read("state_machine_triggers.riv")
        (machine,) = info["artboards"][0]["stateMachines"]
        self.assertEqual(machine["inputs"], [{"name": "Trigger 1", "type": "trigger"}])
        self.assertEqual(info["artboards"][0]["animations"][0]["name"], "Timeline 1")

    def test_bool_input(self) -> None:
        info = self.read("hit_test_solos.riv")
        (machine,) = info["artboards"][0]["stateMachines"]
        self.assertEqual(machine["inputs"], [{"name": "hovered", "type": "boolean", "value": False}])

    def test_view_models_and_objects(self) -> None:
        info = self.read("listener_input_values.riv", with_objects=True)
        self.assertEqual(info["problems"], [])
        (model,) = info["viewModels"]
        self.assertEqual(model["name"], "Inputs")
        self.assertIn({"name": "typed", "type": "string"}, model["properties"])
        self.assertIn({"name": "keyDown", "type": "boolean"}, model["properties"])
        self.assertEqual(info["artboards"][0]["objects"]["StateMachineListener"], 7)

    def test_not_riv(self) -> None:
        with self.assertRaises(riv_info.RivError):
            riv_info.read_riv(b"PK\x03\x04 not a riv")

    def test_truncated_file_keeps_what_it_read(self) -> None:
        data = (FIXTURES / "multiple_state_machines.riv").read_bytes()
        info = riv_info.read_riv(data[:-20])
        self.assertTrue(info["problems"])
        self.assertEqual(info["artboards"][0]["width"], 500.0)


class BuildCommand(unittest.TestCase):
    def test_commands(self) -> None:
        p = Path("proj")
        self.assertEqual(rive_build.command("verify", p), ["rive", "proj", "--verify", "--format=json"])
        self.assertEqual(rive_build.command("publish", p), ["rive", "proj", "--publish", "--format=json"])
        self.assertEqual(rive_build.command("inspect", p, artboard="Main"),
                         ["rive", "inspect", "proj", "--json", "--artboard=Main"])
        shot = rive_build.command("screenshot", p, png=Path("out/a.png"), advance="1s", viewport="800x600")
        self.assertTrue(Path(shot[2].removeprefix("--screenshot=")).is_absolute())
        self.assertEqual(shot[3:], ["--advance=1s", "--viewport=800x600"])

    def test_bad_values(self) -> None:
        for kw in ({"advance": "-1"}, {"advance": "1.5"}, {"viewport": "800"}):
            with self.assertRaises(ValueError):
                rive_build.command("screenshot", Path("p"), png=Path("a.png"), **kw)
        with self.assertRaises(ValueError):
            rive_build.command("screenshot", Path("p"))

    def test_dry_run_checks_rml_first(self) -> None:
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        rml.write_project(SPEC, tmp / "ok")
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(rive_build.main(["verify", str(tmp / "ok"), "--dry-run"]), 0)
        (tmp / "bad").mkdir()
        with redirect_stdout(io.StringIO()):
            self.assertEqual(rive_build.main(["verify", str(tmp / "bad"), "--dry-run"]), 1)


@unittest.skipUnless(rive_build.find_rive(), "the Rive CLI (rive) is not installed")
class WithRiveCli(unittest.TestCase):
    def test_verify_and_screenshot(self) -> None:
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        rml.write_project(SPEC, tmp / "button")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(rive_build.main(["verify", str(tmp / "button")]), 0)
            self.assertEqual(rive_build.main(["screenshot", str(tmp / "button"), str(tmp / "b.png")]), 0)
        self.assertEqual((tmp / "b.png").read_bytes()[:4], b"\x89PNG")


if __name__ == "__main__":
    unittest.main()
