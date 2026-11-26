"""Tests for the nuke-comp scripts. Only the render test needs Nuke."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "..", "scripts")
FIXTURES = os.path.join(HERE, "fixtures")
sys.path.insert(0, SCRIPTS)

import nk  # noqa: E402
import nk_render  # noqa: E402
from nk_retarget import retarget  # noqa: E402

COMP = os.path.join(FIXTURES, "sh010_comp_v003.nk")
GRAPH = os.path.join(FIXTURES, "graph.json")


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def edge_set(script):
    return {(e["from"], e["to"], e["input"]) for e in script.edges()}


def run_cli(name, *args):
    return subprocess.run([sys.executable, os.path.join(SCRIPTS, name), *args],
                          capture_output=True, text=True, check=False)


class ParseFixture(unittest.TestCase):
    def setUp(self):
        self.s = nk.parse(read(COMP))

    def test_header_and_root(self):
        self.assertEqual(self.s.version, "15.1 v1")
        self.assertEqual(self.s.root.get("first_frame"), "1001")
        self.assertEqual(self.s.root.get("last_frame"), "1048")
        self.assertEqual(self.s.root.get("fps"), "24")
        fmt = nk.parse_format(self.s.root.knob("format").raw)
        self.assertEqual(fmt, {"width": 1920, "height": 1080, "pixelAspect": 1.0, "name": "HD_1080"})

    def test_nodes(self):
        names = [n.path for n in self.s.nodes]
        self.assertEqual(len(names), 16)
        self.assertIn("Lift_Group.Grade_Lift", names)
        self.assertEqual([n.name for n in self.s.of_class("Read")], ["Read_FG", "Read_BG"])

    def test_merge_inputs_b_then_a(self):
        self.assertEqual(self.s.node("Merge_FG").inputs, ["Grade_BG", "Blur_FG"])

    def test_set_push_and_push_0(self):
        self.assertEqual(self.s.node("Write_BGPrecomp").inputs, ["Grade_BG"])
        self.assertEqual(self.s.node("Merge_NoB").inputs, [None, "Constant_Slate"])
        self.assertEqual(self.s.node("Constant_Slate").inputs, [])

    def test_group(self):
        self.assertEqual(self.s.node("Lift_Group").inputs, ["Merge_FG"])
        self.assertEqual(self.s.node("Lift_Group.Grade_Lift").inputs, ["Lift_Group.Input1"])
        self.assertEqual(self.s.node("Text_Slate").inputs, ["Lift_Group"])

    def test_merge_after_group(self):
        text = ("Constant {\n inputs 0\n name A\n}\nGroup {\n inputs 0\n name G\n}\n"
                " Output {\n  inputs 0\n  name Output1\n }\nend_group\nMerge2 {\n inputs 2\n name M\n}\n")
        s = nk.parse(text)
        self.assertEqual(s.node("M").inputs, ["G", "A"])
        self.assertEqual(s.node("G").inputs, [])

    def test_knob_values(self):
        self.assertEqual(self.s.node("Transform_FG").knob("translate").raw, "{{curve x1001 -40 x1048 25} 12}")
        self.assertEqual(self.s.node("Text_Slate").get("message"), "SH010 COMP V003 {temp}")
        self.assertEqual(self.s.node("Write_Comp").get("compression"), "Zip (1 scanline)")
        self.assertEqual(self.s.node("Lift_Group").get("lift"), "0.02")

    def test_summary_is_json(self):
        data = json.loads(json.dumps(nk.summary(self.s)))
        self.assertEqual(data["root"]["format"]["name"], "HD_1080")
        self.assertEqual(len(data["edges"]), 13)


class Build(unittest.TestCase):
    def setUp(self):
        self.graph = json.loads(read(GRAPH))
        self.text = nk.build(self.graph)
        self.s = nk.parse(self.text)

    def test_header(self):
        lines = self.text.splitlines()
        self.assertEqual(lines[1], "version 15.1 v1")
        self.assertEqual(lines[2], "Root {")
        r = self.s.root
        self.assertEqual((r.get("first_frame"), r.get("last_frame"), r.get("fps")), ("1001", "1024", "24"))
        self.assertEqual(r.get("format"), "1920 1080 0 0 1920 1080 1 HD_1080")

    def test_graph_round_trip(self):
        want = {(src, n["name"], i) for n in self.graph["nodes"]
                for i, src in enumerate(n["inputs"]) if src}
        self.assertEqual(edge_set(self.s), want)
        self.assertEqual(sorted(n.name for n in self.s.nodes), sorted(n["name"] for n in self.graph["nodes"]))

    def test_inputs_lines(self):
        self.assertIn("Merge2 {\n inputs 2\n", self.text)
        self.assertIn("Read {\n inputs 0\n", self.text)
        self.assertIn("set N00000001 [stack 0]", self.text)
        self.assertIn("push $N00000001", self.text)

    def test_knobs(self):
        read_bg = self.s.node("Read_BG")
        self.assertEqual(read_bg.get("origfirst"), "1001")
        self.assertEqual(read_bg.get("origset"), "true")
        self.assertEqual(self.s.node("Write_Comp").get("use_limit"), "true")
        self.assertEqual(self.s.node("Text_Slate").get("message"), 'SH020 "COMP" V001')
        self.assertEqual(self.s.node("Transform_Card").knob("translate").raw, "{{curve x1001 -200 x1024 0} 0}")
        self.assertEqual(self.s.node("Grade_BG").knob("white").raw, "{1.05 1 0.95 1}")
        self.assertEqual(self.s.node("Grade_BG").get("xpos"), "0")

    def test_empty_input_and_mask(self):
        g = {"nodes": [
            {"class": "Constant", "name": "C", "inputs": []},
            {"class": "Constant", "name": "M", "inputs": []},
            {"class": "Merge2", "name": "Mg", "inputs": [None, "C"], "mask": "M"},
        ]}
        text = nk.build(g)
        self.assertIn("inputs 2+1", text)
        self.assertEqual(nk.parse(text).node("Mg").inputs, [None, "C", "M"])

    def test_errors(self):
        with self.assertRaises(nk.NkError):
            nk.build({"nodes": [{"class": "Blur", "name": "B", "inputs": ["Nope"]}]})
        with self.assertRaises(nk.NkError):
            nk.build({"nodes": [{"class": "Blur", "name": "A", "inputs": ["B"]},
                                {"class": "Blur", "name": "B", "inputs": ["A"]}]})
        with self.assertRaises(nk.NkError):
            nk.build({"nodes": [{"class": "Blur", "name": "A"}, {"class": "Blur", "name": "A"}]})

    def test_rebuild_from_fixture(self):
        s = nk.parse(read(COMP))
        top = [n for n in s.nodes if not n.group and n.cls != "Group"]
        keep = {n.name for n in top}
        g = {"root": {"first": 1001, "last": 1048}, "nodes": [
            {"class": n.cls, "name": n.name,
             "inputs": [i if i in keep else None for i in n.inputs],
             "knobs": {k.name: {"raw": k.raw} for k in n.knobs if k.name not in ("name", "inputs")}}
            for n in top]}
        again = nk.parse(nk.build(g))
        self.assertEqual(again.node("Merge_FG").inputs, ["Grade_BG", "Blur_FG"])
        self.assertEqual(again.node("Merge_NoB").inputs, [None, "Constant_Slate"])
        self.assertEqual(again.node("Transform_FG").knob("translate").raw, "{{curve x1001 -40 x1048 25} 12}")


class Retarget(unittest.TestCase):
    def setUp(self):
        self.text = read(COMP)

    def test_paths_and_range(self):
        out, log = retarget(self.text, replace=[("/jobs/arcade/", "/mnt/arcade/")],
                            write_replace=[("v003", "v004")], frames=(1001, 1100),
                            read_range=True, write_range=True)
        s = nk.parse(out)
        self.assertEqual(s.node("Read_BG").get("file"), "/mnt/arcade/sh010/plates/sh010_bg_v001/sh010_bg_v001.####.exr")
        self.assertEqual(s.node("Read_FG").get("origlast"), "1100")
        self.assertEqual(s.node("Write_Comp").get("file"), "/jobs/arcade/sh010/renders/sh010_comp_v004/sh010_comp_v004.####.exr")
        self.assertEqual((s.root.get("first_frame"), s.root.get("last_frame")), ("1001", "1100"))
        self.assertEqual(s.node("Write_BGPrecomp").get("last"), "1100")
        self.assertEqual(s.node("Write_BGPrecomp").get("use_limit"), "true")
        self.assertEqual(edge_set(s), edge_set(nk.parse(self.text)))
        self.assertTrue(log)

    def test_only_changed_lines_differ(self):
        out, _ = retarget(self.text, set_file=[("Read_BG", "/plates/sh020_bg.####.exr")], frames=(990, 1048))
        old, new = self.text.splitlines(), out.splitlines()
        self.assertEqual(len(old), len(new))
        diff = [(a, b) for a, b in zip(old, new) if a != b]
        self.assertEqual(diff, [(" frame 1001", " frame 990"), (" first_frame 1001", " first_frame 990"),
                                (" file /jobs/arcade/sh010/plates/sh010_bg_v001/sh010_bg_v001.####.exr",
                                 " file /plates/sh020_bg.####.exr")])

    def test_inserts_missing_knob(self):
        text = "version 15.1 v1\nRoot {\n inputs 0\n}\nRead {\n inputs 0\n file a.exr\n name R\n}\n"
        out, _ = retarget(text, frames=(1, 50), read_range=True)
        s = nk.parse(out)
        self.assertEqual(s.root.get("last_frame"), "50")
        self.assertEqual(s.node("R").get("origfirst"), "1")
        self.assertEqual(retarget(out, frames=(1, 50), read_range=True)[0], out)

    def test_keeps_tcl_escapes(self):
        text = 'Read {\n inputs 0\n file "\\[getenv SHOW]/plates/a.exr"\n proxy "\\$SHOW/plates/p \\\\ x.exr"\n name R\n}\n'
        out, _ = retarget(text, replace=[("/plates/", "/plates2/")])
        self.assertEqual(out, text.replace("/plates/", "/plates2/"))
        self.assertEqual(nk.parse(out).node("R").get("file"), "[getenv SHOW]/plates2/a.exr")
        out, _ = retarget(text, set_file=[("R", "[getenv SHOW]/b.exr")])
        self.assertIn(' file "\\[getenv SHOW]/b.exr"\n', out)

    def test_encode_decode_round_trip(self):
        for value in ("[getenv SHOW]/a.exr", "$SHOW/a.exr", "a\\b", 'say "hi"\nline 2'):
            self.assertEqual(nk.decode(nk.encode(value)), value)
        self.assertEqual(nk.encode("[getenv SHOW]/a.exr"), '"\\[getenv SHOW]/a.exr"')

    def test_one_knob_two_changes(self):
        out, _ = retarget(self.text, replace=[("sh010", "sh011")], set_file=[("Read_BG", "/x.exr")])
        self.assertEqual(nk.parse(out).node("Read_BG").get("file"), "/x.exr")


class Cli(unittest.TestCase):
    def test_help(self):
        for name in ("nk_build.py", "nk_inspect.py", "nk_retarget.py", "nk_render.py"):
            r = run_cli(name, "--help")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("usage", r.stdout)

    def test_build_inspect_retarget(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = os.path.join(tmp, "a.nk"), os.path.join(tmp, "b.nk")
            self.assertEqual(run_cli("nk_build.py", GRAPH, "-o", a).returncode, 0)
            r = run_cli("nk_retarget.py", a, "-o", b, "--frames", "1001-1010", "--write-range")
            self.assertEqual(r.returncode, 0, r.stderr)
            r = run_cli("nk_inspect.py", b, "--io")
            data = json.loads(r.stdout)
            self.assertEqual((data["first"], data["last"]), ("1001", "1010"))
            self.assertEqual([w["last"] for w in data["writes"]], ["1010", "1010"])
            self.assertNotEqual(run_cli("nk_retarget.py", a, "-o", b, "--frames", "10-1").returncode, 0)

    def test_render_dry_run(self):
        r = run_cli("nk_render.py", COMP, "--dry-run", "--write", "Write_Comp", "--interactive")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)[1:], ["-x", "-i", "-X", "Write_Comp", "-F", "1001-1048", COMP])

    def test_python_arguments_after_dash_dash(self):
        r = run_cli("nk_render.py", "--python", "job.py", "--dry-run", "--", "foo", "bar", "--x")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)[1:], ["-t", "job.py", "foo", "bar", "--x"])
        r = run_cli("nk_render.py", "--python", "job.py", "foo", "bar", "--dry-run")
        self.assertEqual(r.returncode, 2)
        self.assertIn("after --: foo bar", r.stderr)
        self.assertEqual(run_cli("nk_render.py", COMP, "--dry-run", "--", "x").returncode, 2)

    def test_commands(self):
        cmd = nk_render.nuke_command("c.nk", ["1-5", "10", "30-50x2"], threads=8, cont=True)
        self.assertEqual(cmd, ["nuke", "-x", "-m", "8", "--cont", "-F", "1-5", "-F", "10", "-F", "30-50x2", "c.nk"])
        with self.assertRaises(nk.NkError):
            nk_render.nuke_command("c.nk", ["1 to 5"])
        self.assertEqual(nk_render.terminal_command("t.py", ["a"], interactive=True), ["nuke", "-ti", "t.py", "a"])


@unittest.skipUnless(shutil.which("nuke"), "Nuke is not on PATH; the render needs a worker with Nuke and a license")
class Render(unittest.TestCase):
    def test_render_constant(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "out", "card.####.png")
            g = {"root": {"first": 1, "last": 2, "format": {"width": 64, "height": 36, "name": "tiny"}},
                 "nodes": [
                     {"class": "Constant", "name": "C", "inputs": [],
                      "knobs": {"color": [1, 0, 0, 1], "format": {"width": 64, "height": 36, "name": "tiny"}}},
                     {"class": "Write", "name": "W", "inputs": ["C"],
                      "knobs": {"file": out, "file_type": "png", "channels": "rgba"}}]}
            script = os.path.join(tmp, "card.nk")
            with open(script, "w", encoding="utf-8") as f:
                f.write(nk.build(g))
            r = run_cli("nk_render.py", script, "--frames", "1-2")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(os.path.exists(os.path.join(tmp, "out", "card.0001.png")))
            self.assertTrue(os.path.exists(os.path.join(tmp, "out", "card.0002.png")))


if __name__ == "__main__":
    unittest.main()
