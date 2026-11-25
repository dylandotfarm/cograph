"""Read, write and change Nuke .nk scripts as text, with no Nuke API.

A .nk file is a list of Tcl-like commands. A node is `Class { knobs }`.
Nuke keeps a stack of nodes. A node takes `inputs N` nodes from the top of
the stack, and then the parser puts the node on the stack. The top of the
stack is input 0 (B of a Merge2), the next item is input 1 (A of a Merge2).
`push 0` puts an empty input on the stack. `set N1 [stack 0]` gives the top
of the stack a name, and `push $N1` puts it on the stack again.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

DEFAULT_VERSION = "15.1 v1"


class NkError(ValueError):
    """The .nk text or the JSON graph is not correct."""


# ---------------------------------------------------------------- tokens


@dataclass
class Word:
    text: str
    start: int
    end: int


def _match_close(text: str, i: int, open_ch: str, close_ch: str) -> int:
    """Return the index after the bracket that closes the bracket at i."""
    depth = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if c == '"' and open_ch == "{" and i > 0 and text[i - 1] in " \t\n{":
            # A quoted knob value in a node body can hold a brace.
            i = _quoted_end(text, i)
            continue
        if c == open_ch:
            depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise NkError(f"no closing {close_ch!r} for the {open_ch!r} at offset {i}")


def _quoted_end(text: str, i: int) -> int:
    j = i + 1
    while j < len(text):
        if text[j] == "\\":
            j += 2
            continue
        if text[j] == '"':
            return j + 1
        j += 1
    raise NkError(f"no closing quote for the quote at offset {i}")


def _bare_end(text: str, i: int) -> int:
    j = i
    while j < len(text) and text[j] not in " \t\r\n":
        if text[j] == "\\":
            j += 2
            continue
        if text[j] == "[":
            j = _match_close(text, j, "[", "]")
            continue
        j += 1
    return min(j, len(text))


def statements(text: str, start: int = 0, end: int | None = None) -> list[list[Word]]:
    """Split text into commands. Each command is a list of words with offsets."""
    end = len(text) if end is None else end
    out: list[list[Word]] = []
    cur: list[Word] = []
    i = start
    while i < end:
        c = text[i]
        if c == "\n" or c == ";":
            if cur:
                out.append(cur)
                cur = []
            i += 1
        elif c in " \t\r":
            i += 1
        elif c == "\\" and i + 1 < end and text[i + 1] == "\n":
            i += 2
        elif c == "#" and not cur:
            while i < end and text[i] != "\n":
                i += 1
        else:
            if c == "{":
                j = _match_close(text, i, "{", "}")
            elif c == '"':
                j = _quoted_end(text, i)
            elif c == "[":
                j = _match_close(text, i, "[", "]")
            else:
                j = _bare_end(text, i)
            cur.append(Word(text[i:j], i, j))
            i = j
    if cur:
        out.append(cur)
    return out


_ESCAPES = {"n": "\n", "t": "\t", "r": "\r"}


def decode(raw: str) -> str:
    """Return the string value of one knob word: remove quotes or braces."""
    raw = raw.strip()
    if len(raw) >= 2 and raw[0] == '"' and raw[-1] == '"':
        return re.sub(r"\\(.)", lambda m: _ESCAPES.get(m.group(1), m.group(1)), raw[1:-1])
    if len(raw) >= 2 and raw[0] == "{" and raw[-1] == "}":
        return raw[1:-1].strip()
    return raw


def encode(value: Any) -> str:
    """Return the .nk text for a JSON value.

    A dict {"raw": "..."} gives the text with no change, for an expression
    or an animation curve. A list gives a {a b c} group.
    """
    if isinstance(value, dict):
        if "raw" in value:
            return str(value["raw"])
        if "width" in value:
            return encode_format(value)
        raise NkError(f"a knob value object needs 'raw' or 'width': {value!r}")
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value) if isinstance(value, float) else str(value)
    if isinstance(value, (list, tuple)):
        return "{" + " ".join(encode(v) for v in value) + "}"
    s = str(value)
    if s and re.fullmatch(r"[A-Za-z0-9_./:#%@+\-=,]+", s):
        return s
    return f'"{escape(s)}"'


def escape(s: str) -> str:
    """Return s with the escapes of a quoted .nk word.

    Nuke evaluates `[...]` and `$name` in a quoted word when it loads the
    script. The escape keeps them as text in the knob, as Nuke writes them.
    """
    s = s.replace("\\", "\\\\").replace('"', '\\"').replace("[", "\\[").replace("$", "\\$")
    return s.replace("\n", "\\n").replace("\t", "\\t").replace("\r", "\\r")


def replace_in_raw(raw: str, pairs: list[tuple[str, str]]) -> str:
    """Replace text in the .nk text of one knob value, and keep all escapes.

    For a quoted word, the function replaces the escaped text, so all other
    characters stay the same. For another word, it returns the encoded value.
    """
    if len(raw) >= 2 and raw[0] == '"' and raw[-1] == '"':
        inner = raw[1:-1]
        for old, new in pairs:
            inner = inner.replace(escape(old), escape(new))
        return f'"{inner}"'
    cur = decode(raw)
    new_value = cur
    for old, new in pairs:
        new_value = new_value.replace(old, new)
    return raw if new_value == cur else encode(new_value)


def encode_format(fmt: dict[str, Any]) -> str:
    """Return a Nuke format string: "W H X Y R T aspect name"."""
    w, h = int(fmt["width"]), int(fmt["height"])
    aspect = fmt.get("pixelAspect", 1)
    name = fmt.get("name", f"{w}x{h}")
    return f'"{w} {h} 0 0 {w} {h} {aspect} {name}"'


def parse_format(raw: str) -> dict[str, Any]:
    parts = decode(raw).split()
    if len(parts) < 2:
        return {"name": decode(raw)}
    out: dict[str, Any] = {"width": int(float(parts[0])), "height": int(float(parts[1]))}
    if len(parts) >= 7:
        out["pixelAspect"] = float(parts[6])
    if len(parts) >= 8:
        out["name"] = " ".join(parts[7:])
    return out


# ---------------------------------------------------------------- parse


@dataclass
class Knob:
    name: str
    raw: str
    start: int
    end: int

    @property
    def value(self) -> str:
        return decode(self.raw)


@dataclass
class Node:
    cls: str
    name: str
    knobs: list[Knob]
    body_start: int
    body_end: int
    inputs: list[str | None] = field(default_factory=list)
    group: str = ""

    def knob(self, name: str) -> Knob | None:
        for k in self.knobs:
            if k.name == name:
                return k
        return None

    def get(self, name: str, default: str | None = None) -> str | None:
        k = self.knob(name)
        return k.value if k else default

    @property
    def path(self) -> str:
        return f"{self.group}.{self.name}" if self.group else self.name


@dataclass
class Script:
    text: str
    version: str | None
    root: Node | None
    nodes: list[Node]

    def node(self, path: str) -> Node:
        for n in self.nodes:
            if n.path == path:
                return n
        raise NkError(f"no node {path!r}")

    def of_class(self, cls: str) -> list[Node]:
        return [n for n in self.nodes if n.cls == cls]

    def edges(self) -> list[dict[str, Any]]:
        return [
            {"from": src, "to": n.path, "input": i}
            for n in self.nodes
            for i, src in enumerate(n.inputs)
            if src is not None
        ]


def _input_count(node: Node) -> int:
    k = node.knob("inputs")
    if k is None:
        return 1
    try:
        return sum(int(p) for p in k.value.split("+"))
    except ValueError as e:
        raise NkError(f"{node.name}: bad inputs value {k.raw!r}") from e


def _make_node(text: str, cls: str, body: Word, counters: dict[str, int]) -> Node:
    knobs: list[Knob] = []
    for st in statements(text, body.start + 1, body.end - 1):
        if len(st) == 1:
            knobs.append(Knob(st[0].text, "", st[0].end, st[0].end))
        else:
            knobs.append(Knob(st[0].text, text[st[1].start : st[-1].end], st[1].start, st[-1].end))
    node = Node(cls, "", knobs, body.start, body.end)
    name = node.get("name")
    if not name:
        counters[cls] = counters.get(cls, 0) + 1
        name = f"{cls}{counters[cls]}"
    node.name = name
    return node


class _Frame:
    def __init__(self, prefix: str, group: Node | None):
        self.prefix = prefix
        self.group = group
        self.stack: list[str | None] = []


def _stack_command(words: list[str], frame: _Frame, names: dict[str, str | None]) -> None:
    if words[0] == "push":
        arg = words[1] if len(words) > 1 else "0"
        frame.stack.append(None if arg == "0" or not arg.startswith("$") else names.get(arg[1:]))
    elif words[0] == "set" and len(words) >= 3:
        m = re.fullmatch(r"\[stack (\d+)\]", words[2])
        depth = int(m.group(1)) if m else 0
        names[words[1]] = frame.stack[-1 - depth] if len(frame.stack) > depth else None


def parse(text: str) -> Script:
    """Parse .nk text into nodes, knobs and edges."""
    version: str | None = None
    root: Node | None = None
    nodes: list[Node] = []
    names: dict[str, str | None] = {}
    counters: dict[str, int] = {}
    frames = [_Frame("", None)]
    for st in statements(text):
        words = [w.text for w in st]
        frame = frames[-1]
        if words[0] == "version":
            version = " ".join(words[1:])
        elif words[0] in ("push", "set"):
            _stack_command(words, frame, names)
        elif words[0] == "end_group":
            done = frames.pop() if len(frames) > 1 else None
            if done and done.group:
                frames[-1].stack.append(done.group.path)
        elif len(st) >= 2 and st[-1].text.startswith("{") and words[0][:1].isupper():
            node = _make_node(text, words[0], st[-1], counters)
            if node.cls == "Root":
                root = node
                continue
            node.group = frame.prefix
            n = _input_count(node)
            popped = [frame.stack.pop() if frame.stack else None for _ in range(n)]
            while popped and popped[-1] is None:
                popped.pop()
            node.inputs = popped
            nodes.append(node)
            if node.cls == "Group":
                # The Group goes on the stack of its parent at end_group, not here.
                frames.append(_Frame(node.path, node))
            else:
                frame.stack.append(node.path)
    return Script(text, version, root, nodes)


def summary(script: Script) -> dict[str, Any]:
    """Return a JSON-ready view of the script."""
    root = None
    if script.root:
        r = script.root
        root = {k.name: k.value for k in r.knobs if k.name != "format"}
        fmt = r.knob("format")
        if fmt:
            root["format"] = parse_format(fmt.raw)
    return {
        "version": script.version,
        "root": root,
        "nodes": [
            {
                "class": n.cls,
                "name": n.path,
                "inputs": n.inputs,
                "knobs": {k.name: k.raw for k in n.knobs if k.name not in ("name", "inputs")},
            }
            for n in script.nodes
        ],
        "edges": script.edges(),
    }


# ---------------------------------------------------------------- edit


class Editor:
    """Change knob values in .nk text, and keep all other text as it is."""

    def __init__(self, text: str):
        self.text = text
        self.script = parse(text)
        # The key is (node body offset, knob name). A second change to a knob replaces the first.
        self._edits: dict[tuple[int, str], tuple[int, int, str]] = {}

    def set_knob(self, node: Node, name: str, raw: str) -> None:
        k = node.knob(name)
        if k is not None:
            self._edits[(node.body_start, name)] = (k.start, k.end, raw)
            return
        close = node.body_end - 1
        lead = "" if self.text[:close].endswith("\n") else "\n"
        self._edits[(node.body_start, name)] = (close, close, f"{lead} {name} {raw}\n")

    def result(self) -> str:
        """Return the changed text. Parse it again to check it."""
        out = self.text
        order = list(self._edits.values())
        ranked = sorted(enumerate(order), key=lambda e: (e[1][0], e[0]), reverse=True)
        for _, (start, end, new) in ranked:
            out = out[:start] + new + out[end:]
        parse(out)
        return out


# ---------------------------------------------------------------- build


def _knob_lines(spec: dict[str, Any]) -> list[tuple[str, str]]:
    cls = spec["class"]
    knobs: dict[str, Any] = dict(spec.get("knobs", {}))
    if cls == "Read" and "first" in knobs and "last" in knobs:
        knobs.setdefault("origfirst", knobs["first"])
        knobs.setdefault("origlast", knobs["last"])
        knobs.setdefault("origset", True)
    if cls == "Write" and "first" in knobs and "last" in knobs:
        knobs.setdefault("use_limit", True)
    lines = [(k, encode(v)) for k, v in knobs.items()]
    lines.append(("name", encode(spec["name"])))
    pos = spec.get("pos")
    if pos:
        lines += [("xpos", str(int(pos[0]))), ("ypos", str(int(pos[1])))]
    return lines


def _root_text(root: dict[str, Any]) -> str:
    first = int(root.get("first", 1))
    last = int(root.get("last", 100))
    lines = [" inputs 0"]
    if root.get("name"):
        lines.append(f" name {encode(root['name'])}")
    lines += [f" frame {first}", f" first_frame {first}", f" last_frame {last}", " lock_range true"]
    if root.get("format"):
        lines.append(f" format {encode_format(root['format'])}")
    lines.append(f" fps {encode(root.get('fps', 24))}")
    for k, v in root.get("knobs", {}).items():
        lines.append(f" {k} {encode(v)}")
    return "Root {\n" + "\n".join(lines) + "\n}\n"


class _Builder:
    def __init__(self, nodes: list[dict[str, Any]]):
        self.specs = {}
        for n in nodes:
            if n.get("name") in self.specs or not n.get("name") or not n.get("class"):
                raise NkError(f"each node needs a unique name and a class: {n!r}")
            self.specs[n["name"]] = n
        self.uses: dict[str, int] = {}
        for n in nodes:
            for src in self._sources(n):
                if src is not None:
                    if src not in self.specs:
                        raise NkError(f"{n['name']}: no node {src!r} for an input")
                    self.uses[src] = self.uses.get(src, 0) + 1
        self.done: dict[str, str] = {}
        self.active: set[str] = set()
        self.vars = 0
        self.out: list[str] = []

    @staticmethod
    def _sources(spec: dict[str, Any]) -> list[str | None]:
        srcs = list(spec.get("inputs", []))
        if spec.get("mask"):
            srcs.append(spec["mask"])
        return srcs

    def emit(self, name: str) -> None:
        if name in self.done:
            self.out.append(f"push ${self.done[name]}")
            return
        if name in self.active:
            raise NkError(f"the graph has a loop at {name!r}")
        self.active.add(name)
        spec = self.specs[name]
        srcs = self._sources(spec)
        for src in reversed(srcs):
            if src is None:
                self.out.append("push 0")
            else:
                self.emit(src)
        self.active.discard(name)
        self.out.append(self._node_text(spec, len(spec.get("inputs", [])), bool(spec.get("mask"))))
        if self.uses.get(name, 0) > 1:
            self.vars += 1
            var = f"N{self.vars:08x}"
            self.done[name] = var
            self.out.append(f"set {var} [stack 0]")
        else:
            self.done[name] = ""

    def _node_text(self, spec: dict[str, Any], n_inputs: int, mask: bool) -> str:
        lines = []
        if mask:
            lines.append(f" inputs {n_inputs}+1")
        elif n_inputs != 1:
            lines.append(f" inputs {n_inputs}")
        lines += [f" {k} {v}" for k, v in _knob_lines(spec)]
        return f"{spec['class']} {{\n" + "\n".join(lines) + "\n}"


def build(graph: dict[str, Any]) -> str:
    """Return .nk text for a JSON graph: {"root": {...}, "nodes": [...]}.

    Each node is {"class", "name", "inputs": [name or null], "mask",
    "knobs": {...}, "pos": [x, y]}. Input 0 is the first name in "inputs".
    """
    nodes = graph.get("nodes", [])
    b = _Builder(nodes)
    sinks = [n["name"] for n in nodes if b.uses.get(n["name"], 0) == 0]
    for name in sinks:
        b.emit(name)
    for n in nodes:
        if n["name"] not in b.done:
            raise NkError(f"the graph has a loop at {n['name']!r}")
    version = graph.get("version", DEFAULT_VERSION)
    head = f"#! nuke -nx\nversion {version}\n" + _root_text(graph.get("root", {}))
    return head + "\n".join(b.out) + "\n"
