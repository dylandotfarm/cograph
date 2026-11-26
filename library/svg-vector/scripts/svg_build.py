"""Build an SVG for Illustrator, Figma and Inkscape from a JSON spec.

Usage: python svg_build.py spec.json -o out.svg

The spec has a size, an optional viewBox, optional gradients, and a list of
layers. Each layer becomes a top-level <g>. Each named element gets:
- `id`: the name with each character that is not valid in an XML id changed
  to `_`. Illustrator and Figma use the id as the layer name.
- `data-name`: the full name, when it is not the same as the id. Illustrator
  writes and reads this attribute.
- `inkscape:label`: the full name. A layer also gets `inkscape:groupmode="layer"`.

Colors become sRGB hex (`#rrggbb`). An alpha in a color becomes
`fill-opacity` or `stroke-opacity`. The output has no <style> block and no
external file. Text stays as live <text>.
"""
import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET

from svgcolor import to_hex, is_paint_keyword

SVG = "http://www.w3.org/2000/svg"
INKSCAPE = "http://www.inkscape.org/namespaces/inkscape"
SODIPODI = "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
ET.register_namespace("", SVG)
ET.register_namespace("inkscape", INKSCAPE)
ET.register_namespace("sodipodi", SODIPODI)

UNITS = ("px", "pt", "mm", "cm", "in")
SHAPES = {
    "rect": ("x", "y", "width", "height"),
    "circle": ("cx", "cy", "r"),
    "ellipse": ("cx", "cy", "rx", "ry"),
    "line": ("x1", "y1", "x2", "y2"),
    "polyline": ("points",),
    "polygon": ("points",),
    "path": ("d",),
    "text": ("x", "y", "text"),
    "group": ("children",),
}
OPTIONAL_GEOMETRY = {"rect": ("rx", "ry")}
STYLE_KEYS = {
    "strokeWidth": "stroke-width",
    "strokeLinecap": "stroke-linecap",
    "strokeLinejoin": "stroke-linejoin",
    "fillRule": "fill-rule",
    "opacity": "opacity",
    "fillOpacity": "fill-opacity",
    "strokeOpacity": "stroke-opacity",
    "transform": "transform",
}
TEXT_KEYS = {
    "fontFamily": "font-family",
    "fontSize": "font-size",
    "fontWeight": "font-weight",
    "fontStyle": "font-style",
    "letterSpacing": "letter-spacing",
    "anchor": "text-anchor",
}


class SpecError(ValueError):
    """The spec is not correct. The message names the place in the spec."""


def q(ns, tag):
    return f"{{{ns}}}{tag}"


def num(value, where):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SpecError(f"{where}: expected a number, got {value!r}")
    return f"{value:.4f}".rstrip("0").rstrip(".") if isinstance(value, float) else str(value)


def font_px(value, where):
    """Return a font size in px as a number. Accept 16, "16" or "16px"."""
    if isinstance(value, str):
        m = re.fullmatch(r"\s*([0-9]*\.?[0-9]+)\s*(px)?\s*", value)
        if not m:
            raise SpecError(f"{where}: a text with more than one line needs a size in px, got {value!r}")
        return float(m.group(1))
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SpecError(f"{where}: expected a number, got {value!r}")
    return value


def make_id(name):
    """Return an XML id for a name, in the form that Illustrator uses."""
    s = re.sub(r"[^A-Za-z0-9_.\-]", "_", name.strip())
    if not s or not re.match(r"[A-Za-z_]", s):
        s = "_" + s
    return s


class Builder:
    def __init__(self, spec):
        self.spec = spec
        self.ids = set()
        self.gradients = set()

    def unique(self, base):
        out, n = base, 2
        while out in self.ids:
            out, n = f"{base}_{n}", n + 1
        self.ids.add(out)
        return out

    def name(self, el, item, where, layer=False):
        name = item.get("name")
        given = item.get("id")
        if given is not None:
            if make_id(given) != given:
                raise SpecError(f"{where}: id {given!r} is not a valid XML id")
            if given in self.ids:
                raise SpecError(f"{where}: id {given!r} is used two times")
            self.ids.add(given)
            el.set("id", given)
        elif name:
            el.set("id", self.unique(make_id(name)))
        if name:
            if name != el.get("id"):
                el.set("data-name", name)
            el.set(q(INKSCAPE, "label"), name)
        if layer:
            el.set(q(INKSCAPE, "groupmode"), "layer")

    def paint(self, el, item, key, where):
        value = item.get(key)
        if value is None:
            return
        if not isinstance(value, str):
            raise SpecError(f"{where}.{key}: expected a color string")
        if is_paint_keyword(value):
            ref = re.fullmatch(r"url\(#(.+)\)", value.strip())
            if ref and ref.group(1) not in self.gradients:
                raise SpecError(f"{where}.{key}: no gradient with id {ref.group(1)!r}")
            el.set(key, "none" if value.strip().lower() == "transparent" else value.strip())
            return
        color = to_hex(value)
        if color is None:
            raise SpecError(f"{where}.{key}: {value!r} is not a hex, rgb() or named color")
        el.set(key, color[0])
        if color[1] < 1 and f"{key}Opacity" not in item:
            el.set(f"{key}-opacity", num(round(color[1], 4), where))

    def style(self, el, item, where, keys):
        self.paint(el, item, "fill", where)
        self.paint(el, item, "stroke", where)
        for key, attr in keys.items():
            if key in item:
                v = item[key]
                el.set(attr, v if isinstance(v, str) else num(v, f"{where}.{key}"))
        if "dash" in item:
            el.set("stroke-dasharray", " ".join(num(v, f"{where}.dash") for v in item["dash"]))

    def element(self, item, where):
        if not isinstance(item, dict):
            raise SpecError(f"{where}: expected an object")
        kind = item.get("type")
        if kind not in SHAPES:
            raise SpecError(f"{where}: unknown type {kind!r}; use one of {', '.join(SHAPES)}")
        for key in SHAPES[kind]:
            if key not in item:
                raise SpecError(f"{where}: a {kind} needs {key!r}")
        if kind == "group":
            el = ET.Element(q(SVG, "g"))
            self.name(el, item, where)
            self.style(el, item, where, STYLE_KEYS)
            self.children(el, item["children"], where)
            return el
        el = ET.Element(q(SVG, kind))
        self.name(el, item, where)
        if kind == "text":
            self.text(el, item, where)
        elif kind in ("polyline", "polygon"):
            pts = item["points"]
            el.set("points", " ".join(f"{num(p[0], where)},{num(p[1], where)}" for p in pts))
        elif kind == "path":
            el.set("d", str(item["d"]))
        else:
            for key in SHAPES[kind] + OPTIONAL_GEOMETRY.get(kind, ()):
                if key in item:
                    el.set(key, num(item[key], f"{where}.{key}"))
        self.style(el, item, where, STYLE_KEYS)
        return el

    def text(self, el, item, where):
        el.set("x", num(item["x"], f"{where}.x"))
        el.set("y", num(item["y"], f"{where}.y"))
        self.style(el, item, where, TEXT_KEYS)
        if "fill" not in item:
            el.set("fill", "#000000")
        lines = item["text"] if isinstance(item["text"], list) else [item["text"]]
        if len(lines) == 1:
            el.text = str(lines[0])
            return
        size = font_px(item.get("fontSize", 16), f"{where}.fontSize")
        height = item.get("lineHeight", 1.2)
        if isinstance(height, bool) or not isinstance(height, (int, float)):
            raise SpecError(f"{where}.lineHeight: expected a number, got {height!r}")
        step = height * size
        for i, line in enumerate(lines):
            span = ET.SubElement(el, q(SVG, "tspan"))
            span.set("x", el.get("x"))
            if i:
                span.set("dy", num(float(step), f"{where}.lineHeight"))
            span.text = str(line)

    def children(self, parent, items, where):
        if not isinstance(items, list):
            raise SpecError(f"{where}.children: expected a list")
        for i, item in enumerate(items):
            parent.append(self.element(item, f"{where}.children[{i}]"))

    def gradient(self, defs, g, where):
        kind = g.get("type", "linear")
        if kind not in ("linear", "radial"):
            raise SpecError(f"{where}.type: use linear or radial")
        if "id" not in g or make_id(g["id"]) != g["id"]:
            raise SpecError(f"{where}: a gradient needs a valid id")
        el = ET.SubElement(defs, q(SVG, f"{kind}Gradient"), id=g["id"])
        self.ids.add(g["id"])
        self.gradients.add(g["id"])
        keys = ("x1", "y1", "x2", "y2") if kind == "linear" else ("cx", "cy", "r", "fx", "fy")
        for key in keys:
            if key in g:
                el.set(key, num(g[key], f"{where}.{key}"))
        if g.get("userSpace"):
            el.set("gradientUnits", "userSpaceOnUse")
        for i, stop in enumerate(g.get("stops", [])):
            color = to_hex(str(stop.get("color", "")))
            if color is None:
                raise SpecError(f"{where}.stops[{i}].color: not a hex, rgb() or named color")
            s = ET.SubElement(el, q(SVG, "stop"), offset=num(stop.get("offset", 0), where))
            s.set("stop-color", color[0])
            alpha = stop.get("opacity", color[1])
            if alpha < 1:
                s.set("stop-opacity", num(float(alpha), where))

    def build(self):
        spec = self.spec
        w, h = spec.get("width"), spec.get("height")
        if w is None or h is None:
            raise SpecError("spec: width and height are necessary")
        unit = spec.get("unit", "px")
        if unit not in UNITS:
            raise SpecError(f"spec.unit: use one of {', '.join(UNITS)}")
        root = ET.Element(q(SVG, "svg"), version="1.1")
        root.set("width", num(w, "spec.width") + ("" if unit == "px" else unit))
        root.set("height", num(h, "spec.height") + ("" if unit == "px" else unit))
        vb = spec.get("viewBox", [0, 0, w, h])
        if len(vb) != 4:
            raise SpecError("spec.viewBox: expected [minX, minY, width, height]")
        root.set("viewBox", " ".join(num(v, "spec.viewBox") for v in vb))
        if spec.get("title"):
            ET.SubElement(root, q(SVG, "title")).text = str(spec["title"])
        if spec.get("gradients"):
            defs = ET.SubElement(root, q(SVG, "defs"))
            for i, g in enumerate(spec["gradients"]):
                self.gradient(defs, g, f"spec.gradients[{i}]")
        layers = spec.get("layers")
        if not isinstance(layers, list) or not layers:
            raise SpecError("spec.layers: expected a list with one or more layers")
        for i, layer in enumerate(layers):
            where = f"spec.layers[{i}]"
            if not layer.get("name"):
                raise SpecError(f"{where}: a layer needs a name")
            g = ET.SubElement(root, q(SVG, "g"))
            self.name(g, layer, where, layer=True)
            if "opacity" in layer:
                g.set("opacity", num(layer["opacity"], f"{where}.opacity"))
            if layer.get("hidden"):
                g.set("style", "display:none")
            if layer.get("locked"):
                g.set(q(SODIPODI, "insensitive"), "true")
            self.children(g, layer.get("children", []), where)
        return root


def indent(el, level=0):
    """Indent the tree, but not inside <text>: whitespace there is content."""
    pad = "\n" + "  " * level
    if el.tag == q(SVG, "text"):
        return
    if len(el):
        if not (el.text or "").strip():
            el.text = pad + "  "
        for child in el:
            indent(child, level + 1)
            child.tail = pad + "  "
        el[-1].tail = pad


def build_svg(spec):
    """Return the SVG text for a spec (a dict). Raise SpecError for a bad spec."""
    root = Builder(spec).build()
    indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"


def main(argv=None):
    p = argparse.ArgumentParser(description="Build an SVG with named layers from a JSON spec.")
    p.add_argument("spec", help="the JSON spec file, or - for stdin")
    p.add_argument("-o", "--output", help="the SVG file to write (default: stdout)")
    args = p.parse_args(argv)
    if args.spec == "-":
        text = sys.stdin.read()
    else:
        with open(args.spec, encoding="utf-8") as f:
            text = f.read()
    try:
        svg = build_svg(json.loads(text))
    except (SpecError, json.JSONDecodeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(svg)
    else:
        sys.stdout.write(svg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
