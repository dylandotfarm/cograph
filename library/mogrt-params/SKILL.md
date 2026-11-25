---
name: mogrt-params
description: Read the Essential Graphics parameters of a .mogrt (Motion Graphics template) as JSON, extract its After Effects project, and write a nexrender job that renders it with new text, colors, sliders and media. Use when a person gives a .mogrt and wants its controls listed or a filled-in render.
---

# MOGRT parameters and nexrender jobs

A `.mogrt` is a ZIP file. A MOGRT from After Effects holds `definition.json` (the controls of the Essential Graphics panel), `project.aegraphic` (a second ZIP file with the `.aep` and its footage) and `thumb.png`. The scripts use only the Python standard library. Run them from `scripts/`.

```
python3 mogrt_params.py <file.mogrt> [--params-only] [--locale en_US]
python3 mogrt_extract.py <file.mogrt> <folder>
python3 mogrt_job.py <file.mogrt> <values.json> --src <uri> [--output <file>] [-o job.json]
python3 mogrt_job.py <file.mogrt> <values.json> --mode aep --src <aep uri> --map <map.json> [--output <file>]
```

- `mogrt_params.py` prints the template (name, `authorApp`, composition, size, fps, fonts) and one record for each parameter: `name`, `type`, `default`, `id`, `group`. A slider also has `min` and `max`. A dropdown has `options` (the default is a number from 1). A media control has `width` and `height`. A text control has `font`.
- `mogrt_extract.py` writes the `.aep` and its footage into the folder, and prints the path of the `.aep` and the name of the composition.
- `mogrt_job.py` checks each value against its parameter, and writes a nexrender job. `--help` gives the form of each value. `--output` adds the postrender actions `@nexrender/action-encode` (ffmpeg, preset `mp4`) and `@nexrender/action-copy`. `--no-encode` keeps only the copy.

## The two modes of a job

- `mogrt` (the default): `template.src` is the `.mogrt`. The predownload action `@nexrender/action-mogrt` extracts the `.aep` on the worker. It sets each value by its name in the Essential Graphics panel, and renders a new comp `__mogrt__`. A value in a group goes inside an object with the name of the group. A media value becomes a footage asset with a `layerName` of `$ref-<name>`, and the action gives that name to the media layer.
- `aep`: `template.src` is an `.aep` from `mogrt_extract.py`. Each value becomes a nexrender `data` asset (`layerName`, `property`, `value` or `expression`), or an `image`, `video` or `audio` asset. `definition.json` does not hold layer names. Thus the map file gives the layer and the property of each parameter, for example `{"Name": {"layerName": "Name", "property": "Source Text"}}`. Get the names from the person or from a JSX script in After Effects (the `aftereffects-jsx` skill). Use this mode for an expression, or when the worker does not have `@nexrender/action-mogrt`.

## What the format holds

| Type (`clientControls[].type`) | Value in the values file |
| --- | --- |
| text (6), multiline-text (7) | a string, or `{"Text": "...", "Size": 60}` |
| slider (2) | a number from `min` to `max` |
| angle (3) | a number of degrees |
| color (4) | `[r, g, b]` from 0 to 1, or `"#rrggbb"` |
| point (5) | `[x, y]` in comp pixels |
| scale (9) | a number or `[x, y]`, in percent |
| checkbox (1) | `true` or `false` |
| dropdown (13) | an option name, or a number from 1 |
| media (14) | the URI of an image, video or audio file |
| group (10), comment (8) | no value |

The numbers 7 and 8 come from a secondary source. The other numbers come from MOGRTs that After Effects wrote. A type that is not in the table prints as `unknown-<n>`, and the job script refuses a value for it.

## What is not supported

- A Premiere Pro MOGRT (`authorApp` is `ppro`) holds `project.prgraphic`, not an `.aep`. `mogrt_params.py` lists its controls and prints a warning. `mogrt_extract.py` and `mogrt_job.py` refuse it, because nexrender renders only an `.aep`.
- The font, the faux styles and the tracking of a text control. The jobs set only the text and the size.
- Keyframes. A value is constant for the full comp. In aep mode, use an expression to animate a value.
- Responsive design times and the "Ignore" regions of a MOGRT.

## Where the render runs

The scripts run on the server and write JSON only. nexrender renders with `aerender`, so the render needs a macOS or Windows worker with After Effects, a Creative Cloud sign-in, and `nexrender-worker` or `nexrender-cli`. Each font of `fonts` must be on the worker.

## Safety rules

- Give `--src` and each media URI as the worker sees them (`https://`, or `file:///` on a shared drive). The default `file://` URI of the server path does not work on a worker.
- Before you run a job on After Effects 2023 or later, give `--output-module` and `--output-ext`. Without an output module, `aerender` often renders nothing.
- `mogrt_extract.py` refuses a ZIP entry that points outside the folder. Do not extract a MOGRT with another tool that does not check this.
- Do not commit the extracted `.aep` or a render unless the person asks for it.

For a new export of cograph work (Lottie, OTIO, EDL), use `cograph export` (the `nle-interchange` skill), not this skill.
