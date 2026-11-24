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
cpSync("web", "dist/web", { recursive: true });
