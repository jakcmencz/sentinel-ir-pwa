import { readArchiveSource } from "./archiveBatch.js";
import { ArchiveLimitError, describe, readDirectory } from "./archiveReader.js";
import { verifyArchiveIntegrity } from "./archiveIntegrity.js";

// ZIP metadata and bounded nested gzip/USTAR headers. Never extract files to disk, follow links, or
// contact a host. The dedicated worker can be terminated if parsing stalls.
self.fetch = () => Promise.reject(new TypeError("Network disabled in archive inventory"));
for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); }
  catch { /* Older browsers may not expose every API. */ }
}

self.importScripts = () => { throw new Error("importScripts is disabled"); };

self.onmessage = async ({ data }) => {
  if (!["inventory","verify-integrity","read-source"].includes(data?.type) || !(data.file instanceof Blob)) return;
  // Request identity is independent of the ZIP name and entry path.
  const requestId = data.requestId;
  if (data.type === "read-source") {
    try {
      const result = await readArchiveSource(data.file, data.index, data.name);
      self.postMessage({ requestId, type: "source", ...result });
    } catch { self.postMessage({ requestId, type: "source-error" }); }
    return;
  }
  if(data.type==="verify-integrity") {
    try {self.postMessage({type:"integrity",result:await verifyArchiveIntegrity(data.file)});}
    catch {self.postMessage({type:"integrity-error"});}
    return;
  }
  let zip;
  try {
    const directory = await readDirectory(data.file);
    zip = directory.zip;
    const files = directory.files.map(entry=>describe(entry,directory.warnings.get(entry)));
    await zip.close();
    zip = null;
    self.postMessage({ requestId, type: "inventory", files, directories: directory.directories, expandedArchives:directory.expandedArchives });
  } catch (error) {
    self.postMessage({ requestId, type: "error", message: error instanceof ArchiveLimitError ? error.message
      : "Could not read this ZIP safely. It may be damaged, ambiguous, or unsupported." });
  } finally { await zip?.close().catch(() => undefined); }
};
