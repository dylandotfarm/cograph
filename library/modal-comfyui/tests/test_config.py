"""The configuration of the Modal server, with no Modal."""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "scripts"))
from comfy_config import endpoint_url, extra_model_paths, load_config  # noqa: E402


class ConfigTest(unittest.TestCase):
    def test_defaults_and_the_example(self):
        with open(os.path.join(os.path.dirname(HERE), "scripts", "comfy.example.json")) as f:
            cfg = load_config(f.read())
        self.assertEqual(cfg["gpu"], "L40S")
        self.assertEqual(load_config("{}")["idle"], 300)

    def test_bad_values_say_what_is_wrong(self):
        for bad, word in [({"gpu": "RTX9090"}, "gpu"), ({"idle": 5}, "idle"), ({"app": "Bad App"}, "app"),
                          ({"models": [{"repo": "a", "file": "b", "dir": "nowhere"}]}, "dir"), ({"models": [{"repo": "a"}]}, "repo")]:
            with self.assertRaises(ValueError) as e:
                load_config(json.dumps(bad))
            self.assertIn(word, str(e.exception))

    def test_model_paths_name_each_folder(self):
        y = extra_model_paths("/models")
        self.assertIn("base_path: /models", y)
        self.assertIn("checkpoints: checkpoints/", y)
        self.assertIn("diffusion_models: diffusion_models/", y)

    def test_the_address_comes_from_the_deploy_output(self):
        out = "✓ Created web function ui => https://acme--cograph-comfyui-ui.modal.run\nApp deployed!"
        self.assertEqual(endpoint_url(out), "https://acme--cograph-comfyui-ui.modal.run")
        self.assertIsNone(endpoint_url("no address"))


if __name__ == "__main__":
    unittest.main()
