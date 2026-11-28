---
name: modal-comfyui
description: Start, check and stop a ComfyUI server on Modal (GPU, scales to zero), with the custom nodes and the models of the project in a Modal volume; then run workflows on it with the comfyui-api skill. Use when a person wants gen AI images or video and the project uses Modal.
---

# ComfyUI on Modal

This skill starts the server. The `comfyui-api` skill runs the workflows on it. When the team moves to another host, only this skill changes: write a skill of the same form for the new host (start, address, login, stop), and keep `comfyui-api`.

## Before the first run

1. **The keys are secrets of cograph.** `cograph env` must list these names:
   - `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`: the token of the Modal workspace.
   - `MODAL_PROXY_KEY` and `MODAL_PROXY_SECRET`: a proxy auth token, made in the settings of the workspace. The server is private: each request needs these.
   - `HF_TOKEN`: only for a model that needs a Hugging Face login.

   When a name is missing, tell the person to set it in the secrets box of the fleet tab (or for the project only). Never ask for a key in the chat.
2. **The Modal client:** `python -m modal --version`. When it is not installed, run `pip install modal` (in a venv of the skill folder).
3. **The configuration of the project:** `workflows/comfy.json`. Copy `scripts/comfy.example.json`, and set:
   - the GPU
   - the idle time
   - the custom nodes of the workflows
   - the models: a Hugging Face repo, a file and a model folder for each

   `scripts/comfy_config.py` says what each field is. Commit it with `cograph change`.

## Commands

Run these from the folder of the skill:

```
python scripts/modalctl.py models --config <worktree>/workflows/comfy.json   download the models into the volume (once; again after a change of models)
python scripts/modalctl.py up     --config <worktree>/workflows/comfy.json   deploy, and wait until ComfyUI answers
python scripts/modalctl.py down   --config <worktree>/workflows/comfy.json   stop the app
```

The last line of `up` is JSON with the address. Then:

```
export COMFY_URL=<the address>
export COMFY_HEADERS="Modal-Key: $MODAL_PROXY_KEY
Modal-Secret: $MODAL_PROXY_SECRET"
python <the comfyui-api skill>/scripts/comfy.py run workflows/txt2img_api.json --set Positive.text="…" --batch 4 --out .cograph/gen/run1
```

## The cost

- A GPU costs money while a container runs. The container starts on the first request, and stops after `idle` seconds with no request.
- A cold start takes minutes: the first request waits.
- Tell the person when a server starts.
- Run `down` when the person is done for now, or when the turn ends and no more work comes.
- Never start a second app for a request that the first can do.

## When it fails

- A deploy that fails: read the error. A custom node that fails to install, a model that the volume does not have, or a GPU that the workspace may not use are common causes.
- A workflow that ComfyUI refuses (`node_errors`): a node or a model is missing on the server. Add it to `comfy.json`, run `models` or `up` again.
- Write what you found in `docs/genai.md` of the project, so the next agent does not find it again.
