"""A ComfyUI server on Modal: `modal deploy scripts/comfy_modal.py`.

It reads the configuration from COMFY_CONFIG (the path of comfy.json; see
comfy_config.py). The models are in the Modal volume cograph-comfyui-models,
so they download once. A container starts on the first request and stops
after `idle` seconds with no request. Each request needs the header
`Authorization: Bearer <COMFY_KEY>`: COMFY_KEY is a secret of cograph, which
goes to Modal at the deploy.
"""
import os
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

import modal

from comfy_config import extra_model_paths, load_config

HERE = Path(__file__).parent
# The file of the configuration is on this machine; the container gets its text in the environment of the image.
CFG_TEXT = Path(os.environ.get("COMFY_CONFIG", HERE / "comfy.example.json")).read_text() if modal.is_local() else os.environ["COMFY_CONFIG_JSON"]
CFG = load_config(CFG_TEXT)
KEY = os.environ.get("COMFY_KEY", "")
if modal.is_local() and len(KEY) < 16:
    raise SystemExit("set the secret COMFY_KEY (16 characters or more) before the deploy: the server needs it for each request")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg")
    .pip_install("comfy-cli", "huggingface_hub", "fastapi[standard]", "httpx")
    .env({"HF_XET_HIGH_PERFORMANCE": "1", "COMFY_CONFIG_JSON": CFG_TEXT})
    .run_commands("comfy --skip-prompt install --fast-deps --nvidia")
    .run_commands(*([f"comfy node install --fast-deps {n}" for n in CFG["nodes"]] or ["true"]))
    .add_local_python_source("comfy_config")
)
volume = modal.Volume.from_name("cograph-comfyui-models", create_if_missing=True)
app = modal.App(CFG["app"], image=image)
secret = modal.Secret.from_dict({"COMFY_KEY": KEY, "HF_TOKEN": os.environ.get("HF_TOKEN", "")})


@app.function(volumes={"/models": volume}, timeout=3600, secrets=[secret])
def download_models():
    """Download each model of the configuration into the volume. A model that is there stays."""
    from huggingface_hub import hf_hub_download
    for m in CFG["models"]:
        dest = Path("/models") / m["dir"] / Path(m["file"]).name
        if dest.exists():
            print(f"have {dest}")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        got = hf_hub_download(repo_id=m["repo"], filename=m["file"], local_dir="/tmp/hf", token=os.environ.get("HF_TOKEN") or None)
        shutil.move(got, dest)
        volume.commit()
        print(f"got {dest}")


@app.cls(gpu=CFG["gpu"], volumes={"/models": volume}, max_containers=1, scaledown_window=CFG["idle"], timeout=3600, secrets=[secret])
@modal.concurrent(max_inputs=20)
class Comfy:
    @modal.enter()
    def start(self):
        Path("/root/comfy/ComfyUI/extra_model_paths.yaml").write_text(extra_model_paths("/models"))
        self.proc = subprocess.Popen(["comfy", "launch", "--", "--listen", "127.0.0.1", "--port", "8188"])
        for _ in range(300):
            try:
                urllib.request.urlopen("http://127.0.0.1:8188/system_stats", timeout=2)
                return
            except Exception:  # noqa: BLE001 - ComfyUI is still starting
                time.sleep(1)
        raise RuntimeError("ComfyUI did not start in 300 s")

    @modal.asgi_app()
    def web(self):
        import httpx
        from fastapi import FastAPI, Request, Response

        api = FastAPI()
        client = httpx.AsyncClient(base_url="http://127.0.0.1:8188", timeout=900)

        @api.api_route("/{path:path}", methods=["GET", "POST"])
        async def proxy(path: str, request: Request):
            if request.headers.get("authorization") != f"Bearer {os.environ['COMFY_KEY']}":
                return Response("give the header Authorization: Bearer <COMFY_KEY>", status_code=401)
            r = await client.request(request.method, "/" + path, params=request.query_params, content=await request.body(),
                                     headers={k: v for k, v in request.headers.items() if k.lower() == "content-type"})
            return Response(r.content, status_code=r.status_code, media_type=r.headers.get("content-type"))

        return api
