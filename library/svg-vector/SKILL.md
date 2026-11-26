---
name: svg-vector
description: Write, check and clean SVG files for Illustrator, Figma and Inkscape (named layers, viewBox, sRGB hex colors, live text), and export PNG or PDF with Inkscape 1.x headless. Use when a person asks for vector art, a layered SVG, or a PNG or PDF of an SVG.
---

# SVG for Illustrator and Figma

The scripts are in `scripts/`. They use only the Python standard library. Run them with `python3`.

```
python3 scripts/svg_build.py spec.json -o art.svg      build an SVG from a JSON spec
python3 scripts/svg_check.py art.svg                   print a warning for each part that imports badly
python3 scripts/svg_check.py art.svg --json            the same warnings as JSON
python3 scripts/svg_check.py in.svg --fix clean.svg    write a copy with the safe fixes
python3 scripts/svg_export.py art.svg -o art.png --dpi 192
python3 scripts/svg_export.py art.svg -o logo.png --id Logo --area page
python3 scripts/svg_export.py art.svg -o art.pdf --text-to-path
python3 scripts/svg_export.py art.svg -o art.png --actions --dry-run
```

`svg_check.py` returns 0 for no warning, 1 for warnings, and 2 for a file that does not parse.

## The spec

`tests/fixtures/lower_third.json` is a full example.

```json
{
  "width": 1920, "height": 1080, "unit": "px", "title": "Lower third",
  "gradients": [{"id": "fade", "type": "linear", "x1": 0, "y1": 0, "x2": 1, "y2": 0,
                 "stops": [{"offset": 0, "color": "#e4572e"}, {"offset": 1, "color": "#e4572e00"}]}],
  "layers": [
    {"name": "Guides", "hidden": true, "locked": true, "children": []},
    {"name": "Bar", "children": [
      {"type": "rect", "name": "Bar fill", "x": 160, "y": 800, "width": 900, "height": 140, "rx": 6, "fill": "url(#fade)"},
      {"type": "text", "name": "Name", "x": 210, "y": 860, "text": "Ana Ruiz", "fontFamily": "Inter", "fontSize": 56}
    ]}
  ]
}
```

- The types are `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon` (`points: [[x, y], ...]`), `path` (`d`), `text` and `group` (`children`).
- A `text` value can be a list. Each item becomes one `<tspan>` line, at `lineHeight` (default 1.2) times `fontSize`. For lines, `fontSize` is a number or a px string such as `"16px"`. The script stops for other units.
- Each element can have `name`, `id`, `fill`, `stroke`, `strokeWidth`, `opacity`, `fillOpacity`, `strokeOpacity`, `dash`, `transform`. A text element can also have `fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `letterSpacing` and `anchor`.
- `unit` is `px`, `pt`, `mm`, `cm` or `in`. The viewBox is `0 0 width height` unless the spec gives `viewBox`. Then one user unit is one `unit`.
- A color is hex, `rgb()`, `rgba()` or a CSS name. The script writes `#rrggbb`. An alpha becomes `fill-opacity` or `stroke-opacity`. The script stops for `hsl()` and for other values that it cannot convert.

## Layer names

Each top-level `<g>` is a layer. The script writes three names on each named element:

| Attribute | Example | Read by |
| --- | --- | --- |
| `id` | `Title_safe` | Illustrator and Figma (the layer name). Inkscape `--export-id`. |
| `data-name` | `Title safe` | Illustrator. The script writes it only when the name is not a valid id. |
| `inkscape:label` | `Title safe` | Inkscape. A layer also gets `inkscape:groupmode="layer"`. |

The id changes each character that is not valid in an XML id to `_`. A name that is used two times gets `_2`. Use the `id` with `svg_export.py --id`.

## What the check finds

`svg_check.py` warns about:

- No `viewBox`, a `viewBox` that is not four numbers, no width or height, a size in percent, a width or height of 0, or a viewBox with a different aspect.
- A `<style>` block, an `<?xml-stylesheet?>`, `@import`, `@font-face`, and CSS variables. Figma can ignore class rules. Put the style in attributes.
- A filter. Figma maps only a blur or a drop shadow (`feGaussianBlur`, `feOffset` and the primitives that join them). It drops the other primitives. Illustrator can rasterize them.
- An `<image>` that links to a file, and a `<use>` that points to another file.
- `<foreignObject>`, `<script>`, SMIL animation, `<textPath>` and `<pattern>`.
- A color that is not `#rrggbb`, also on the root `<svg>`: a name, `rgb()`, `hsl()`, `currentColor`, ICC or wide-gamut colors.
- A `<text>` with no font family, a top-level `<g>` with no id, and an id that is used two times.

`--fix` changes only what does not change the image: it adds a viewBox or a size, converts names and `rgb()` to hex, and removes `<script>`. It also removes comments and processing instructions. ElementTree keeps the prefixes `ns0`, `ns1`, and so on for its own use, so the output can give such a namespace a different `ns` prefix. The namespace does not change. Fix the other warnings by hand, or tell the person about them.

## Text and outlines

The build keeps text as live `<text>`, so a person can edit it. The importer uses the font only if that font is on the machine. When the person does not have the font, or the text must look the same everywhere, export outlines:

```
python3 scripts/svg_export.py art.svg -o art-outlines.svg --text-to-path   plain SVG, text as paths
python3 scripts/svg_export.py art.svg -o art.pdf --text-to-path
```

Keep the live SVG as the source. An outline copy cannot be edited as text.

## Inkscape 1.x commands

`svg_export.py` prints the command before it runs it. The export flags and the actions do the same export. Inkscape 1.0 and later read both. Inkscape 0.92 uses `-z --export-png=`, and the script stops for it.

```
inkscape --export-type=png --export-area-page --export-dpi=192 --export-filename=art.png art.svg
inkscape --export-type=png --export-area-page --export-id=Logo --export-id-only --export-filename=logo.png art.svg
inkscape --export-type=png --export-id=Logo --export-id-only --export-filename=logo.png art.svg
inkscape --export-type=pdf --export-area-page --export-text-to-path --export-filename=art.pdf art.svg
inkscape --export-type=svg --export-plain-svg --export-text-to-path --export-filename=out.svg art.svg

inkscape --actions="export-type:png;export-area-page;export-dpi:192;export-filename:art.png;export-do" art.svg
inkscape --actions="export-type:png;export-id:Logo;export-id-only;export-filename:logo.png;export-do" art.svg
```

- `--export-dpi` sets the PNG size: 96 dpi is one pixel for each `px`. For a PDF, it sets the resolution of rasterized filters only.
- `--export-width` and `--export-height` set the PNG size in pixels. Give one of them to keep the aspect.
- `--export-id` with no area flag exports the bounding box of the object. Add `--export-area-page` to keep the full frame, so the layer stays in its position. `--export-id-only` hides the other objects.
- `--export-background=#ffffff --export-background-opacity=1` gives a PNG a solid background. The default is transparent.
- In `--actions`, the actions run in order. Put `export-filename` before `export-do`. A switch action such as `export-id-only` has no value. A value must not contain `;`.
- Inkscape exports with no window. It can print GTK warnings on stderr. The script checks that the output file exists and is not empty.
- The script refuses an output that is the same file as the input. Inkscape writes to a temporary file in the folder of the output. The script moves that file to the output only when the export succeeds, so a failed export keeps the old output.

Inkscape is not on the cograph server. The commands need a machine that has Inkscape 1.x on PATH. Use `--dry-run` to get the command for that machine.

## What a round trip loses

- Illustrator writes its own ids (`_x5F_` escapes), a `<style>` block with class names, and `data-name`. Run `svg_check.py --fix` on a file from Illustrator, then check the warnings.
- Figma writes the layer names as ids. It does not export `inkscape:label` or hidden layers.
- Neither app keeps `sodipodi:insensitive` (locked) or SMIL animation.
- An SVG holds no artboards. One file is one frame.

## Safety

- Do not change the source SVG in place. Write the fixed or exported file to a new path.
- Embed an image (a `data:` URI) only when the person agrees, because it makes the file large. Otherwise send the image with the SVG.
- Do not install Inkscape on the server. Ask the person, or run the export on a worker that has it.
