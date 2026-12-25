import { compareArchives } from "./archiveCompare.js";

// No parser, dependencies to download, network calls or code execution.
// A dedicated worker bounds time and allows cancellation without affecting
// the existing source editor or project analysis workers.
self.fetch = () => Promise.reject(new TypeError("Network disabled in ZIP comparison"));
for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); } catch {}
}
self.importScripts = () => { throw new Error("importScripts is disabled"); };
let running = false;
self.onmessage = async ({ data }) => {
  if (running || data?.type !== "compare" || !(data.before instanceof Blob) || !(data.after instanceof Blob)) return;
  running = true;
  try { await compareArchives(data.before, data.after, message => self.postMessage(message)); }
  finally { running = false; }
};
