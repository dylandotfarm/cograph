"""Run ComfyUI workflows over the HTTP API of a ComfyUI server.

The server can be anywhere: on this machine, on Modal (the modal-comfyui
skill), on RunPod, or on any other host. Give its address with --server or
COMFY_URL, and its headers (a login) with --header or COMFY_HEADERS.

    python scripts/comfy.py inputs workflow_api.json
    python scripts/comfy.py run workflow_api.json --server URL \\
        --set 6.text="a red fox in snow" --set 3.seed=random --image 10=ref.png \\
        --batch 4 --out outputs/fox
    python scripts/comfy.py health --server URL

A workflow is in the API format: ComfyUI writes it with "Export (API)". It
is a JSON object with one entry for each node, by id:
{"3": {"class_type": "KSampler", "inputs": {"seed": 1, ...}}, ...}.
"""
import argparse
import json
import mimetypes
import os
import random
import sys
import time
import urllib.parse
import urllib.request
import uuid

# The inputs that a person usually changes, by node class.
EDITABLE = {
    "CLIPTextEncode": ["text"],
    "KSampler": ["seed", "steps", "cfg", "denoise"],
    "KSamplerAdvanced": ["noise_seed", "steps", "cfg"],
    "RandomNoise": ["noise_seed"],
    "EmptyLatentImage": ["width", "height", "batch_size"],
    "EmptySD3LatentImage": ["width", "height", "batch_size"],
    "LoadImage": ["image"],
    "SaveImage": ["filename_prefix"],
    "SaveVideo": ["filename_prefix"],
    "FluxGuidance": ["guidance"],
    "Wan22ImageToVideoLatent": ["width", "height", "length"],
    "WanImageToVideo": ["width", "height", "length"],
    "CreateVideo": ["fps"],
}


def load_workflow(path):
    with open(path) as f:
        wf = json.load(f)
    if "nodes" in wf and "links" in wf:
        sys.exit("this is a workflow of the editor, not the API format: in ComfyUI use Workflow > Export (API)")
    return wf


def editable_inputs(wf):
    """Each input that a person usually changes: node id, class, title, input name, value."""
    out = []
    for nid, node in sorted(wf.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else kv[0]):
        cls = node.get("class_type", "")
        title = node.get("_meta", {}).get("title", cls)
        for name in EDITABLE.get(cls, []):
            if name in node.get("inputs", {}) and not isinstance(node["inputs"][name], list):
                out.append({"node": nid, "class": cls, "title": title, "input": name, "value": node["inputs"][name]})
    return out


def parse_value(text):
    """A value of --set: JSON when it parses (numbers, true, lists), else the text."""
    if text == "random":
        return random.randint(0, 2**48)
    try:
        return json.loads(text)
    except ValueError:
        return text


def apply_sets(wf, sets):
    """Change inputs: each set is NODE.INPUT=VALUE. A node can be its id or its title."""
    for s in sets:
        key, _, value = s.partition("=")
        node, _, name = key.rpartition(".")
        if not node or not name:
            sys.exit(f"--set {s}: write NODE.INPUT=VALUE")
        ids = [nid for nid, n in wf.items() if nid == node or n.get("_meta", {}).get("title") == node]
        if not ids:
            sys.exit(f"--set {s}: the workflow has no node {node}")
        for nid in ids:
            wf[nid].setdefault("inputs", {})[name] = parse_value(value)
    return wf


def headers_of(args):
    h = {}
    for raw in ([os.environ["COMFY_HEADERS"]] if os.environ.get("COMFY_HEADERS") else []) + (args.header or []):
        for part in raw.split("\n"):
            if ":" in part:
                k, v = part.split(":", 1)
                h[k.strip()] = v.strip()
    return h


def request(server, path, headers, data=None, content_type=None, timeout=60):
    req = urllib.request.Request(server.rstrip("/") + path, data=data, headers=dict(headers))
    if content_type:
        req.add_header("Content-Type", content_type)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def upload_image(server, headers, path):
    """Upload an image for a LoadImage node. The answer is the name that the node reads."""
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    with open(path, "rb") as f:
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n").encode() + f.read() + \
            f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode()
    out = json.loads(request(server, "/upload/image", headers, body, f"multipart/form-data; boundary={boundary}"))
    return f"{out['subfolder']}/{out['name']}" if out.get("subfolder") else out["name"]


def queue(server, headers, wf):
    body = json.dumps({"prompt": wf, "client_id": uuid.uuid4().hex}).encode()
    out = json.loads(request(server, "/prompt", headers, body, "application/json"))
    if out.get("node_errors"):
        sys.exit(f"ComfyUI refused the workflow: {json.dumps(out['node_errors'])[:2000]}")
    return out["prompt_id"]


def wait(server, headers, prompt_id, timeout, poll=2.0, progress=None):
    """Wait for the outputs of a prompt. A message on stderr each poll, for a person who watches the log."""
    end = time.time() + timeout
    while time.time() < end:
        hist = json.loads(request(server, f"/history/{prompt_id}", headers))
        if prompt_id in hist:
            h = hist[prompt_id]
            status = h.get("status", {})
            if status.get("status_str") == "error":
                sys.exit(f"the workflow failed: {json.dumps(status.get('messages', []))[:2000]}")
            if status.get("completed", True) and h.get("outputs") is not None:
                return h["outputs"]
        if progress:
            progress(f"waiting for {prompt_id}")
        time.sleep(poll)
    sys.exit(f"the workflow took more than {timeout} s")


def download(server, headers, outputs, out_dir):
    """Download each image, gif and video of the outputs. Returns the local paths."""
    os.makedirs(out_dir, exist_ok=True)
    files = []
    for node_out in outputs.values():
        for kind in ("images", "gifs", "videos"):
            for f in node_out.get(kind, []):
                q = urllib.parse.urlencode({"filename": f["filename"], "subfolder": f.get("subfolder", ""), "type": f.get("type", "output")})
                dest = os.path.join(out_dir, f["filename"])
                with open(dest, "wb") as w:
                    w.write(request(server, f"/view?{q}", headers, timeout=300))
                files.append(dest)
    return files


def cmd_run(args):
    server = args.server or os.environ.get("COMFY_URL") or sys.exit("give --server or set COMFY_URL")
    headers = headers_of(args)
    base = load_workflow(args.workflow)
    for spec in args.image or []:
        node, _, path = spec.partition("=")
        base[node]["inputs"]["image"] = upload_image(server, headers, path)
    results = []
    for i in range(args.batch):
        wf = apply_sets(json.loads(json.dumps(base)), args.set or [])
        pid = queue(server, headers, wf)
        print(f"queued {pid} ({i + 1} of {args.batch})", file=sys.stderr)
        outputs = wait(server, headers, pid, args.timeout, progress=lambda m: print(m, file=sys.stderr))
        files = download(server, headers, outputs, args.out)
        results.append({"prompt_id": pid, "files": files})
    print(json.dumps({"runs": results, "files": [f for r in results for f in r["files"]]}))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("inputs", help="the inputs that a person usually changes")
    i.add_argument("workflow")
    h = sub.add_parser("health", help="check that the server answers")
    r = sub.add_parser("run", help="run a workflow, and download its outputs")
    r.add_argument("workflow")
    r.add_argument("--set", action="append", help="NODE.INPUT=VALUE; NODE is the id or the title; VALUE random gives a random seed")
    r.add_argument("--image", action="append", help="NODE=path: upload an image for a LoadImage node")
    r.add_argument("--batch", type=int, default=1, help="run the workflow this many times (with --set N.seed=random, each is different)")
    r.add_argument("--out", default="outputs")
    r.add_argument("--timeout", type=float, default=900)
    for q in (h, r):
        q.add_argument("--server")
        q.add_argument("--header", action="append", help="'Name: value', for example a login of the host")
    args = p.parse_args(argv)
    if args.cmd == "inputs":
        print(json.dumps(editable_inputs(load_workflow(args.workflow)), indent=2))
    elif args.cmd == "health":
        server = args.server or os.environ.get("COMFY_URL") or sys.exit("give --server or set COMFY_URL")
        print(request(server, "/system_stats", headers_of(args), timeout=30).decode()[:2000])
    else:
        cmd_run(args)


if __name__ == "__main__":
    main()
