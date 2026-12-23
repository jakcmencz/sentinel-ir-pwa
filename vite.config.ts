import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig(({ mode }) => ({
  base: mode === "development" ? "/" : "/sentinel-ir-pwa/",
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: [
        "icon.svg",
        "icon-maskable.svg",
        "apple-touch-icon.png",
        "icon-192.png",
        "icon-512.png"
      ],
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
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest,wasm,txt}"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        navigateFallback: "index.html"
      }
    })
  ],
  build: {
    target: "es2022",
    sourcemap: false,
    assetsInlineLimit: 0
  }
}));
