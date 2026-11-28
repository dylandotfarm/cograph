// Bundle the browser client. The client imports the format modules, so the
// browser and the server draw a frame with the same code.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

mkdirSync("dist/web", { recursive: true });
await build({
  entryPoints: ["src/web/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: true,
  outfile: "dist/web/app.js",
  logLevel: "warning",
});
// The SDK of extension panels: a classic script, so a frame with no origin can load it with no CORS.
await build({
  entryPoints: ["src/extsdk/cograph.ts"],
  bundle: true,
  format: "iife",
  target: "es2022",
  sourcemap: true,
  outfile: "dist/web/ext-sdk/cograph.js",
  logLevel: "warning",
});
// Yjs for the shared documents of panels, as the global Y.
await build({
  entryPoints: ["src/extsdk/yjs.ts"],
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
  outfile: "dist/web/ext-sdk/yjs.js",
  logLevel: "warning",
});
// The host page of one panel, for `cograph ext shot`.
await build({
  entryPoints: ["src/web/exthost.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: true,
  outfile: "dist/web/ext-host.js",
  logLevel: "warning",
});
cpSync("web", "dist/web", { recursive: true });
