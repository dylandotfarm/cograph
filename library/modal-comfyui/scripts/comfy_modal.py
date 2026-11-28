"""A ComfyUI server on Modal: `modal deploy scripts/comfy_modal.py`.

It reads the configuration from COMFY_CONFIG (the path of comfy.json; see
comfy_config.py). The models are in the Modal volume cograph-comfyui-models,
so they download once. The web server starts on the first request, and stops
after `idle` seconds with no request. The address needs the proxy login of
Modal: the headers Modal-Key and Modal-Secret (a proxy auth token of the
workspace).
"""
import os
import subprocess
from pathlib import Path

import modal

from comfy_config import extra_model_paths, load_config

HERE = Path(__file__).parent
CFG = load_config(Path(os.environ.get("COMFY_CONFIG", HERE / "comfy.example.json")).read_text())

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg")
    .pip_install("comfy-cli==1.4.1", "huggingface_hub[hf_transfer]")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
    .run_commands("comfy --skip-prompt install --fast-deps --nvidia")
    .run_commands(*[f"comfy node install --fast-deps {n}" for n in CFG["nodes"]] or ["true"])
    .add_local_python_source("comfy_config")
)
volume = modal.Volume.from_name("cograph-comfyui-models", create_if_missing=True)
app = modal.App(CFG["app"], image=image)


@app.function(volumes={"/models": volume}, timeout=3600, secrets=[modal.Secret.from_dict({"HF_TOKEN": os.environ.get("HF_TOKEN", "")})])
def download_models():
    """Download each model of the configuration into the volume. A model that is there stays."""
    from huggingface_hub import hf_hub_download
    for m in CFG["models"]:
        dest = Path("/models") / m["dir"] / Path(m["file"]).name
        if dest.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        got = hf_hub_download(repo_id=m["repo"], filename=m["file"], local_dir="/tmp/hf", token=os.environ.get("HF_TOKEN") or None)
        Path(got).rename(dest)
    volume.commit()


@app.function(gpu=CFG["gpu"], volumes={"/models": volume}, max_containers=1, scaledown_window=CFG["idle"], timeout=3600)
@modal.concurrent(max_inputs=10)
@modal.web_server(8000, startup_timeout=600, requires_proxy_auth=True)
def ui():
    Path("/root/comfy/ComfyUI/extra_model_paths.yaml").write_text(extra_model_paths("/models"))
    subprocess.Popen("comfy launch -- --listen 0.0.0.0 --port 8000", shell=True)
