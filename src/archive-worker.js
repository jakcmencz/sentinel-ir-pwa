import { ArchiveLimitError, describe, readDirectory } from "./archiveReader.js";

// ZIP metadata and bounded nested gzip/USTAR headers. Never extract files to disk, follow links, or
// contact a host. The dedicated worker can be terminated if parsing stalls.
self.fetch = () => Promise.reject(new TypeError("Network disabled in archive inventory"));
for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); }
  catch { /* Older browsers may not expose every API. */ }
}

self.onmessage = async ({ data }) => {
  if (data?.type !== "inventory" || !(data.file instanceof Blob)) return;
  let zip;
  try {
    const directory = await readDirectory(data.file);
    zip = directory.zip;
    const files = directory.files.map(entry=>describe(entry,directory.warnings.get(entry)));
    await zip.close();
    zip = null;
    self.postMessage({ type: "inventory", files, directories: directory.directories, expandedArchives:directory.expandedArchives });
  } catch (error) {
    self.postMessage({ type: "error", message: error instanceof ArchiveLimitError ? error.message
      : "Could not read this ZIP safely. It may be damaged, ambiguous, or unsupported." });
  } finally { await zip?.close().catch(() => undefined); }
};
