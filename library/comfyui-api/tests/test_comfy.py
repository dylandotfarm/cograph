"""The ComfyUI client against a small stand-in for the HTTP API of ComfyUI."""
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "scripts"))
import comfy  # noqa: E402

FIXTURE = os.path.join(HERE, "fixtures", "txt2img_api.json")


class FakeComfy(BaseHTTPRequestHandler):
    """/prompt keeps the workflow; /history answers on the second poll; /view gives bytes; /upload/image keeps a file."""
    prompts = {}
    polls = {}
    uploads = []
    seen_headers = []

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        FakeComfy.seen_headers.append(self.headers.get("Modal-Key"))
        u = urlparse(self.path)
        if u.path == "/system_stats":
            return self._json({"system": {"os": "fake"}})
        if u.path.startswith("/history/"):
            pid = u.path.rsplit("/", 1)[1]
            FakeComfy.polls[pid] = FakeComfy.polls.get(pid, 0) + 1
            if FakeComfy.polls[pid] < 2:
                return self._json({})
            seed = FakeComfy.prompts[pid]["3"]["inputs"]["seed"]
            return self._json({pid: {"status": {"status_str": "success", "completed": True}, "outputs": {"9": {"images": [{"filename": f"img_{seed}.png", "subfolder": "", "type": "output"}]}}}})
        if u.path == "/view":
            name = parse_qs(u.query)["filename"][0]
            self.send_response(200)
            self.end_headers()
            self.wfile.write(f"PNG of {name}".encode())
            return None
        return self._json({"error": "no"}, 404)

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        data = self.rfile.read(n)
        if self.path == "/prompt":
            wf = json.loads(data)["prompt"]
            pid = f"p{len(FakeComfy.prompts) + 1}"
            FakeComfy.prompts[pid] = wf
            return self._json({"prompt_id": pid, "number": 1, "node_errors": {}})
        if self.path == "/upload/image":
            FakeComfy.uploads.append(data)
            return self._json({"name": "uploaded_ref.png", "subfolder": "", "type": "input"})
        return self._json({"error": "no"}, 404)


class ComfyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeComfy)
        cls.url = f"http://127.0.0.1:{cls.server.server_address[1]}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def test_inputs_lists_what_a_person_changes(self):
        names = [(i["node"], i["input"]) for i in comfy.editable_inputs(comfy.load_workflow(FIXTURE))]
        self.assertIn(("6", "text"), names)
        self.assertIn(("3", "seed"), names)
        self.assertIn(("10", "image"), names)
        self.assertNotIn(("3", "model"), names)

    def test_set_by_id_or_title_and_random_seed(self):
        wf = comfy.apply_sets(comfy.load_workflow(FIXTURE), ["Positive.text=a red fox", "3.steps=30", "3.seed=random"])
        self.assertEqual(wf["6"]["inputs"]["text"], "a red fox")
        self.assertEqual(wf["3"]["inputs"]["steps"], 30)
        self.assertNotEqual(wf["3"]["inputs"]["seed"], 1)

    def test_editor_workflow_is_refused(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump({"nodes": [], "links": []}, f)
        with self.assertRaises(SystemExit):
            comfy.load_workflow(f.name)

    def test_run_uploads_queues_waits_and_downloads_a_batch(self):
        out = tempfile.mkdtemp()
        ref = os.path.join(out, "ref.png")
        with open(ref, "wb") as f:
            f.write(b"reference")
        os.environ["COMFY_HEADERS"] = "Modal-Key: k1\nModal-Secret: s1"
        try:
            from io import StringIO
            buf, old = StringIO(), sys.stdout
            sys.stdout = buf
            try:
                comfy.main(["run", FIXTURE, "--server", self.url, "--set", "6.text=fox", "--set", "3.seed=random", "--image", "10=" + ref, "--batch", "2", "--out", out])
            finally:
                sys.stdout = old
            result = json.loads(buf.getvalue().strip().splitlines()[-1])
        finally:
            del os.environ["COMFY_HEADERS"]
        self.assertEqual(len(result["runs"]), 2)
        self.assertEqual(len(result["files"]), 2)
        self.assertNotEqual(result["files"][0], result["files"][1])
        with open(result["files"][0]) as f:
            self.assertTrue(f.read().startswith("PNG of img_"))
        self.assertEqual(FakeComfy.prompts["p1"]["10"]["inputs"]["image"], "uploaded_ref.png")
        self.assertIn(b"reference", FakeComfy.uploads[0])
        self.assertIn("k1", FakeComfy.seen_headers)


if __name__ == "__main__":
    unittest.main()
