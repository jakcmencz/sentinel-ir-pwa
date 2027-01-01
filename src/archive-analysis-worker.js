import { runArchiveBatch } from "./archiveBatch.js";

// Only the existing same-origin WASM runtime and grammar assets may be fetched.
// Archive contents are never executed or sent as requests.
const base = new URL("./", self.location.href);
const allowed = new Set([
  "tree-sitter.wasm",
  "wasm/tree-sitter-javascript.wasm", "wasm/tree-sitter-typescript.wasm",
  "wasm/tree-sitter-tsx.wasm", "wasm/tree-sitter-python.wasm", "wasm/tree-sitter-rust.wasm"
].map(name => new URL(name, base).href));
const nativeFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const address = typeof input === "string" || input instanceof URL ? input : input.url;
  if (!allowed.has(new URL(address, base).href)) return Promise.reject(new TypeError("Blocked archive worker request"));
  return nativeFetch(input, { ...init, redirect: "error" });
};
for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); } catch {}
}
self.importScripts = () => { throw new Error("importScripts is disabled"); };
const ir = require("sentinel-ir");
let running = false;
self.onmessage = async ({ data }) => {
  if (running || data?.type !== "analyze-archive" || !(data.file instanceof Blob)) return;
  running = true;
  const { file, batchId, completedIndices, remainingDetailBytes } = data;
  try {
    await runArchiveBatch(file, async (source, options) => {
      const full = await ir.analyzeAsync(source, options);
      return { compact: ir.compress(full), signals: full.facts?.riskSignals || [] };
    }, message => self.postMessage({ ...message, batchId }), undefined, { completedIndices, remainingDetailBytes });
  } finally { running = false; }
};
