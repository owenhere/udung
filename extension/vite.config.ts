import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import type { OutputChunk } from "rollup";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** MV3 content scripts must be one self-contained classic script — no top-level import. */
function inlineContentScriptBundle(): Plugin {
  return {
    name: "inline-content-script-bundle",
    generateBundle(_options, bundle) {
      const contentChunk = Object.values(bundle).find(
        (item): item is OutputChunk => item.type === "chunk" && item.fileName === "content.js"
      );
      if (!contentChunk) return;

      const inlineDeps = (chunk: OutputChunk) => {
        for (const depName of [...chunk.imports]) {
          const dep = bundle[depName];
          if (dep?.type !== "chunk") continue;
          inlineDeps(dep);
          chunk.code = `${dep.code}\n${chunk.code}`;
          chunk.imports = chunk.imports.filter((name) => name !== depName);
          // Keep dependency chunks in the bundle because other entries
          // (e.g. background service worker) may still import them.
        }
        // Content scripts run as classic scripts in MV3, so strip ESM syntax.
        chunk.code = chunk.code
          .replace(/import\{[^}]*\}from["'][^"']+["'];?/g, "")
          .replace(/export\{[^}]*\};?/g, "")
          .replace(/(?:^|;)\s*import\s*[\s\S]*?from\s+['"][^'"]+['"];?/g, ";")
          .replace(/(?:^|;)\s*export\s*\{[\s\S]*?\};?/g, ";")
          .replace(/(?:^|;)\s*export\s+default\s+[\s\S]*?;?/g, ";");
      };

      inlineDeps(contentChunk);
    },
  };
}

function isUsedByContentScript(id: string, api: { getModuleInfo: (id: string) => { importers: string[] } | null }): boolean {
  const visited = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const modId = stack.pop()!;
    if (visited.has(modId)) continue;
    visited.add(modId);
    if (modId.includes("content.ts")) return true;
    const info = api.getModuleInfo(modId);
    if (!info) continue;
    for (const importer of info.importers) {
      if (importer.includes("content.ts")) return true;
      stack.push(importer);
    }
  }
  return false;
}

export default defineConfig({
  root: __dirname,
  publicDir: "public",
  plugins: [react(), inlineContentScriptBundle()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, "sidepanel.html"),
        options: resolve(__dirname, "options.html"),
        background: resolve(__dirname, "src/background.ts"),
        content: resolve(__dirname, "src/content.ts"),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "background" || chunk.name === "content" ? "[name].js" : "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name].[ext]",
        manualChunks(id, api) {
          if (isUsedByContentScript(id, api)) return undefined;
          if (
            id.includes("bid-form") ||
            id.includes("bid-navigate") ||
            id.includes("bid-platform") ||
            id.includes("bid-ashby") ||
            id.includes("bid-lever") ||
            id.includes("bid-custom-select") ||
            id.includes("chatgpt-parse")
          ) {
            return undefined;
          }
        },
      },
    },
  },
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
});
