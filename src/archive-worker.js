import { BlobReader, ZipReader } from "@zip.js/zip.js/lib/zip-core-custom.js";

// Metadata only. Never open entry contents, extract files, follow links, or
// contact a host. The dedicated worker can be terminated if parsing stalls.
self.fetch = () => Promise.reject(new TypeError("Network disabled in archive inventory"));
for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); }
  catch { /* Older browsers may not expose every API. */ }
}

const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const supported = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py|pyi|rs)$/i;

function classify(entry) {
  const name = entry.filename;
  const path = name.replace(/\\/g, "/");
  const mode = entry.unixMode === undefined ? 0 : entry.unixMode & 0o170000;
  if (name.length > 512 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
      || path.startsWith("/") || /^[a-z]:/i.test(path)
      || path.split("/").some(part => part === "." || part === "..")) return "Unsafe path";
  if (entry.symlink || (mode !== 0 && mode !== 0o100000)) return "Link or special file";
  if (entry.encrypted) return "Encrypted";
  if (!supported.test(name)) return "Unsupported type";
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || entry.uncompressedSize > MAX_SOURCE_BYTES) return "Too large";
  if (entry.uncompressedSize === 0) return "Empty";
  if (![0, 8].includes(entry.compressionMethod)) return "Unsupported compression";
  return "Candidate";
}

self.onmessage = async ({ data }) => {
  if (data?.type !== "inventory" || !(data.file instanceof Blob)) return;
  if (data.file.size > MAX_ARCHIVE_BYTES) {
    self.postMessage({ type: "error", message: "ZIP exceeds the 16 MiB inventory limit." });
    return;
  }
  let zip;
  try {
    zip = new ZipReader(new BlobReader(data.file), { useWebWorkers: false, checkAmbiguity: true });
    const files = [];
    let entries = 0, directories = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      if (++entries > MAX_ENTRIES) {
        self.postMessage({ type: "error", message: "ZIP contains more than 1,000 entries. Inventory not completed." });
        return;
      }
      if (entry.directory) { directories++; continue; }
      // Display only; never use an entry name as a disk path or HTML.
      const displayName = entry.filename.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "\uFFFD").slice(0, 512);
      files.push({ name: displayName, size: Number.isSafeInteger(entry.uncompressedSize) && entry.uncompressedSize >= 0 ? entry.uncompressedSize : null, status: classify(entry) });
    }
    await zip.close();
    zip = null;
    self.postMessage({ type: "inventory", files, directories });
  } catch {
    // Parser error text may include untrusted names, so keep the message generic.
    self.postMessage({ type: "error", message: "Could not read this ZIP safely. It may be damaged, ambiguous, or unsupported." });
  } finally { await zip?.close().catch(() => undefined); }
};
