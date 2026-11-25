/**
 * The render environment for a still of a board frame on the server.
 */
import { createCanvas } from "@napi-rs/canvas";
import type { RenderEnv } from "../format/render.js";

/** A still has no images: a board frame draws only its layers. */
export const stillEnv: RenderEnv = { createCanvas: (w, h) => createCanvas(w, h), image: () => null };
