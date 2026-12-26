import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, relative } from "node:path";

// Integrity lets the active worker repair only the exact bytes that belong
// to its own build, rather than accidentally caching a newer deployment.
const outputDirectory = resolve(import.meta.dirname, "dist");

export default defineConfig(({ mode }) => ({
  base: mode === "development" ? "/" : "/sentinel-ir-pwa/",
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.js",
      includeManifestIcons: false,
      manifest: {
        id: "/sentinel-ir-pwa/",
        name: "Sentinel-IR",
        short_name: "Sentinel-IR",
        description: "Local static code analysis in your browser. No source upload. No code execution.",
        start_url: "/sentinel-ir-pwa/",
        scope: "/sentinel-ir-pwa/",
        display: "standalone",
        orientation: "any",
        background_color: "#0b1117",
        theme_color: "#0b1117",
        categories: ["developer", "utilities"],
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "icon-maskable.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" }
        ]
      },
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest,wasm,txt}"],
        globIgnores: ["local-models/**"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        manifestTransforms: [async entries => ({
          manifest: await Promise.all(entries.map(async entry => {
            const file = resolve(outputDirectory, entry.url);
            if (relative(outputDirectory, file).startsWith("..")) {
              throw new Error("Precache asset outside build directory: " + entry.url);
            }
            const bytes = await readFile(file);
            return { ...entry, integrity: "sha384-" + createHash("sha384").update(bytes).digest("base64") };
          })),
          warnings: []
        })]
      }
    })
  ],
  build: {
    target: "es2022",
    sourcemap: false,
    assetsInlineLimit: 0
  }
}));
