---
name: usd-edit
description: Make or change a USD stage (.usda) with usd-core — stage units, up axis and frame range, animated cameras, transforms from a JSON keyframe list, and a JSON listing of prims, cameras and animation. Use for a scene file to give to Blender, Cinema 4D, Houdini, Maya or Unreal, or to change a USD file from one of them without a change to the source.
---

# USD stages

The scripts are in `scripts/`. Run them with the Python of the skill (`.venv/bin/python`, with `usd-core` from `requirements.txt`). Each script prints JSON, and returns 1 with `error: ...` on stderr when the input is not correct.

```
usd_stage.py new shot.usda --up-axis Y --meters-per-unit 0.01 --fps 24 --start 1 --end 120
usd_stage.py override from_app.usda edits.usda      a new layer that has from_app.usda as its sublayer
usd_stage.py meta edits.usda --end 240              change the metadata of the root layer
usd_camera.py shot.usda /World/cam --focal-length 35 --h-aperture 36 --v-aperture 24 \
    --near 1 --far 100000 --focus-distance 500 --fstop 2.8 --keys cam.json
usd_xform.py shot.usda /World/logo --define --translate 0,10,0 --rotate 0,45,0 --scale 1,1,1
usd_xform.py edits.usda /root/Logo --keys logo.json
usd_inspect.py edits.usda --time 48 --samples       prims, cameras and animated attributes
```

The keyframe file is a JSON list (or `{"keys": [...]}`). A key has `time` (a time code) and any of `translate`, `rotate`, `scale` (3 numbers each). A camera key can also have `focalLength` (mm), `focusDistance` and `fStop`:

```json
[{"time": 1, "translate": [0, 150, 600], "rotate": [-10, 0, 0], "focalLength": 35},
 {"time": 96, "translate": [200, 150, 600], "rotate": [-10, 20, 0], "focalLength": 50}]
```

- The time is a time code. With `--fps 24`, time code 24 is one second after time code 0.
- The keys extend the start and end time codes of the stage when they go outside the range.
- A second `--keys` on the same attribute in the same layer replaces the old samples.
- A static value (for example `--translate` or `--focal-length`) on an attribute that has time samples in the same layer erases those samples. In one layer, the samples win over a static value, so the static value has no effect without this. The output names the attributes in `clearedSamples`. A static value and a key for the same attribute in one call keep the keys.
- A static value in the override layer wins over the time samples in the sublayer. The sublayer does not change.

## What the scripts write

- Transforms use `xformOp:translate`, `xformOp:rotateXYZ` (degrees, X first, then Y, then Z) and `xformOp:scale`, in that order. When a prim has other ops (for example `xformOp:transform` from Blender, or the pivots of Maya), the new op order drops them. The output names them in `droppedOps`. Tell the person, because the dropped values no longer move the prim.
- A camera edit that has no transform values and no transform keys does not change the ops of the camera.
- Give the focal length and the apertures in millimetres. The USD camera keeps them in tenths of a scene unit. The scripts convert. With `metersPerUnit` 0.01 the two units are the same. With 1 (metres), 35 mm is `focalLength = 0.35`. `usd_inspect.py` shows the values in mm.
- The clipping range and the focus distance are in scene units. An `fStop` of 0 turns depth of field off.
- A USD camera looks down its local -Z axis, with +Y up. In a Z-up stage, rotate the camera 90 degrees on X to make it look along the ground.
- USD holds time samples, not curves. Values between two samples are linear, and each rotation axis is linear on its own. Write 350 then 370 for a turn through 0, not 350 then 10.

## Edit a file from an app

Do not change a file that came from an app. Make an override layer, and give the override layer to each edit script:

1. Run `usd_stage.py override from_app.usda edits.usda`.
2. Run `usd_camera.py` and `usd_xform.py` on `edits.usda`. The edits go into `edits.usda` as `over` specs.
3. Run `usd_inspect.py edits.usda` to read the composed result.

- A stage reads the up axis, `metersPerUnit` and the time codes from its root layer only. `override` copies them from the source.
- Do not change `--fps` on an override layer. When the sublayer has a different `timeCodesPerSecond`, USD scales the time of each sample in the sublayer.
- Give the person both files. The app opens `edits.usda`, and finds the source through the relative path in `subLayers`.

## Units and axes in each app

USD composition does not convert units or axes between layers. Only the importer of an app converts. Write the stage in the units and axis of the app that opens it, or keep the metadata of the source file.

| App | Native axis and unit | Notes |
| --- | --- | --- |
| Blender | Z up, metres | The USD export writes `upAxis = "Z"` and `metersPerUnit = 1` by default. The importer turns a Y-up stage to Z-up, and can scale by `metersPerUnit`. |
| Cinema 4D | Y up, centimetres | Use `metersPerUnit` 0.01. Check the scale option in the USD import dialog. |
| Houdini (Solaris) | Y up, metres | Solaris loads the layer as it is, with no conversion of units or axis. |
| Maya | Y up, centimetres | Use the Maya USD plugin. Check the unit and up-axis options of the import. |
| Unreal Engine | Z up, centimetres | The USD importer and the USD Stage actor convert the axis and the unit. A camera becomes a CineCameraActor. |

The USD default is Y up and `metersPerUnit` 0.01. `usd_stage.py new` uses this default.

## What a round trip loses

USD carries geometry, transforms, cameras, time samples, and `UsdPreviewSurface` materials. A trip through USD loses:

- Materials and shaders other than `UsdPreviewSurface`: Cycles, Redshift, Octane, Arnold and Unreal material graphs. Some apps also read MaterialX.
- Rigs, constraints, expressions, drivers and deformers. An app exports them as baked samples at best (point caches or `UsdSkel` skeletons).
- Animation curves. The export samples them once per frame, so the tangents and the keys are lost.
- Procedural systems: Geometry Nodes, MoGraph, Houdini networks, Unreal Blueprints. Only their baked result can go into USD.
- Some camera settings: the sensor fit, a lens shift in pixels, and the render settings of the app.

Tell the person what the file cannot hold before the work starts.

## Safety

- Use `--force` on `usd_stage.py new` or `override` only when the person wants the old file replaced. Without it, the script stops when the file exists.
- Save edits only in the root layer. The scripts do this. Do not call `stage.Save()` in new code, because it saves each changed layer.
- Commit a `.usda` only when the person asks for it in the repository.
