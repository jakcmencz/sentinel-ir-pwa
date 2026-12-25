import { build } from "esbuild";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicDir = path.join(root, "public");
const wasmDir = path.join(publicDir, "wasm");
const licensesDir = path.join(publicDir, "licenses");
const irDir = path.dirname(require.resolve("sentinel-ir/package.json"));
const webTreeSitterEntry = require.resolve("web-tree-sitter", { paths: [irDir] });
const webTreeSitterDir = path.dirname(webTreeSitterEntry);
const version = require("sentinel-ir/package.json").version;

await mkdir(wasmDir, { recursive: true });
await mkdir(licensesDir, { recursive: true });

await build({
  entryPoints: [path.join(root, "src", "worker.js"), path.join(root, "src", "archive-analysis-worker.js")],
  outdir: publicDir,
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
  target: ["es2022"],
  logLevel: "warning",
  alias: {
    path: path.join(root, "scripts", "shims", "path.cjs"),
    fs: path.join(root, "scripts", "shims", "empty.cjs"),
    "fs/promises": path.join(root, "scripts", "shims", "empty.cjs"),
    module: path.join(root, "scripts", "shims", "empty.cjs")
  },
  define: {
    __dirname: JSON.stringify("."),
    SENTINEL_IR_VERSION: JSON.stringify(version)
  }
});

// A separate bounded archive inventory worker reads ZIP metadata and nested TAR headers.
await build({
  entryPoints: [path.join(root, "src", "archive-worker.js")],
  outfile: path.join(publicDir, "archive-worker.js"),
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
  target: ["es2022"],
  logLevel: "warning"
});

// Keep the tree-sitter runtime and all five grammars at stable same-origin URLs.
await cp(path.join(webTreeSitterDir, "tree-sitter.wasm"), path.join(publicDir, "tree-sitter.wasm"));
const grammars = [
  "tree-sitter-javascript.wasm",
  "tree-sitter-typescript.wasm",
  "tree-sitter-tsx.wasm",
  "tree-sitter-python.wasm",
  "tree-sitter-rust.wasm"
];
for (const grammar of grammars) {
  await cp(path.join(irDir, "wasm", grammar), path.join(wasmDir, grammar));
}

const licenseFiles = {
  "sentinel-ir-LICENSE.txt": path.join(irDir, "LICENSE"),
  "sentinel-ir-NOTICE.txt": path.join(irDir, "NOTICE"),
  "tree-sitter-typescript-LICENSE.txt": path.join(irDir, "wasm", "LICENSE-tree-sitter-typescript"),
  "tree-sitter-python-LICENSE.txt": path.join(irDir, "wasm", "LICENSE-tree-sitter-python"),
  "tree-sitter-rust-LICENSE.txt": path.join(irDir, "wasm", "LICENSE-tree-sitter-rust"),
  "tree-sitter-javascript-LICENSE.txt": path.join(root, "third-party", "tree-sitter-javascript-LICENSE.txt"),
  "web-tree-sitter-LICENSE.txt": path.join(webTreeSitterDir, "LICENSE"),
  "workbox-LICENSE.txt": path.join(root, "third-party", "workbox-LICENSE.txt"),
  "zlib-streams-ts-LICENSE.txt": path.join(root, "third-party", "zlib-streams-ts-LICENSE.txt"),
  "zip-js-LICENSE.txt": path.join(root, "node_modules", "@zip.js", "zip.js", "LICENSE"),
  "sentinel-ir-pwa-LICENSE.txt": path.join(root, "LICENSE")
};
for (const [name, source] of Object.entries(licenseFiles)) {
  await cp(source, path.join(licensesDir, name));
}

console.log("Prepared browser worker with sentinel-ir " + version + " and 5 WebAssembly grammars.");

await writeFile(path.join(licensesDir, "index.html"), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sentinel-IR third-party notices</title>
<style>body{max-width:760px;margin:3rem auto;padding:0 1rem;font:16px/1.6 system-ui;background:#0b1117;color:#e8f0f3}a{color:#72f3cc}li{margin:.5rem 0}</style>
<h1>Third-party notices</h1>
<p>Licenses for the browser app and the parser components bundled with it.</p>
<ul>
<li><a href="sentinel-ir-LICENSE.txt">Sentinel-IR license</a></li>
<li><a href="sentinel-ir-NOTICE.txt">Sentinel-IR notice</a></li>
<li><a href="web-tree-sitter-LICENSE.txt">web-tree-sitter license</a></li>
<li><a href="tree-sitter-typescript-LICENSE.txt">tree-sitter-typescript license</a></li>
<li><a href="tree-sitter-python-LICENSE.txt">tree-sitter-python license</a></li>
<li><a href="tree-sitter-rust-LICENSE.txt">tree-sitter-rust license</a></li>
<li><a href="tree-sitter-javascript-LICENSE.txt">tree-sitter-javascript license</a></li>
<li><a href="workbox-LICENSE.txt">Workbox license</a></li>
<li><a href="zip-js-LICENSE.txt">zip.js license</a></li>
<li><a href="zlib-streams-ts-LICENSE.txt">zlib-streams-ts / zlib fallback license</a></li>
<li><a href="sentinel-ir-pwa-LICENSE.txt">Sentinel-IR PWA license</a></li>
</ul></html>`);
