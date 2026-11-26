"""Library functions to make, change and read a .usda stage with usd-core (pxr).

The CLI scripts in this folder call these functions. Each edit function writes
into the root layer of the stage. To keep a file from an app unchanged, open an
override layer that has the file as a sublayer (see make_override_layer).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

from pxr import Gf, Sdf, Usd, UsdGeom

TRANSFORM_KEYS = ("translate", "rotate", "scale")
OP_NAMES = {
    "translate": "xformOp:translate",
    "rotate": "xformOp:rotateXYZ",
    "scale": "xformOp:scale",
}
LENS_KEYS = ("focalLength", "focusDistance", "fStop")


class UsdEditError(Exception):
    """An error in the input that the user can correct."""


# Stage and layers


def make_stage(path: str, up_axis: str = "Y", meters_per_unit: float = 0.01,
               fps: float = 24.0, start: float = 1.0, end: float = 120.0,
               default_prim: str | None = "World") -> Usd.Stage:
    """Make a new stage file with the stage metadata, and save it."""
    stage = Usd.Stage.CreateNew(path)
    set_stage_metadata(stage, up_axis, meters_per_unit, fps, start, end)
    if default_prim:
        prim = UsdGeom.Xform.Define(stage, Sdf.Path("/" + default_prim)).GetPrim()
        stage.SetDefaultPrim(prim)
    stage.GetRootLayer().Save()
    return stage


def set_stage_metadata(stage: Usd.Stage, up_axis: str | None = None,
                       meters_per_unit: float | None = None, fps: float | None = None,
                       start: float | None = None, end: float | None = None) -> None:
    """Set the up axis, the scene unit and the time codes in the root layer."""
    if up_axis is not None:
        if up_axis not in ("Y", "Z"):
            raise UsdEditError(f"the up axis must be Y or Z, not {up_axis!r}")
        UsdGeom.SetStageUpAxis(stage, up_axis)
    if meters_per_unit is not None:
        if meters_per_unit <= 0:
            raise UsdEditError("metersPerUnit must be more than 0")
        UsdGeom.SetStageMetersPerUnit(stage, meters_per_unit)
    if fps is not None:
        stage.SetTimeCodesPerSecond(fps)
        stage.SetFramesPerSecond(fps)
    if start is not None:
        stage.SetStartTimeCode(start)
    if end is not None:
        stage.SetEndTimeCode(end)


def make_override_layer(source: str, path: str) -> Usd.Stage:
    """Make a layer that has the source as its only sublayer, and save it.

    A stage reads the up axis, metersPerUnit and the time codes from its root
    layer only. Thus this function copies them from the source to the new layer.
    """
    src = Sdf.Layer.FindOrOpen(source)
    if src is None:
        raise UsdEditError(f"cannot open the source layer {source}")
    layer = Sdf.Layer.CreateNew(path)
    layer.subLayerPaths.append(_relative(source, path))
    for key in ("upAxis", "metersPerUnit", "timeCodesPerSecond", "framesPerSecond",
                "startTimeCode", "endTimeCode", "defaultPrim"):
        if src.pseudoRoot.HasInfo(key):
            layer.pseudoRoot.SetInfo(key, src.pseudoRoot.GetInfo(key))
    layer.Save()
    return Usd.Stage.Open(layer)


def _relative(source: str, path: str) -> str:
    src = Path(source).resolve()
    base = Path(path).resolve().parent
    try:
        return str(src.relative_to(base))
    except ValueError:
        return str(src)


def open_stage(path: str) -> Usd.Stage:
    stage = Usd.Stage.Open(path)
    if stage is None:
        raise UsdEditError(f"cannot open the stage {path}")
    return stage


def save(stage: Usd.Stage) -> None:
    """Save the root layer only. A sublayer from an app stays unchanged."""
    stage.GetRootLayer().Save()


# Keyframes


def load_keys(path: str) -> list[dict[str, Any]]:
    """Read a JSON keyframe list: [{"time": 1, "translate": [x, y, z], ...}]."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = data.get("keys")
    if not isinstance(data, list):
        raise UsdEditError("the keyframe file must hold a list, or an object with a 'keys' list")
    keys: list[dict[str, Any]] = []
    for i, key in enumerate(data):
        if not isinstance(key, dict) or not isinstance(key.get("time"), (int, float)):
            raise UsdEditError(f"key {i} has no number in 'time'")
        for name in TRANSFORM_KEYS:
            if name in key and not _is_vec3(key[name]):
                raise UsdEditError(f"key {i}: '{name}' must be a list of 3 numbers")
        for name in LENS_KEYS:
            if name in key and not isinstance(key[name], (int, float)):
                raise UsdEditError(f"key {i}: '{name}' must be a number")
        keys.append(key)
    return sorted(keys, key=lambda k: k["time"])


def _is_vec3(value: Any) -> bool:
    return (isinstance(value, list) and len(value) == 3
            and all(isinstance(v, (int, float)) for v in value))


def extend_time_range(stage: Usd.Stage, times: Iterable[float]) -> None:
    """Make the start and end time codes include each time."""
    times = list(times)
    if not times:
        return
    if not stage.HasAuthoredTimeCodeRange():
        stage.SetStartTimeCode(min(times))
        stage.SetEndTimeCode(max(times))
        return
    stage.SetStartTimeCode(min(stage.GetStartTimeCode(), *times))
    stage.SetEndTimeCode(max(stage.GetEndTimeCode(), *times))


def _clear_samples(stage: Usd.Stage, attr: Usd.Attribute) -> bool:
    """Erase the time samples of the attribute in the edit layer.

    Return True when the layer had time samples for the attribute.
    """
    layer = stage.GetEditTarget().GetLayer()
    path = attr.GetPath()
    times = layer.ListTimeSamplesForPath(path)
    for t in times:
        layer.EraseTimeSample(path, t)
    return bool(times)


def _set_static(stage: Usd.Stage, attr: Usd.Attribute, value: Any,
                keys: list[dict[str, Any]], name: str) -> bool:
    """Set the default value of an attribute, and return True when it erased samples.

    In one layer, the time samples win over the default value. Thus a static
    value erases the samples in the edit layer, if no key of this call sets
    the same attribute. A default value in a stronger layer wins over the
    samples in a weaker layer, so the function does not change other layers.
    """
    cleared = False if any(name in k for k in keys) else _clear_samples(stage, attr)
    attr.Set(value)
    return cleared


# Transforms


def define_parents(stage: Usd.Stage, path: Sdf.Path) -> None:
    """Define each missing parent of a path as an Xform."""
    for parent in reversed(path.GetParentPath().GetPrefixes()):
        if not stage.GetPrimAtPath(parent).IsValid():
            UsdGeom.Xform.Define(stage, parent)


def trs_ops(xformable: UsdGeom.Xformable) -> tuple[dict[str, UsdGeom.XformOp], list[str]]:
    """Get translate, rotateXYZ and scale ops, and set the op order to them.

    The function uses an op that exists with the same name. It returns the
    names of the ops that the new order drops (for example xformOp:transform).
    """
    prim = xformable.GetPrim()
    old = [op.GetOpName() for op in xformable.GetOrderedXformOps()]
    ops: dict[str, UsdGeom.XformOp] = {}
    for key, name in OP_NAMES.items():
        attr = prim.GetAttribute(name)
        if attr.IsValid():
            ops[key] = UsdGeom.XformOp(attr)
        elif key == "translate":
            ops[key] = xformable.AddTranslateOp()
        elif key == "rotate":
            ops[key] = xformable.AddRotateXYZOp()
        else:
            ops[key] = xformable.AddScaleOp()
    order = [ops[k] for k in TRANSFORM_KEYS]
    if old != [op.GetOpName() for op in order]:
        xformable.SetXformOpOrder(order)
    dropped = [n for n in old if n not in OP_NAMES.values()]
    return ops, dropped


def set_transform(stage: Usd.Stage, path: str, translate: list[float] | None = None,
                  rotate: list[float] | None = None, scale: list[float] | None = None,
                  keys: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Set static values and time samples on the TRS ops of a prim.

    Rotation is in degrees, in the order X then Y then Z (rotateXYZ).
    """
    prim = stage.GetPrimAtPath(path)
    if not prim.IsValid():
        raise UsdEditError(f"the stage has no prim at {path}")
    xformable = UsdGeom.Xformable(prim)
    if not xformable:
        raise UsdEditError(f"the prim at {path} is a {prim.GetTypeName() or 'typeless prim'}, not an Xformable")
    ops, dropped = trs_ops(xformable)
    keys = keys or []
    static = {"translate": translate, "rotate": rotate, "scale": scale}
    cleared: list[str] = []
    for key, value in static.items():
        attr = ops[key].GetAttr()
        if value is not None:
            if _set_static(stage, attr, Gf.Vec3d(*value), keys, key):
                cleared.append(attr.GetName())
        elif not attr.HasAuthoredValue():
            ops[key].Set(Gf.Vec3d(1, 1, 1) if key == "scale" else Gf.Vec3d(0, 0, 0))
    animated = _write_keys(stage, {k: ops[k].GetAttr() for k in TRANSFORM_KEYS}, keys)
    return {"prim": path, "droppedOps": dropped, "animated": animated, "clearedSamples": cleared}


def _write_keys(stage: Usd.Stage, attrs: dict[str, Usd.Attribute],
                keys: list[dict[str, Any]], scale: dict[str, float] | None = None) -> list[str]:
    animated: list[str] = []
    for name, attr in attrs.items():
        samples = [(k["time"], k[name]) for k in keys if name in k]
        if not samples:
            continue
        _clear_samples(stage, attr)
        factor = (scale or {}).get(name, 1.0)
        for time, value in samples:
            attr.Set(Gf.Vec3d(*value) if isinstance(value, list) else value * factor,
                     Usd.TimeCode(time))
        animated.append(attr.GetName())
    extend_time_range(stage, [k["time"] for k in keys])
    return animated


# Cameras


def lens_unit_factor(stage: Usd.Stage) -> float:
    """Get the number that changes millimetres to the lens unit of the stage.

    UsdGeom.Camera keeps focal length and apertures in tenths of a scene unit.
    With metersPerUnit 0.01 (centimetres), the lens unit is the millimetre.
    """
    return 0.001 / (UsdGeom.GetStageMetersPerUnit(stage) * 0.1)


def set_camera(stage: Usd.Stage, path: str, lens: dict[str, Any],
               keys: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Define or change a camera. Lens lengths are in millimetres.

    The lens dict can hold: focalLength, horizontalAperture, verticalAperture
    (mm), near, far, focusDistance (scene units), fStop, projection,
    translate, rotate, scale.
    """
    sdf_path = Sdf.Path(path)
    prim = stage.GetPrimAtPath(sdf_path)
    if prim.IsValid() and prim.GetTypeName() not in ("Camera", ""):
        raise UsdEditError(f"the prim at {path} is a {prim.GetTypeName()}, not a Camera")
    near, far = lens.get("near"), lens.get("far")
    if near is not None and far is not None and not 0 < near < far:
        raise UsdEditError("the clipping range must have 0 < near < far")
    define_parents(stage, sdf_path)
    cam = UsdGeom.Camera.Define(stage, sdf_path) if not prim.IsValid() or not prim.GetTypeName() \
        else UsdGeom.Camera(prim)
    mm = lens_unit_factor(stage)
    keys = keys or []
    cleared = _set_lens(stage, cam, lens, keys, mm)
    if lens.get("horizontalAperture") is not None:
        cam.CreateHorizontalApertureAttr().Set(lens["horizontalAperture"] * mm)
    if lens.get("verticalAperture") is not None:
        cam.CreateVerticalApertureAttr().Set(lens["verticalAperture"] * mm)
    if lens.get("near") is not None or lens.get("far") is not None:
        old = cam.GetClippingRangeAttr().Get() or Gf.Vec2f(1, 1000000)
        near = lens["near"] if lens.get("near") is not None else old[0]
        far = lens["far"] if lens.get("far") is not None else old[1]
        if not 0 < near < far:
            raise UsdEditError("the clipping range must have 0 < near < far")
        cam.CreateClippingRangeAttr().Set(Gf.Vec2f(near, far))
    if lens.get("projection") is not None:
        cam.CreateProjectionAttr().Set(lens["projection"])
    lens_attrs = {"focalLength": cam.GetFocalLengthAttr(),
                  "focusDistance": cam.GetFocusDistanceAttr(),
                  "fStop": cam.GetFStopAttr()}
    lens_animated = _write_keys(stage, lens_attrs, keys, scale={"focalLength": mm})
    moves = any(lens.get(k) is not None for k in TRANSFORM_KEYS) or \
        any(k in key for key in keys for k in TRANSFORM_KEYS)
    if not moves:
        return {"prim": path, "droppedOps": [], "animated": lens_animated, "clearedSamples": cleared}
    result = set_transform(stage, path, lens.get("translate"), lens.get("rotate"),
                           lens.get("scale"), keys)
    result["animated"] = lens_animated + result["animated"]
    result["clearedSamples"] = cleared + result["clearedSamples"]
    return result


def _set_lens(stage: Usd.Stage, cam: UsdGeom.Camera, lens: dict[str, Any],
              keys: list[dict[str, Any]], mm: float) -> list[str]:
    """Set the static values of the lens keys. Return the attributes that lost their samples."""
    attrs = {"focalLength": (cam.CreateFocalLengthAttr, mm),
             "focusDistance": (cam.CreateFocusDistanceAttr, 1.0),
             "fStop": (cam.CreateFStopAttr, 1.0)}
    cleared: list[str] = []
    for name, (create, factor) in attrs.items():
        if lens.get(name) is not None:
            attr = create()
            if _set_static(stage, attr, lens[name] * factor, keys, name):
                cleared.append(attr.GetName())
    return cleared


# Reading


def _plain(value: Any) -> Any:
    """Change a Gf or Vt value into a JSON value."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Gf.Matrix4d):
        return [[value[r][c] for c in range(4)] for r in range(4)]
    try:
        return [_plain(v) for v in value]
    except TypeError:
        return str(value)


def camera_info(stage: Usd.Stage, cam: UsdGeom.Camera, time: Usd.TimeCode) -> dict[str, Any]:
    mm = lens_unit_factor(stage)
    clip = cam.GetClippingRangeAttr().Get(time)
    world = cam.ComputeLocalToWorldTransform(time)
    return {
        "path": str(cam.GetPath()),
        "projection": cam.GetProjectionAttr().Get(time),
        "focalLengthMm": round(cam.GetFocalLengthAttr().Get(time) / mm, 4),
        "horizontalApertureMm": round(cam.GetHorizontalApertureAttr().Get(time) / mm, 4),
        "verticalApertureMm": round(cam.GetVerticalApertureAttr().Get(time) / mm, 4),
        "clippingRange": [round(v, 6) for v in clip],
        "focusDistance": cam.GetFocusDistanceAttr().Get(time),
        "fStop": cam.GetFStopAttr().Get(time),
        "worldPosition": _plain(world.ExtractTranslation()),
    }


def inspect(stage: Usd.Stage, time: float | None = None, samples: bool = False) -> dict[str, Any]:
    """List the metadata, prims, cameras and animated attributes of a stage."""
    tc = Usd.TimeCode(time) if time is not None else (
        Usd.TimeCode(stage.GetStartTimeCode()) if stage.HasAuthoredTimeCodeRange()
        else Usd.TimeCode.Default())
    prims, cameras, animated = [], [], []
    for prim in stage.Traverse():
        prims.append({"path": str(prim.GetPath()), "type": prim.GetTypeName()})
        if prim.IsA(UsdGeom.Camera):
            cameras.append(camera_info(stage, UsdGeom.Camera(prim), tc))
        for attr in prim.GetAttributes():
            times = attr.GetTimeSamples()
            if not times:
                continue
            entry: dict[str, Any] = {"attribute": str(attr.GetPath()), "count": len(times),
                                     "first": times[0], "last": times[-1]}
            if samples:
                entry["samples"] = [[t, _plain(attr.Get(t))] for t in times]
            animated.append(entry)
    return {
        "rootLayer": stage.GetRootLayer().identifier,
        "layers": [layer.identifier for layer in stage.GetLayerStack(includeSessionLayers=False)],
        "upAxis": UsdGeom.GetStageUpAxis(stage),
        "metersPerUnit": UsdGeom.GetStageMetersPerUnit(stage),
        "timeCodesPerSecond": stage.GetTimeCodesPerSecond(),
        "framesPerSecond": stage.GetFramesPerSecond(),
        "startTimeCode": stage.GetStartTimeCode(),
        "endTimeCode": stage.GetEndTimeCode(),
        "defaultPrim": stage.GetDefaultPrim().GetName() if stage.HasDefaultPrim() else None,
        "time": None if tc.IsDefault() else tc.GetValue(),
        "prims": prims,
        "cameras": cameras,
        "animated": animated,
    }


def define_xform(stage: Usd.Stage, path: str) -> Usd.Prim:
    """Define an Xform prim and its missing parents."""
    sdf_path = Sdf.Path(path)
    define_parents(stage, sdf_path)
    return UsdGeom.Xform.Define(stage, sdf_path).GetPrim()
