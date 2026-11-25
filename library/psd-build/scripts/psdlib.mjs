// Build a layered PSD from a JSON spec, and read a PSD into a layer tree.
//
// The spec and the tree list layers from top to bottom, as the Layers
// panel of Photoshop shows them. ag-psd keeps `children` from bottom to
// top, so this module reverses each list.
//
// This module uses raw pixel data (ag-psd `imageData`) and pngjs. It does
// not use a canvas.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { readPsd, writePsdBuffer, getLayerImageData, initializeCanvas } from "ag-psd";
import pngjs from "pngjs";

const { PNG } = pngjs;

// ag-psd asks for a canvas to make an empty image. Give it plain pixel
// data, so that no canvas package is necessary.
initializeCanvas(
  () => { throw new Error("psd-build uses pixel data, not a canvas"); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
);

export const BLEND_MODES = [
  "pass through", "normal", "dissolve", "darken", "multiply", "color burn", "linear burn",
  "darker color", "lighten", "screen", "color dodge", "linear dodge", "lighter color",
  "overlay", "soft light", "hard light", "vivid light", "linear light", "pin light",
  "hard mix", "difference", "exclusion", "subtract", "divide", "hue", "saturation",
  "color", "luminosity",
];
export const LAYER_TYPES = ["png", "fill", "text", "group"];
export const MAX_SIDE = 30000;

export class SpecError extends Error {}

/** Parse "#rgb", "#rrggbb" or "#rrggbbaa" into [r, g, b, a] (0-255). */
export function parseColor(value, where) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value ?? ""));
  if (!m) throw new SpecError(`${where}: the color "${value}" is not #rgb, #rrggbb or #rrggbbaa`);
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  if (hex.length === 6) hex += "ff";
  return [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** Read a PNG file into 8-bit RGBA pixel data. */
export function readPng(path) {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
}

/** Write 8-bit RGBA pixel data to a PNG buffer. */
export function encodePng(pixels) {
  const png = new PNG({ width: pixels.width, height: pixels.height });
  Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength).copy(png.data);
  return PNG.sync.write(png);
}

function solid(width, height, rgba) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

function checkInt(value, where, field, min = -MAX_SIDE) {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value < min || value > MAX_SIDE) {
    throw new SpecError(`${where}: "${field}" must be an integer from ${min} to ${MAX_SIDE}`);
  }
}

function common(spec, where) {
  if (typeof spec.name !== "string" || !spec.name) throw new SpecError(`${where}: the layer has no "name"`);
  const blend = spec.blend ?? (spec.type === "group" ? "pass through" : "normal");
  if (!BLEND_MODES.includes(blend)) throw new SpecError(`${where}: the blend mode "${blend}" is not known`);
  if (blend === "pass through" && spec.type !== "group") {
    throw new SpecError(`${where}: only a group can use "pass through"`);
  }
  const opacity = spec.opacity ?? 1;
  if (typeof opacity !== "number" || opacity < 0 || opacity > 1) {
    throw new SpecError(`${where}: "opacity" must be a number from 0 to 1`);
  }
  checkInt(spec.x, where, "x");
  checkInt(spec.y, where, "y");
  return { name: spec.name, blendMode: blend, opacity, hidden: spec.visible === false };
}

function pixelsFor(spec, where, ctx) {
  if (spec.type === "fill") {
    const width = spec.width ?? ctx.width, height = spec.height ?? ctx.height;
    checkInt(width, where, "width", 1);
    checkInt(height, where, "height", 1);
    return solid(width, height, parseColor(spec.color, where));
  }
  if (spec.png === undefined) return undefined;
  const path = resolve(ctx.baseDir, spec.png);
  try {
    return readPng(path);
  } catch (err) {
    throw new SpecError(`${where}: cannot read the PNG file ${path}: ${err.message}`);
  }
}

function textData(spec, where) {
  if (typeof spec.text !== "string" || !spec.text) throw new SpecError(`${where}: a text layer needs "text"`);
  const size = spec.size ?? 48;
  const [r, g, b] = parseColor(spec.color ?? "#000000", where);
  const x = spec.x ?? 0;
  const [bx, by] = spec.baseline ?? [x, (spec.y ?? 0) + size];
  return {
    text: spec.text,
    transform: [1, 0, 0, 1, bx, by],
    style: { font: { name: spec.font ?? "ArialMT" }, fontSize: size, fillColor: { r, g, b } },
    paragraphStyle: { justification: spec.align ?? "left" },
  };
}

function buildLayer(spec, where, ctx) {
  if (!LAYER_TYPES.includes(spec.type)) {
    throw new SpecError(`${where}: "type" must be one of ${LAYER_TYPES.join(", ")}`);
  }
  const layer = { ...common(spec, where), left: spec.x ?? 0, top: spec.y ?? 0 };
  if (spec.type === "group") {
    if (!Array.isArray(spec.layers)) throw new SpecError(`${where}: a group needs a "layers" list`);
    layer.opened = spec.opened !== false;
    layer.children = buildChildren(spec.layers, `${where}/${spec.name}`, ctx);
    delete layer.left;
    delete layer.top;
    return layer;
  }
  if (spec.type === "png" && spec.png === undefined) throw new SpecError(`${where}: a png layer needs "png"`);
  const pixels = pixelsFor(spec, where, ctx);
  if (pixels) layer.imageData = pixels;
  if (spec.type === "text") {
    layer.text = textData(spec, where);
    if (!pixels) ctx.warnings.push(`${where}: the text layer "${spec.name}" has no pixels until Photoshop updates it`);
  }
  return layer;
}

function buildChildren(list, where, ctx) {
  const built = list.map((s, i) => buildLayer(s ?? {}, `${where}[${i}]`, ctx));
  return built.reverse();
}

/**
 * Turn a spec object into an ag-psd document.
 * Returns { psd, warnings }. Throws SpecError for a bad spec.
 */
export function specToPsd(spec, baseDir = ".") {
  checkInt(spec.width, "spec", "width", 1);
  checkInt(spec.height, "spec", "height", 1);
  if (spec.width === undefined || spec.height === undefined) throw new SpecError(`spec: "width" and "height" are necessary`);
  if (!Array.isArray(spec.layers) || !spec.layers.length) throw new SpecError(`spec: "layers" must be a list with one or more layers`);
  const ctx = { width: spec.width, height: spec.height, baseDir, warnings: [] };
  const children = buildChildren(spec.layers, "layers", ctx);
  const psd = { width: spec.width, height: spec.height, children };
  if (spec.composite !== false) psd.imageData = composite(psd, ctx.warnings);
  return { psd, warnings: ctx.warnings };
}

function blendInto(dst, layer, alpha) {
  const px = layer.imageData;
  for (let y = 0; y < px.height; y++) {
    const dy = layer.top + y;
    if (dy < 0 || dy >= dst.height) continue;
    for (let x = 0; x < px.width; x++) {
      const dx = layer.left + x;
      if (dx < 0 || dx >= dst.width) continue;
      const s = (y * px.width + x) * 4, d = (dy * dst.width + dx) * 4;
      const sa = (px.data[s + 3] / 255) * alpha, da = dst.data[d + 3] / 255;
      const oa = sa + da * (1 - sa);
      if (oa === 0) continue;
      for (let c = 0; c < 3; c++) {
        dst.data[d + c] = (px.data[s + c] * sa + dst.data[d + c] * da * (1 - sa)) / oa;
      }
      dst.data[d + 3] = oa * 255;
    }
  }
}

function drawList(dst, children, alpha, warnings) {
  for (const layer of children) {
    if (layer.hidden) continue;
    const a = alpha * (layer.opacity ?? 1);
    const plain = layer.blendMode === "normal" || (layer.children && layer.blendMode === "pass through");
    if (!plain) warnings.push(`composite: the layer "${layer.name}" uses "${layer.blendMode}"; the composite draws it as "normal"`);
    if (layer.children) drawList(dst, layer.children, a, warnings);
    else if (layer.imageData) blendInto(dst, layer, a);
  }
}

/**
 * Make the flat image that other programs show (Quick Look, file browsers).
 * It draws each visible layer with "normal" blend and the layer opacity.
 * Photoshop does not use it: Photoshop draws the layers again on open.
 */
export function composite(psd, warnings = []) {
  const dst = { width: psd.width, height: psd.height, data: new Uint8ClampedArray(psd.width * psd.height * 4) };
  drawList(dst, psd.children, 1, warnings);
  return dst;
}

/** Read a spec file and write the PSD buffer. Returns { buffer, warnings }. */
export function buildFromSpecFile(specPath) {
  let spec;
  try {
    spec = JSON.parse(readFileSync(specPath, "utf8"));
  } catch (err) {
    throw new SpecError(`cannot read the spec ${specPath}: ${err.message}`);
  }
  const { psd, warnings } = specToPsd(spec, dirname(resolve(specPath)));
  const buffer = writePsdBuffer(psd, { invalidateTextLayers: true, noBackground: true });
  return { buffer, warnings };
}

function kindOf(layer) {
  if (layer.children) return "group";
  if (layer.text) return "text";
  if (layer.placedLayer) return "smartObject";
  if (layer.adjustment) return "adjustment";
  if (layer.vectorFill || layer.vectorMask) return "shape";
  return "pixel";
}

function describe(layer, path, out) {
  const node = { name: layer.name ?? "", kind: kindOf(layer), path };
  node.visible = !layer.hidden;
  node.opacity = Math.round((layer.opacity ?? 1) * 1000) / 1000;
  node.blend = layer.blendMode ?? "normal";
  if (layer.clipping) node.clipping = true;
  if (node.kind === "group") {
    node.opened = layer.opened !== false;
    node.layers = treeOf(layer.children, `${path}/`, out);
    return node;
  }
  node.left = layer.left ?? 0;
  node.top = layer.top ?? 0;
  node.width = (layer.right ?? 0) - node.left;
  node.height = (layer.bottom ?? 0) - node.top;
  checkLayerSize(layer, node.width, node.height);
  if (layer.text) {
    node.text = layer.text.text;
    node.font = layer.text.style?.font?.name;
    node.size = layer.text.style?.fontSize;
  }
  if (layer.placedLayer) node.placed = layer.placedLayer.id;
  if (layer.rawData && out.layers) out.layers.push({ node, layer });
  return node;
}

function treeOf(children, prefix, out) {
  const list = [...(children ?? [])].reverse();
  const names = new Map();
  return list.map((layer) => {
    const name = layer.name ?? "";
    const n = (names.get(name) ?? 0) + 1;
    names.set(name, n);
    return describe(layer, prefix + (n > 1 ? `${name}#${n}` : name), out);
  });
}

/**
 * Read a PSD buffer into a tree: { width, height, depth, colorMode, layers }.
 * It does not decode pixels. It refuses a document or a layer larger than
 * MAX_SIDE px on a side. With `collect`, it also returns the raw layers
 * so that the caller can decode them one at a time.
 */
export function readTree(buffer, { collect = false } = {}) {
  const psd = readPsd(buffer, { useRawData: true, useRawThumbnail: true, skipCompositeImageData: true });
  if (psd.width > MAX_SIDE || psd.height > MAX_SIDE) throw new Error(`the document is larger than ${MAX_SIDE} px`);
  const out = { layers: collect ? [] : null };
  const tree = {
    width: psd.width,
    height: psd.height,
    depth: psd.bitsPerChannel ?? 8,
    colorMode: psd.colorMode,
    layers: treeOf(psd.children, "", out),
  };
  return collect ? { tree, raw: out.layers } : { tree };
}

// Refuse a layer larger than MAX_SIDE. ag-psd refuses it in a PSD, but a
// PSB can hold a layer of up to 300000 px on a side.
function checkLayerSize(layer, w, h) {
  if (w > MAX_SIDE || h > MAX_SIDE) throw new Error(`the layer "${layer.name}" is larger than ${MAX_SIDE} px`);
}

/** Decode the pixels of one raw layer, after a check of its size. */
export function layerPixels(layer) {
  const w = (layer.right ?? 0) - (layer.left ?? 0), h = (layer.bottom ?? 0) - (layer.top ?? 0);
  if (w <= 0 || h <= 0) return undefined;
  checkLayerSize(layer, w, h);
  return getLayerImageData(layer);
}
