import * as esbuild from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "../extension-bidder/dist");

mkdirSync(outDir, { recursive: true });

await esbuild.build({
  bundle: true,
  platform: "browser",
  target: "es2020",
  format: "iife",
  minify: true,
  legalComments: "none",
  logLevel: "info",
  entryPoints: [resolve(root, "src/bidder/background.ts")],
  outfile: resolve(outDir, "background.js"),
});

copyFileSync(resolve(root, "../extension-bidder/manifest.json"), resolve(outDir, "manifest.json"));

const iconSrc = resolve(root, "../extension-bidder/icons");
const iconDest = resolve(outDir, "icons");
mkdirSync(iconDest, { recursive: true });
for (const name of readdirSync(iconSrc)) {
  if (name.endsWith(".png")) copyFileSync(resolve(iconSrc, name), resolve(iconDest, name));
}

const builtHtml = resolve(outDir, "bidder-sidepanel.html");
const sidepanelHtml = resolve(outDir, "sidepanel.html");
if (existsSync(builtHtml)) {
  renameSync(builtHtml, sidepanelHtml);
}
