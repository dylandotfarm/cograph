"""The configuration of a ComfyUI server on Modal, as pure functions, so the tests run with no Modal.

comfy.json, in the project (workflows/comfy.json):
{
  "app": "cograph-comfyui",          the name of the Modal app
  "gpu": "L40S",                     a Modal GPU: T4, L4, A10G, L40S, A100, H100
  "idle": 300,                       seconds with no request before the container stops (you pay while it runs)
  "nodes": ["comfyui-videohelpersuite"],   custom nodes, by their name in the ComfyUI registry
  "models": [
    {"repo": "Comfy-Org/flux1-schnell", "file": "flux1-schnell-fp8.safetensors", "dir": "checkpoints"}
  ]
}
"""
import json
import re

GPUS = {"T4", "L4", "A10G", "L40S", "A100", "A100-80GB", "H100", "H200", "B200"}
MODEL_DIRS = {"checkpoints", "loras", "vae", "clip", "clip_vision", "text_encoders", "unet", "diffusion_models", "controlnet", "upscale_models", "ipadapter", "embeddings"}
DEFAULTS = {"app": "cograph-comfyui", "gpu": "L40S", "idle": 300, "nodes": [], "models": []}


def load_config(text):
    """The configuration with its defaults, or a ValueError that says what is wrong."""
    cfg = {**DEFAULTS, **json.loads(text)}
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", cfg["app"]):
        raise ValueError("app: lower-case letters, digits and -")
    if cfg["gpu"] not in GPUS:
        raise ValueError(f"gpu: one of {', '.join(sorted(GPUS))}")
    if not isinstance(cfg["idle"], int) or not 60 <= cfg["idle"] <= 3600:
        raise ValueError("idle: seconds from 60 to 3600")
    for m in cfg["models"]:
        if not {"repo", "file", "dir"} <= set(m):
            raise ValueError("each model needs repo, file and dir")
        if m["dir"] not in MODEL_DIRS:
            raise ValueError(f"model dir {m['dir']}: one of {', '.join(sorted(MODEL_DIRS))}")
    return cfg


def extra_model_paths(base="/models"):
    """extra_model_paths.yaml for ComfyUI: each model folder in the Modal volume."""
    lines = ["cograph:", f"  base_path: {base}"] + [f"  {d}: {d}/" for d in sorted(MODEL_DIRS)]
    return "\n".join(lines) + "\n"


def endpoint_url(deploy_output):
    """The address of the web server from the output of `modal deploy`."""
    m = re.findall(r"https://[\w.-]+\.modal\.run", deploy_output)
    return m[-1] if m else None
