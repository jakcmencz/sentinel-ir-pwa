import { BlobReader, ZipReader } from "@zip.js/zip.js/lib/zip-core-custom.js";

export const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
export const MAX_ENTRIES = 1000;
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
import { archiveKind } from "./archiveKinds.js";
import { reviewArchiveText } from "./archiveTextReview.js";

// Invisible controls must not disappear in a file list or agent report.
// Ordinary non-ASCII letters and combining accents remain supported.
const HIDDEN_PATH = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;
const HIDDEN_PATH_ALL = new RegExp(HIDDEN_PATH.source,"gu");
export function displayArchiveName(name,max=512) {
  return name.replace(HIDDEN_PATH_ALL,"\uFFFD").slice(0,max);
}

export class ArchiveLimitError extends Error {}

// zip.js provides both the displayed filename and the original metadata.
// A forgiving UTF-8 decoder can silently replace malformed bytes with U+FFFD,
// changing path identity. Inspect the exact bytes that determined the name.
// Legacy CP437 names remain valid, and a genuine U+FFFD character is allowed.
function invalidFilenameEncoding(entry) {
  const unicodePath = entry.extraFieldUnicodePath;
  const bytes = unicodePath?.valid ? unicodePath.data?.subarray(5)
    : entry.filenameUTF8 ? entry.rawFilename : undefined;
  if (!bytes) return false;
  try { new TextDecoder("utf-8", {fatal:true}).decode(bytes); return false; }
  catch { return true; }
}

export function classify(entry) {
  const name = entry.filename;
  const path = name.replace(/\\/g, "/");
  const mode = entry.unixMode === undefined ? 0 : entry.unixMode & 0o170000;
  if (invalidFilenameEncoding(entry) || name.length > 512 || HIDDEN_PATH.test(name)
      || path.startsWith("/") || /^[a-z]:/i.test(path)
      || path.split("/").some(part => part === "." || part === "..")) return "Unsafe path";
  if (entry.symlink || (mode !== 0 && mode !== (entry.directory ? 0o040000 : 0o100000))) return "Link or special file";
  if (entry.encrypted) return "Encrypted";
  if (entry.directory) return entry.uncompressedSize === 0 ? "Directory" : "Directory with data";
  if (!archiveKind(name)) return "Unsupported type";
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || entry.uncompressedSize > MAX_SOURCE_BYTES) return "Too large";
  if (entry.uncompressedSize === 0) return "Empty";
  if (![0, 8].includes(entry.compressionMethod)) return "Unsupported compression";
  return "Candidate";
}

export function describe(entry, warnings) {
  return {
    name: displayArchiveName(entry.filename),
    size: Number.isSafeInteger(entry.uncompressedSize) && entry.uncompressedSize >= 0 ? entry.uncompressedSize : null,
    status: classify(entry),
    kind: archiveKind(entry.filename),
    ...(Array.isArray(warnings) && warnings.length ? {pathWarnings:warnings} : {})
  };
}

// A ZIP has no single extraction target filesystem. Case, Unicode and
// separator aliases can be valid on one system and collide on another. Keep
// both entries and warn, without interpreting a path as a command or writing
// anything to disk. Paths longer than the display limit are already blocked.
function pathReview(entries) {
  const warnings = new Map(), aliases = new Map();
  const add = (entry,kind) => {
    const list=warnings.get(entry)||[];
    if(!list.includes(kind))list.push(kind);
    warnings.set(entry,list);
  };
  const keyFor = name => name.replace(/\\/g,"/").normalize("NFC").toLowerCase()
    .split("/").filter(Boolean).map(part=>part.replace(/[. ]+$/g,"")).join("/");
  for(const entry of entries){
    const name=entry.filename;
    if(invalidFilenameEncoding(entry)) add(entry,"path_invalid_encoding");
    if(name.length>512)continue;
    const rawPath=name.replace(/\\/g,"/");
    if (reviewArchiveText(rawPath.replace(/[\/._-]+/g," ")).promptCount)
      add(entry,"path_instruction_like");
    if (rawPath.split("/").some(part=>/[<>:"|?*]|[. ]$/u.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
      add(entry,"path_windows_compatibility");
    const key=keyFor(name);
    if(!key)continue;
    const group=aliases.get(key)||[];
    group.push(entry);aliases.set(key,group);
  }
  for(const [key,group] of aliases){
    if(group.length>1)for(const entry of group)add(entry,"path_alias");
    // A non-directory occupying a parent path can conflict with descendants.
    const parts=key.split("/");
    let prefix="";
    for(let i=0;i<parts.length-1;i++){
      prefix += (prefix ? "/" : "") + parts[i];
      const parents=aliases.get(prefix)?.filter(entry=>classify(entry)!=="Directory");
      if(!parents?.length)continue;
      for(const entry of [...parents,...group])add(entry,"path_parent_conflict");
    }
  }
  return warnings;
}

// zip.js 2.28.2 can recover a ZIP64 locator with a forward, impossible
// record offset even in strict mode by searching before the locator. We do
// not reimplement EOCD discovery: a successful strict read identifies the
// actual comment and forbids appended bytes. This check is deliberately
// limited to an offset that cannot fit a minimum ZIP64 record *before* its
// locator. It does not change policy for backward offsets, ZIP64 extensions,
// or prepended-data adjustments handled by zip.js.
async function rejectImpossibleZip64Locator(file, zip) {
  const end = file.size - (zip.comment?.length || 0) - 22;
  if (end < 20) return;
  const bytes = new DataView(await file.slice(end - 20, end + 22).arrayBuffer());
  if (bytes.getUint32(20,true) !== 0x06054b50) return;
  const requiresZip64 = bytes.getUint16(26,true) === 0xffff
    || bytes.getUint16(30,true) === 0xffff
    || bytes.getUint32(32,true) === 0xffffffff
    || bytes.getUint32(36,true) === 0xffffffff;
  if (!requiresZip64 || bytes.getUint32(0,true) !== 0x07064b50) return;
  const locator = end - 20;
  if (bytes.getBigUint64(8,true) + 56n > BigInt(locator))
    throw new ArchiveLimitError("ZIP64 locator points outside the possible record range; ZIP was not analyzed.");
}

export async function readDirectory(file) {
  if (file.size > MAX_ARCHIVE_BYTES) throw new ArchiveLimitError("ZIP exceeds the 16 MiB inventory limit.");
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false, checkAmbiguity: true });
  try {
    const all = [];
    for await (const entry of zip.getEntriesGenerator()) {
      if (all.length >= MAX_ENTRIES) throw new ArchiveLimitError("ZIP contains more than 1,000 entries. Inventory not completed. Create a smaller source-only ZIP (exclude dependencies and build output).");
      all.push(entry);
    }
    await rejectImpossibleZip64Locator(file, zip);
    const warnings=pathReview(all),files=[];
    let directories=0;
    for(const entry of all){
      // A folder marker must not hide a symlink, data or ambiguous name.
      if(classify(entry)==="Directory" && !warnings.has(entry))directories++;
      else files.push(entry);
    }
    return { zip, files, directories, warnings };
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
}
