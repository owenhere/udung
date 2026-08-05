import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Side panel + options only. background.js and content.js are built via esbuild (see scripts/). */
export default defineConfig({
  root: __dirname,
  publicDir: "public",
  // Relative asset URLs work in chrome-extension:// pages; absolute /assets breaks.
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // modulepreload causes "cross-world extension resource mismatch" in MV3 pages.
    modulePreload: false,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, "sidepanel.html"),
        options: resolve(__dirname, "options.html"),
        chatgpt: resolve(__dirname, "chatgpt.html"),
      },
      output: {
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name].[ext]",
      },
    },
  },
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
});
