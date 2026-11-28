"""Start, check and stop the ComfyUI server of the project on Modal.

    python scripts/modalctl.py up     [--config workflows/comfy.json]   deploy, print the address, wait until ComfyUI answers
    python scripts/modalctl.py models [--config workflows/comfy.json]   download the models of the configuration into the volume
    python scripts/modalctl.py down   [--config workflows/comfy.json]   stop the app: no container runs, so it costs nothing
    python scripts/modalctl.py status [--config workflows/comfy.json]

The Modal client reads MODAL_TOKEN_ID and MODAL_TOKEN_SECRET (secrets of
cograph). The address needs MODAL_PROXY_KEY and MODAL_PROXY_SECRET, a proxy
auth token of the workspace: give them to comfy.py as the headers Modal-Key
and Modal-Secret. The last line of `up` is JSON: {"url": ..., "headers": ...}.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from comfy_config import endpoint_url, load_config  # noqa: E402


def modal(args, cfg_path):
    env = {**os.environ, "COMFY_CONFIG": str(Path(cfg_path).resolve())}
    r = subprocess.run([sys.executable, "-m", "modal", *args], cwd=HERE, env=env, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"modal {' '.join(args)} failed:\n{r.stderr[-3000:]}\n(install the client with `pip install modal`, and check the secrets MODAL_TOKEN_ID and MODAL_TOKEN_SECRET)")
    return r.stdout + r.stderr


def headers():
    k, s = os.environ.get("MODAL_PROXY_KEY"), os.environ.get("MODAL_PROXY_SECRET")
    return {"Modal-Key": k, "Modal-Secret": s} if k and s else {}


def wait_up(url, timeout=900):
    """Wait until ComfyUI answers. The first request starts a container; a cold start takes minutes."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            req = urllib.request.Request(url + "/system_stats", headers=headers())
            with urllib.request.urlopen(req, timeout=60) as r:
                if r.status == 200:
                    return True
        except Exception as e:  # noqa: BLE001 - a cold start answers with errors for a while
            print(f"waiting for ComfyUI: {e}", file=sys.stderr)
        time.sleep(10)
    return False


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("cmd", choices=["up", "models", "down", "status"])
    p.add_argument("--config", default=str(HERE / "comfy.example.json"))
    a = p.parse_args(argv)
    cfg = load_config(Path(a.config).read_text())
    if a.cmd == "up":
        url = endpoint_url(modal(["deploy", "comfy_modal.py"], a.config))
        if not url:
            sys.exit("modal deploy gave no address")
        ok = wait_up(url)
        print(json.dumps({"url": url, "up": ok, "headers": "Modal-Key: $MODAL_PROXY_KEY / Modal-Secret: $MODAL_PROXY_SECRET" if headers() else None}))
    elif a.cmd == "models":
        print(modal(["run", "comfy_modal.py::download_models"], a.config)[-2000:])
    elif a.cmd == "down":
        print(modal(["app", "stop", cfg["app"]], a.config)[-2000:])
    else:
        print(modal(["app", "list"], a.config)[-3000:])


if __name__ == "__main__":
    main()
