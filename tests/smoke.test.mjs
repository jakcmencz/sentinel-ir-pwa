import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const dist = path.join(process.cwd(), "dist");

test("production build contains the PWA shell, worker and all parser assets", async () => {
  const html = await readFile(path.join(dist, "index.html"), "utf8");
  const manifest = JSON.parse(await readFile(path.join(dist, "manifest.webmanifest"), "utf8"));
  const serviceWorker = await readFile(path.join(dist, "sw.js"), "utf8");

  assert.match(html, /apple-touch-icon\.png/);
  assert.match(html, /rel="manifest"/, "the install manifest must be linked from the page");
  assert.equal(manifest.name, "Sentinel-IR");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some(icon => icon.sizes === "192x192"));
  assert.ok(manifest.icons.some(icon => icon.sizes === "512x512"));

  await stat(path.join(dist, "worker.js"));
  await stat(path.join(dist, "archive-worker.js"));
  assert.ok(serviceWorker.includes("archive-worker.js"), "archive reader must be precached");
  await stat(path.join(dist, "archive-analysis-worker.js"));
  assert.ok(serviceWorker.includes("archive-analysis-worker.js"), "archive analyzer must be precached");
  await stat(path.join(dist, "tree-sitter.wasm"));
  const grammars = [
    "tree-sitter-javascript.wasm",
    "tree-sitter-typescript.wasm",
    "tree-sitter-tsx.wasm",
    "tree-sitter-python.wasm",
    "tree-sitter-rust.wasm"
  ];
  for (const grammar of grammars) {
    await stat(path.join(dist, "wasm", grammar));
    assert.ok(serviceWorker.includes(grammar), grammar + " must be precached");
  }

  const licenses = await readdir(path.join(dist, "licenses"));
  assert.ok(licenses.includes("sentinel-ir-LICENSE.txt"));
  assert.ok(licenses.includes("web-tree-sitter-LICENSE.txt"));
  assert.ok(licenses.includes("tree-sitter-javascript-LICENSE.txt"));
  assert.ok(licenses.includes("workbox-LICENSE.txt"));
  assert.ok(licenses.includes("zip-js-LICENSE.txt"));
  assert.ok(serviceWorker.includes("zip-js-LICENSE.txt"));
  assert.ok(licenses.includes("zlib-streams-ts-LICENSE.txt"));
  assert.ok(serviceWorker.includes("zlib-streams-ts-LICENSE.txt"));
});
