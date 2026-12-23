"use strict";

// Keep the analysis worker on the application's own origin. This is separate
// from the document CSP because dedicated workers do not inherit meta CSP.
const origin = self.location.origin;
const nativeFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const requestUrl = typeof input === "string" || input instanceof URL ? input : input.url;
  const url = new URL(requestUrl, self.location.href);
  if (url.origin !== origin) {
    return Promise.reject(new TypeError("Blocked a cross-origin request from the analysis worker."));
  }
  return nativeFetch(input, { ...init, redirect: "error" });
};

for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try {
    Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false });
  } catch {
    // Older engines may not expose every API.
  }
}
self.importScripts = () => {
  throw new Error("importScripts is disabled in the Sentinel-IR analysis worker.");
};

const ir = require("sentinel-ir");
const supportedLanguages = ["javascript", "typescript", "tsx", "python", "rust"];

self.postMessage({
  type: "worker-started",
  version: typeof SENTINEL_IR_VERSION === "string" ? SENTINEL_IR_VERSION : "unknown"
});

ir.initializeWasm({ languages: ["javascript"] })
  .then(() => self.postMessage({ type: "engine-ready" }))
  .catch(error => self.postMessage({
    type: "engine-error",
    error: error && error.message ? error.message : String(error)
  }));

self.onmessage = async ({ data }) => {
  if (!data || data.type !== "analyze" || typeof data.source !== "string") return;
  try {
    const language = data.options && data.options.language;
    if (language && !supportedLanguages.includes(language)) throw new Error("Unsupported language: " + language);
    const full = await ir.analyzeAsync(data.source, data.options || {});
    self.postMessage({ type: "analysis-result", id: data.id, full, compact: ir.compress(full) });
  } catch (error) {
    self.postMessage({
      type: "analysis-error",
      id: data.id,
      error: error && error.message ? error.message : String(error)
    });
  }
};
