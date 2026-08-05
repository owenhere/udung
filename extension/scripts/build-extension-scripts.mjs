/**
 * Bundle MV3 background + content as self-contained IIFE scripts.
 * Vite multi-entry code-splitting produces shared chunks with colliding minified
 * names; concatenating them causes "Identifier already declared" (SW status 15).
 */
import * as esbuild from "esbuild";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const shared = {
  bundle: true,
  platform: "browser",
  target: "es2020",
  format: "iife",
  minify: true,
  legalComments: "none",
  logLevel: "info",
};

await esbuild.build({
  ...shared,
  entryPoints: [resolve(root, "src/background.ts")],
  outfile: resolve(root, "dist/background.js"),
});

await esbuild.build({
  ...shared,
  entryPoints: [resolve(root, "src/content.ts")],
  outfile: resolve(root, "dist/content.js"),
});
