import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import test from "node:test";

test("Workbox discovers every core asset and keeps optional AI downloads separate", async () => {
  const dist = join(process.cwd(), "dist");
  const source = await readFile(join(dist, "sw.js"), "utf8");
  // Workbox injects a JSON array. Do not rely on glob traversal order or
  // a particular minified variable name. Never execute the generated worker.
  const lists = source.match(/\[\s*\{[^{}\[\]]*"url"[^{}\[\]]*\}(?:\s*,\s*\{[^{}\[\]]*\})*\s*\]/g) ?? [];
  const entries = lists.map(value => JSON.parse(value))
    .find(list => list.some(entry => entry.url === "index.html"));
  assert.ok(entries, "expected the core precache manifest in dist/sw.js");

  const expected = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter(file => file.isFile())
    .map(file => relative(dist, join(file.parentPath, file.name)).split(sep).join("/"))
    .filter(url => url !== "sw.js" && !url.startsWith("local-models/"))
    .filter(url => /\.(js|css|html|svg|png|webmanifest|wasm|txt)$/.test(url));
  assert.ok(expected.includes("index.html"));
  assert.deepEqual(new Set(entries.map(entry => entry.url)), new Set(expected));

  for (const url of expected) {
    const matches = entries.filter(entry => entry.url === url);
    // The PWA plugin can also append a revision-only webmanifest entry.
    assert.equal(new Set(matches.map(entry => entry.revision)).size, 1, url);
    const bytes = await readFile(join(dist, url));
    const digest = "sha384-" + createHash("sha384").update(bytes).digest("base64");
    assert.deepEqual(new Set(matches.map(entry => entry.integrity).filter(Boolean)), new Set([digest]), url);
  }
});
