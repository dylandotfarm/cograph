---
name: comfyui-api
description: Run ComfyUI workflows (text to image, image to video, any API-format workflow) on a ComfyUI server anywhere — local, Modal, RunPod — with changed prompts, seeds and reference images, a batch, and the outputs downloaded; then show them in the space, save a pick as a named asset for @ references, and feed picks into the next generation. Use for each gen AI request ("generate 4 pictures of…", "make a 3 second clip of…").
---

# ComfyUI over its HTTP API

`scripts/comfy.py` needs only the Python standard library. It talks to any ComfyUI server. The server comes from another skill or from the person: `modal-comfyui` starts one on Modal; a person can also give a URL.

```
python scripts/comfy.py health  --server "$COMFY_URL"                 does the server answer
python scripts/comfy.py inputs  workflows/txt2img_api.json            the inputs a person usually changes: prompts, seeds, sizes, LoadImage nodes
python scripts/comfy.py run     workflows/txt2img_api.json --server "$COMFY_URL" \
    --set Positive.text="a red fox in snow, 35mm" --set 3.seed=random --batch 4 --out .cograph/gen/fox
python scripts/comfy.py run     workflows/img2vid_api.json --server "$COMFY_URL" \
    --image 12=assets/images/mainCharacter.png --set Positive.text="she turns and walks away" --out .cograph/gen/clip1
```

- `--set NODE.INPUT=VALUE`: NODE is the id of the node or its title. VALUE is JSON when it parses (numbers, `true`), else text. `random` makes a random seed.
- `--image NODE=path` uploads a file for a `LoadImage` node, and sets the node to read it.
- `--batch N` runs the workflow N times. With a random seed, each run is different.
- The last line of the output is JSON: `{"runs": [...], "files": [the local paths]}`. Progress goes to stderr.
- A login of the host goes in headers: `--header "Authorization: Bearer $COMFY_KEY"` for the server of `modal-comfyui`, or `COMFY_HEADERS` with one `Name: value` on each line.

## The standard workflows

`workflows/` of this skill holds three workflows in the API format. Each one was checked against a live ComfyUI with its models. Copy them into `workflows/` of the project:

| File | What it makes | Inputs to change |
| --- | --- | --- |
| `flux_schnell_t2i_api.json` | an image from words (Flux schnell, 4 steps, about 20 s on an L40S) | `Positive.text`, `Sampler.seed`, `Size.width`/`height` |
| `flux_kontext_refs_api.json` | an image from three reference images and words (Flux Kontext): a character, an outfit, a place | `--image 10=` / `11=` / `12=`, `Positive.text`, `Sampler.seed` |
| `wan22_i2v_api.json` | a clip from a start image (Wan 2.2 5B, 1280×704 at 24 fps) | `--image 10=`, `Positive.text`, `Video.length` (4n+1 frames: 73 is 3 s), `Sampler.seed` |

The models of these workflows are in `scripts/comfy.example.json` of the `modal-comfyui` skill.

What works well:
- **Three references at once:** the identity of a person can slip, and words about the size of the shot ("medium shot") are often ignored. Make two or more per request and pick. To change only the framing, do a second pass from the picture that worked, with only that picture as the reference.
- **With fewer than three references:** give the same image more than once.
- **Two clips that start from the same image:** they jump at the cut. To continue a motion, start the next clip from the last frame of the one before it.
- **A clip in a sequence:** import the clip as an asset, and put it in a shot with a video layer (`"type": "video"`, `"props": { "asset": "assets/video/fox.mp4", "size": [1920, 1080], "fit": "cover" }`, the `cograph-format` skill). Make the duration of the shot the length of the clip at the rate of the project. Do not split a clip into frame images.

## Workflows

A workflow must be in the **API format**: in ComfyUI, Workflow > Export (API). The format of the editor (`nodes` and `links`) is refused. Keep the workflows of the project in `workflows/` of the project, and commit them with `cograph change`. Run `inputs` on a new workflow first, and write in `docs/` which node is the prompt, the seed and the reference image of each workflow, so the next agent does not look again.

The models that a workflow loads must be on the server: the host skill says how to add them.

## The loop in cograph

A person manages the generations in the chat of a thread. For each request:

1. **Generate.** Check that the server is up (`health`). Start it with the host skill when it is not. Run the workflow. Tell the person when a server must start: a cold start takes minutes.
2. **Show.** Put each output in the space: `cograph show .cograph/gen/fox/img_1.png --title "fox 1"`. A video plays frame by frame there, and a person draws notes on it. When the project has a panel for generations, also add each run to its room (`cograph ext room <name> <room> --append '{...}'`), so the person sees the progress and the results in one place.
3. **Save a pick by a name.** "Save this one as @mainCharacter" means: import the file as an asset with that name, `cograph import .cograph/gen/fox/img_3.png --as assets/images/mainCharacter.png -m "the main character, from fox run 3"`. The person then writes `@mainCharacter` in the chat, and you get the path of the file. Write in `docs/characters.md` (or a file of that kind) what each name is and which prompt and seed made it.
4. **Use the names.** "A picture of @mainCharacter in @someOutfit at @thisLocation" gives you the paths of three assets. Use a workflow that takes reference images (IP-Adapter, an edit model, or a multi-reference model), and give each one with `--image`. Say which workflow you used.
5. **Make clips.** Image to video: give the start frame with `--image`, and the action in the prompt. Set the length in frames from the frame rate of the workflow. Wan takes 4n+1 frames: 3 s at 24 fps is 73, and 3 s at 16 fps is 49. Show the clip in the space.
6. **Notes.** A person draws on an output in the space, and sends the notes. Read each note, and make the next run from it: the same seed with a changed prompt for a small change, or a new seed for a new try.
7. **A sequence.** Import the clips that a person picks as assets. Put each clip in a shot with a video layer, and put the shots in a sequence of the project (the `cograph-format` skill), or in the timeline extension of the project when it has one. The sound of a clip plays in the render.

Keep the cost low:
- Stop a server that you started when the work of the turn is done, unless the person says that more work comes now.
- Never run a batch of more than 8 without asking.

## Keys

A key of a host or a service is a secret: `cograph env` lists the names. Read `$NAME` in a command, and never print a value. When a key is missing, tell the person which name to set in the secrets box of the fleet tab.
