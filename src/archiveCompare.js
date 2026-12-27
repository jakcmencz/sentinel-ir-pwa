import { lineDiff } from "./archiveLineDiff.js";
import { ArchiveLimitError, classify, displayArchiveName, MAX_ARCHIVE_BYTES, MAX_SOURCE_BYTES,
  readArchiveBytes, readDirectory } from "./archiveReader.js";

// Comparison deliberately works on *outer* regular ZIP entry contents. It does
// not compare executable permissions, timestamps or the inside of a container.
// A separately checked nested archive is still just a byte sequence here.
const DEFAULT_LIMITS = Object.freeze({ maxEntryBytes: MAX_SOURCE_BYTES, maxTotalBytes: MAX_ARCHIVE_BYTES,
  maxElapsedMs: 90_000 });

// Group possible aliases conservatively across the archives. Do not equate
// distinct spellings: a case or Unicode change can mean a different file on
// one filesystem. Raw names remain local and may contain untrusted text.
function aliasKey(name) {
  return name.replace(/\\/g, "/").normalize("NFC").toLowerCase().split("/")
    .filter(Boolean).map(part => part.replace(/[. ]+$/g, "")).join("/");
}
function wrapper(directory) {
  const name = directory.files[0]?.filename || "";
  const root = name.slice(0, name.indexOf("/") + 1);
  if (!root || root === "/" || root === "./" || root === "../" || root.includes("\\") ||
      displayArchiveName(root) !== root) return "";
  return directory.files.every(entry => entry.filename.startsWith(root) && entry.filename.length > root.length) ? root : "";
}
function groupsFor(directory, prefix) {
  const groups = new Map();
  for (const entry of directory.files) {
    const key = aliasKey(entry.filename.slice(prefix.length));
    const group = groups.get(key) || [];
    group.push(entry);
    groups.set(key, group);
  }
  return groups;
}
function metadata(entries) {
  return entries.map(entry => ({ name: displayArchiveName(entry.filename),
    size: Number.isSafeInteger(entry.uncompressedSize) && entry.uncompressedSize >= 0 ? entry.uncompressedSize : null }));
}
function blocked(entry, warnings, limits, budget) {
  if ((warnings || []).some(warning => warning !== "path_instruction_like") || entry.filename.includes("\\")
      || entry.filename.split("/").some(part => !part)) return "Ambiguous or incompatible path";
  if (["Unsafe path", "Link or special file", "Encrypted", "Directory", "Directory with data"].includes(classify(entry)))
    return "Unsafe, encrypted, link or non-regular entry";
  // Source language support is irrelevant to exact byte comparison. Check raw
  // compression, sizes and other constraints even for unsupported file types.
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > limits.maxEntryBytes)
    return "Entry size limit";
  if (![0, 8].includes(entry.compressionMethod)) return "Unsupported compression";
  if (budget.bytes > limits.maxTotalBytes || entry.uncompressedSize > limits.maxTotalBytes - budget.bytes)
    return "Decompressed byte budget reached";
  return undefined;
}
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// A whole-directory read must succeed for both inputs before claiming even an
// added or removed file. Entry content must also be readable and CRC-valid;
// do not classify by attacker-controlled metadata such as size or CRC alone.
// Only one pair of byte buffers is retained at a time.
export async function compareArchives(before, after, send, limits = DEFAULT_LIMITS, relative = false) {
  let oldDirectory, newDirectory;
  try {
    oldDirectory = await readDirectory(before, { expandNestedArchives: false });
    newDirectory = await readDirectory(after, { expandNestedArchives: false });
    const older = wrapper(oldDirectory), newer = wrapper(newDirectory);
    const roots = older && newer && older !== newer ? [older, newer] : null;
    const [leftRoot, rightRoot] = relative && roots ? roots : ["", ""];
    const oldGroups = groupsFor(oldDirectory, leftRoot), newGroups = groupsFor(newDirectory, rightRoot);
    const previewBudget = { cells: 4000000, lines: 1500, chars: 131072 };
    const keys = [...new Set([...oldGroups.keys(), ...newGroups.keys()])].sort();
    const oldBudget = { bytes: 0 }, newBudget = { bytes: 0 };
    const rows = [];
    const began = Date.now();
    send({ type: "comparison-start", total: keys.length });
    function result(oldEntries, newEntries, status, reason = undefined) {
      rows.push({ before: metadata(oldEntries), after: metadata(newEntries), status, ...(reason ? { reason } : {}) });
      // Coalesce progress rather than flooding a phone with 2,000 messages.
      if (rows.length % 20 === 0 || rows.length === keys.length)
        send({ type: "comparison-progress", completed: rows.length, total: keys.length });
    }
    for (const key of keys) {
      const a = oldGroups.get(key) || [], b = newGroups.get(key) || [];
      if (!key || a.length > 1 || b.length > 1 || (a.length && b.length && a[0].filename.slice(leftRoot.length) !== b[0].filename.slice(rightRoot.length))) {
        result(a, b, "Unknown", "Duplicate, aliased or differently spelled path"); continue;
      }
      if (Date.now() - began >= limits.maxElapsedMs) {
        result(a, b, "Unknown", "Time budget reached"); continue;
      }
      const oldBlocked = a.length ? blocked(a[0], oldDirectory.warnings.get(a[0]), limits, oldBudget) : undefined;
      const newBlocked = b.length ? blocked(b[0], newDirectory.warnings.get(b[0]), limits, newBudget) : undefined;
      if (oldBlocked || newBlocked) {
        result(a, b, "Unknown", oldBlocked || newBlocked); continue;
      }
      try {
        const left = a.length ? await readArchiveBytes(a[0], oldBudget, limits.maxEntryBytes, limits.maxTotalBytes) : undefined;
        const right = b.length ? await readArchiveBytes(b[0], newBudget, limits.maxEntryBytes, limits.maxTotalBytes) : undefined;
        // Missing paths imply addition/removal only after verifying the bytes
        // of the other member; changed lengths alone are not proof.
        const status = left === undefined ? "Added" : right === undefined ? "Removed" : sameBytes(left, right) ? "Same bytes" : "Changed";
        result(a, b, status);
        if (status === "Changed") {
          // Preview failures must never add a second row or override verified bytes.
          try { rows.at(-1).diff = lineDiff(left, right, previewBudget); } catch {}
        }
      } catch {
        result(a, b, "Unknown", "Unreadable, damaged or output limit exceeded");
      }
    }
    send({ type: "comparison-done", rows, roots, relative: !!leftRoot, beforeFolders: oldDirectory.directories, afterFolders: newDirectory.directories });
  } catch (error) {
    send({ type: "comparison-error", message: (!oldDirectory ? "Older ZIP: " : !newDirectory ? "Newer ZIP: " : "") + (error instanceof ArchiveLimitError ? error.message
      : "Could not read ZIP data safely. No comparison result is available.") });
  } finally {
    await oldDirectory?.zip.close().catch(() => undefined);
    await newDirectory?.zip.close().catch(() => undefined);
  }
}
