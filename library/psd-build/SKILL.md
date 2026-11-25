---
name: psd-build
description: Build a layered Photoshop PSD from a JSON spec (PNG layers, solid fills, text layers, groups, opacity, blend modes) and print the layer tree of a PSD as JSON. Use when a person asks for a PSD with separate layers, or for the layers of a PSD that they give you.
---

# Layered PSD files

The scripts use Node and [ag-psd](https://github.com/Agamnentzar/ag-psd). They run on the server, and do not need Photoshop. Run `npm install` in this folder one time.

```
node scripts/psd-build.mjs <spec.json> <out.psd> [--force]
node scripts/psd-read.mjs <file.psd> [--png-dir DIR]
```

- `psd-build` writes a PSD from a spec. It prints a `warning:` line for each text layer without pixels, and for each blend mode that the flat preview cannot show. Tell the person about each warning.
- `psd-read` prints the layer tree as JSON. It does not decode pixels. With `--png-dir`, it also writes one PNG for each layer and puts the file name in the layer as `png` (8-bit files only).

Both scripts list layers from top to bottom, as the Layers panel of Photoshop shows them.

## The spec

```json
{
  "width": 1920, "height": 1080,
  "layers": [
    { "type": "text", "name": "Title", "text": "LAUNCH", "font": "Montserrat-Bold", "size": 120,
      "color": "#ffffff", "x": 200, "y": 120, "png": "title.png" },
    { "type": "group", "name": "Art", "opacity": 0.9, "opened": true, "layers": [
      { "type": "png", "name": "Logo", "png": "logo.png", "x": 860, "y": 440 },
      { "type": "png", "name": "Glow", "png": "glow.png", "x": 800, "y": 380, "blend": "screen", "opacity": 0.5 }
    ] },
    { "type": "fill", "name": "Background", "color": "#102030" }
  ]
}
```

- `type` is `png`, `fill`, `text` or `group`.
- `x` and `y` are the top-left corner of the pixels, in document pixels. The default is 0.
- A `png` path is relative to the folder of the spec. The script reads each PNG color type and changes it to 8-bit RGBA.
- A `fill` is a pixel layer of one color (`#rgb`, `#rrggbb` or `#rrggbbaa`). Its default size is the document. It is not a Photoshop "Solid Color" fill layer.
- `opacity` is from 0 to 1. The file keeps it as a byte, so 0.9 comes back as 0.902.
- `blend` is a Photoshop blend mode name in lower case, for example `multiply`, `screen`, `overlay`, `soft light`. Only a group can use `pass through`, and that is the default for a group.
- `visible: false` hides a layer or a group. `opened: false` closes a group in the Layers panel.
- A text layer has `text`, `font` (the PostScript name, for example `ArialMT`), `size` in pixels, `color` and `align` (`left`, `center`, `right`). The text starts on a baseline at `x`, `y + size`. Give `"baseline": [x, y]` to set it directly.
- Add `"composite": false` to write no flat preview.

## Text layers have no pixels of their own

Neither ag-psd nor psd-tools draws text. A text layer in a file from these scripts holds the text, the font and the size, but only the pixels that you give it. Thus:

- A text layer without `png` is empty until Photoshop draws it again. Other programs (Quick Look, a file browser, psd-tools, a web viewer) show nothing there.
- When Photoshop opens the file, it asks to update the text layers. The person must click "Update". If they click "No", the text layers stay empty or out of date.
- Photoshop needs the font on the machine. Without the font, it uses a different font.
- The read script gives you the old pixels of a text layer. When you change the text, those pixels are wrong until Photoshop draws the layer again.

Do one of these:

1. Draw the text to a PNG first (for example with `@napi-rs/canvas`, or a frame from `cograph render`), and give it as `png` of the text layer. Then each program shows the text, and the layer stays editable in Photoshop.
2. When the text must look correct everywhere and need not be editable, use a `png` layer for the text and no text layer.
3. When you write a text layer without pixels, tell the person to open the file in Photoshop, click "Update", and save the file.

## What a PSD from these scripts holds

- It holds RGB 8-bit pixel layers, text layers, groups, names, positions, opacity, blend modes and visibility.
- It does not hold masks, layer styles (shadow, stroke), adjustment layers, Smart Objects, vector shapes or 16-bit color. ag-psd can write some of them, but these scripts do not.
- The flat preview (the composite) draws each visible layer with `normal` blend. It is not correct for other blend modes. Photoshop does not use the preview: it draws the layers again when it opens the file.

## What psd-read shows, and what a round trip loses

- `kind` is `pixel`, `text`, `group`, `smartObject`, `adjustment` or `shape`. The script shows the name, position, size, opacity, blend and visibility of each kind. It shows the text, font and size of a text layer.
- `path` is the names of the groups and the layer, with `/` between them. A second layer with the same name in the same group gets `#2`.
- A layer of size 0 (`width: 0`) has no pixels. A text layer without pixels has size 0.
- The tree does not show layer styles, masks or the settings of an adjustment layer. Do not build a new PSD from the tree of a PSD from a person and give it back as the same file: effects, masks, Smart Objects and adjustments go away.
- To change a PSD from a person, change only names, visibility, opacity or order with ag-psd (`readPsd` with `useImageData: true`, then `writePsdBuffer`). Import `scripts/psdlib.mjs` first: it sets up ag-psd to work without a canvas package. Write to a new file name.

## psd-tools (Python)

[psd-tools](https://github.com/psd-tools/psd-tools) is the other choice to read a PSD. It can also make a flat image from the layers, with blend modes and masks. It does not draw text either. `PSDImage.open(path)` lists the layers from bottom to top, the reverse of these scripts. Use psd-tools in a venv (`pip install psd-tools`) when you need a better flat image than the preview in the file.

## Safety

- Do not overwrite a file from a person. `psd-build` refuses to write over a file unless you give `--force`. Write to a new name.
- Check a PSD from outside before you decode its pixels. `psd-read` refuses a document or a layer larger than 30000 px on a side, also without `--png-dir`. A PSB can hold a layer of up to 300000 px, so this check applies to a PSB too. `psd-read` decodes pixels only with `--png-dir`.
- Commit a PSD only when the person asks for it in the repository. A PSD is a large binary file.
