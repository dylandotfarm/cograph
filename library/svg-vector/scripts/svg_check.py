"""Check an SVG for parts that Illustrator or Figma import badly, and fix some.

Usage:
  python svg_check.py in.svg              print one warning on each line
  python svg_check.py in.svg --json       print the warnings as JSON
  python svg_check.py in.svg --fix out.svg
                                          write a copy with the safe fixes

The exit code is 0 when there is no warning, 1 when there are warnings, and
2 when the file is not an SVG that Python can parse.

The fixes are safe: they do not change how the image looks. --fix adds a
missing viewBox from the width and height, adds a missing width and height
from the viewBox, changes named and rgb() colors to hex, and removes
<script> elements. It does not inline a <style> block and it does not embed
an external image. The script prints a warning for those parts.
"""
import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
from dataclasses import dataclass, asdict

from svgcolor import COLOR_PROPS, to_hex, is_hex6, is_paint_keyword

SVG = "http://www.w3.org/2000/svg"
XLINK = "http://www.w3.org/1999/xlink"
INKSCAPE = "http://www.inkscape.org/namespaces/inkscape"

# Filter primitives that Figma can map to a layer blur or a drop shadow.
SIMPLE_FILTERS = {"feGaussianBlur", "feOffset", "feFlood", "feComposite", "feMerge",
                  "feMergeNode", "feColorMatrix", "feBlend"}
ANIMATION = {"animate", "animateTransform", "animateMotion", "set"}


@dataclass
class Finding:
    code: str
    message: str
    element: str = ""

    def line(self):
        where = f" [{self.element}]" if self.element else ""
        return f"{self.code}: {self.message}{where}"


def local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def describe(el):
    name = local(el.tag)
    if el.get("id"):
        return f"<{name} id={el.get('id')}>"
    return f"<{name}>"


def parse_style(text):
    out = {}
    for part in (text or "").split(";"):
        if ":" in part:
            k, v = part.split(":", 1)
            out[k.strip()] = v.strip()
    return out


def length(value):
    """Return (number, unit) for a length such as '210mm', or None."""
    m = re.fullmatch(r"\s*([0-9.]+(?:e-?\d+)?)\s*(px|pt|pc|mm|cm|in|%|em|ex)?\s*", value or "")
    return (float(m.group(1)), m.group(2) or "px") if m else None


def viewbox(root):
    """Return the viewBox as four floats, or None when it is missing or not valid."""
    parts = (root.get("viewBox") or "").replace(",", " ").split()
    try:
        vb = tuple(float(v) for v in parts)
    except ValueError:
        return None
    return vb if len(vb) == 4 else None


def check_root(root, raw, out):
    if root.get("viewBox") is None:
        out.append(Finding("no-viewbox", "the root has no viewBox; Figma and Illustrator can scale the art wrongly"))
    elif viewbox(root) is None:
        out.append(Finding("bad-viewbox", f"the viewBox {root.get('viewBox')!r} is not four numbers"))
    w, h = length(root.get("width")), length(root.get("height"))
    if root.get("width") is None or root.get("height") is None:
        out.append(Finding("no-size", "the root has no width or height; the importer guesses the size"))
    elif (w and w[1] == "%") or (h and h[1] == "%"):
        out.append(Finding("percent-size", "the width or height is a percent; the importer guesses the size"))
    elif (w and w[0] == 0) or (h and h[0] == 0):
        out.append(Finding("zero-size", "the width or height is 0; the importer shows nothing"))
    vb = viewbox(root)
    if w and h and vb and w[1] != "%" and h[1] != "%" and w[0] > 0 and h[0] > 0:
        vw, vh = vb[2], vb[3]
        if vw > 0 and vh > 0 and abs(w[0] / h[0] - vw / vh) > 0.01 * (vw / vh):
            out.append(Finding("aspect", f"the width/height ({w[0]:g}x{h[0]:g}) and the viewBox ({vw:g}x{vh:g}) have a different aspect"))
    if re.search(r"<\?xml-stylesheet", raw):
        out.append(Finding("external-css", "an <?xml-stylesheet?> loads external CSS; the importers ignore it"))
    if re.search(r"<!ENTITY", raw):
        out.append(Finding("entities", "the DOCTYPE declares entities; Figma can fail to read them"))


def check_paint(el, out):
    style = parse_style(el.get("style"))
    for prop in COLOR_PROPS:
        for value in (el.get(prop), style.get(prop)):
            if value is None or is_paint_keyword(value) or is_hex6(value):
                continue
            if "var(" in value:
                out.append(Finding("css-var", f"{prop} uses a CSS variable ({value})", describe(el)))
            elif value.strip() == "currentColor":
                out.append(Finding("current-color", f"{prop} is currentColor; the importers can use black", describe(el)))
            elif to_hex(value) is None:
                out.append(Finding("color", f"{prop} {value!r} is not an sRGB hex color", describe(el)))
            else:
                out.append(Finding("color-format", f"{prop} {value!r} is not #rrggbb; --fix converts it", describe(el)))


def font_of(el):
    return el.get("font-family") or parse_style(el.get("style")).get("font-family")


def check_element(el, parent_is_root, has_font, out):
    name = local(el.tag)
    href = el.get(f"{{{XLINK}}}href") or el.get("href")
    if name == "style":
        text = el.text or ""
        out.append(Finding("style-block", "a <style> block; Figma can ignore class and selector rules, so use attributes"))
        if "@import" in text or "url(http" in text:
            out.append(Finding("external-css", "the <style> block loads an external file"))
        if "@font-face" in text:
            out.append(Finding("font-face", "@font-face does not load in Illustrator or Figma; install the font"))
    elif name == "image" and href and not href.startswith("data:"):
        out.append(Finding("external-image", f"the image links to {href}; embed it as a data: URI or send the file with the SVG", describe(el)))
    elif name == "use" and href and not href.startswith("#"):
        out.append(Finding("external-use", f"<use> points to another file ({href})", describe(el)))
    elif name == "filter":
        kinds = sorted({local(c.tag) for c in el.iter() if local(c.tag).startswith("fe")})
        bad = [k for k in kinds if k not in SIMPLE_FILTERS]
        if bad:
            out.append(Finding("filter", f"filter primitives {', '.join(bad)}: Figma drops them and Illustrator can rasterize them", describe(el)))
        else:
            out.append(Finding("filter-simple", f"filter ({', '.join(kinds) or 'empty'}): Figma makes it a blur or drop shadow; check the result", describe(el)))
    elif name == "foreignObject":
        out.append(Finding("foreign-object", "<foreignObject> (HTML in SVG) does not import", describe(el)))
    elif name == "script":
        out.append(Finding("script", "<script> does not run in an editor; --fix removes it", describe(el)))
    elif name in ANIMATION:
        out.append(Finding("animation", f"<{name}> (SMIL animation) does not import; the editor shows the first state", describe(el)))
    elif name == "textPath":
        out.append(Finding("text-path", "<textPath>: Figma does not keep text on a path", describe(el)))
    elif name == "pattern":
        out.append(Finding("pattern", "<pattern> fill: Figma can rasterize or drop it", describe(el)))
    elif name == "text" and not (has_font or font_of(el)):
        out.append(Finding("no-font", "<text> has no font-family; the importer uses a default font", describe(el)))
    if parent_is_root and name == "g" and not el.get("id") and not el.get(f"{{{INKSCAPE}}}label"):
        out.append(Finding("unnamed-layer", "a top-level <g> has no id; the layer gets a default name", describe(el)))
    check_paint(el, out)


def check_tree(root, raw):
    out = []
    if local(root.tag) != "svg":
        return [Finding("not-svg", f"the root element is <{local(root.tag)}>, not <svg>")]
    check_root(root, raw, out)
    check_paint(root, out)
    ids = {}

    def walk(parent, has_font):
        for child in parent:
            check_element(child, parent is root, has_font, out)
            walk(child, has_font or bool(font_of(child)))

    walk(root, bool(font_of(root)))
    for el in root.iter():
        if el.get("id"):
            ids[el.get("id")] = ids.get(el.get("id"), 0) + 1
    for i, n in ids.items():
        if n > 1:
            out.append(Finding("duplicate-id", f"the id {i!r} is used {n} times"))
    return out


def load(path):
    with open(path, encoding="utf-8") as f:
        raw = f.read()
    return raw, ET.fromstring(raw)


def check_svg(text):
    """Return the list of warnings for SVG text."""
    return check_tree(ET.fromstring(text), text)


def fix_tree(root):
    """Apply the safe fixes in place. Return a list of the changes."""
    done = []
    w, h = length(root.get("width")), length(root.get("height"))
    if root.get("viewBox") is None and w and h and w[1] not in ("%", "em", "ex") and w[0] > 0 and h[0] > 0:
        root.set("viewBox", f"0 0 {w[0]:g} {h[0]:g}")
        done.append(f"added viewBox 0 0 {w[0]:g} {h[0]:g} (one user unit = one {w[1]})")
    vb = (root.get("viewBox") or "").replace(",", " ").split()
    if viewbox(root) and (root.get("width") is None or root.get("height") is None):
        root.set("width", root.get("width") or vb[2])
        root.set("height", root.get("height") or vb[3])
        done.append(f"set the size to {root.get('width')}x{root.get('height')} from the viewBox")
    for parent in list(root.iter()):
        for child in list(parent):
            if local(child.tag) == "script":
                parent.remove(child)
                done.append("removed a <script>")
    for el in root.iter():
        for prop in COLOR_PROPS:
            v = el.get(prop)
            if v and not is_paint_keyword(v) and not is_hex6(v) and to_hex(v):
                hexv, alpha = to_hex(v)
                el.set(prop, hexv)
                if alpha < 1 and prop in ("fill", "stroke") and el.get(f"{prop}-opacity") is None:
                    el.set(f"{prop}-opacity", f"{alpha:.4g}")
                done.append(f"{describe(el)} {prop} {v} -> {hexv}")
        style = parse_style(el.get("style"))
        changed = False
        for prop in COLOR_PROPS:
            v = style.get(prop)
            if v and not is_paint_keyword(v) and not is_hex6(v) and to_hex(v):
                style[prop], alpha = to_hex(v)
                if alpha < 1 and prop in ("fill", "stroke") and f"{prop}-opacity" not in style:
                    style[f"{prop}-opacity"] = f"{alpha:.4g}"
                changed = True
                done.append(f"{describe(el)} style {prop} {v} -> {style[prop]}")
        if changed:
            el.set("style", ";".join(f"{k}:{v}" for k, v in style.items()))
    return done


def register_namespaces(raw):
    """Keep the namespace prefixes of the input in the output.

    ElementTree keeps the prefixes ns0, ns1, ... for its own use. The script
    does not register them, and ElementTree gives those namespaces a new
    ns<number> prefix. The prefix changes, but the namespace stays the same.
    """
    for prefix, uri in re.findall(r'xmlns:([A-Za-z_][\w.\-]*)="([^"]+)"', raw):
        try:
            ET.register_namespace(prefix, uri)
        except ValueError:
            continue
    ET.register_namespace("", SVG)


def main(argv=None):
    p = argparse.ArgumentParser(description="Check an SVG for parts that Illustrator or Figma import badly.")
    p.add_argument("svg", help="the SVG file to check")
    p.add_argument("--json", action="store_true", help="print the warnings as a JSON list")
    p.add_argument("--fix", metavar="OUT", help="write a copy with the safe fixes to OUT")
    args = p.parse_args(argv)
    try:
        raw, root = load(args.svg)
    except (ET.ParseError, OSError, UnicodeDecodeError) as e:
        print(f"error: cannot read {args.svg}: {e}", file=sys.stderr)
        return 2
    warnings = check_tree(root, raw)
    if args.fix:
        register_namespaces(raw)
        changes = fix_tree(root)
        if re.search(r"<\?xml-stylesheet", raw):
            changes.append("removed the <?xml-stylesheet?> (the output keeps no comments or processing instructions)")
        for change in changes:
            print(f"fixed: {change}", file=sys.stderr)
        ET.ElementTree(root).write(args.fix, encoding="UTF-8", xml_declaration=True)
        raw, root = load(args.fix)
        warnings = check_tree(root, raw)
    if args.json:
        print(json.dumps([asdict(w) for w in warnings], indent=2))
    else:
        for w in warnings:
            print(w.line())
    return 1 if warnings else 0


if __name__ == "__main__":
    sys.exit(main())
