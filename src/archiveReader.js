import { BlobReader, ZipReader } from "@zip.js/zip.js/lib/zip-core-custom.js";

export const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
export const MAX_ENTRIES = 1000;
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
import { archiveKind } from "./archiveKinds.js";

export class ArchiveLimitError extends Error {}

export function classify(entry) {
  const name = entry.filename;
  const path = name.replace(/\\/g, "/");
  const mode = entry.unixMode === undefined ? 0 : entry.unixMode & 0o170000;
  if (name.length > 512 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
      || path.startsWith("/") || /^[a-z]:/i.test(path)
      || path.split("/").some(part => part === "." || part === "..")) return "Unsafe path";
  if (entry.symlink || (mode !== 0 && mode !== 0o100000)) return "Link or special file";
  if (entry.encrypted) return "Encrypted";
  if (!archiveKind(name)) return "Unsupported type";
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || entry.uncompressedSize > MAX_SOURCE_BYTES) return "Too large";
  if (entry.uncompressedSize === 0) return "Empty";
  if (![0, 8].includes(entry.compressionMethod)) return "Unsupported compression";
  return "Candidate";
}

export function describe(entry) {
  return {
    name: entry.filename.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "\uFFFD").slice(0, 512),
    size: Number.isSafeInteger(entry.uncompressedSize) && entry.uncompressedSize >= 0 ? entry.uncompressedSize : null,
    status: classify(entry),
    kind: archiveKind(entry.filename)
  };
}

export async function readDirectory(file) {
  if (file.size > MAX_ARCHIVE_BYTES) throw new ArchiveLimitError("ZIP exceeds the 16 MiB inventory limit.");
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false, checkAmbiguity: true });
  try {
    const files = [];
    let entries = 0, directories = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      if (++entries > MAX_ENTRIES) throw new ArchiveLimitError("ZIP contains more than 1,000 entries. Inventory not completed. Create a smaller source-only ZIP (exclude dependencies and build output).");
      if (entry.directory) { directories++; continue; }
      files.push(entry);
    }
    return { zip, files, directories };
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
}
