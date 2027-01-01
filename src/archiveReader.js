import { BlobReader, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js/lib/zip-core-custom.js";
import { configure } from "@zip.js/zip.js/lib/zip-core-native.js";
import { expandGzip, parseUstar } from "./nestedTar.js";
import { windowsReservedName } from "./windowsPath.js";

configure({ useWebWorkers: false, workerURI: null, wasmURI: null });

export const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_BUFFERED_ZIP_BYTES = 2 * 1024 * 1024;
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
export class ArchiveOutputLimitError extends Error {}

// zip.js provides both the displayed filename and the original metadata.
// A forgiving UTF-8 decoder can silently replace malformed bytes with U+FFFD,
// changing path identity. Inspect the exact bytes that determined the name.
// Legacy CP437 names remain valid, and a genuine U+FFFD character is allowed.
function invalidFilenameEncoding(entry) {
  if (entry.invalidEncoding) return true;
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
  if (entry.unsafe || invalidFilenameEncoding(entry) || name.length > 512 || HIDDEN_PATH.test(name)
      || path.startsWith("/") || /^[a-z]:/i.test(path)
      || path.split("/").some(part => part === "." || part === "..")) return "Unsafe path";
  if (entry.symlink || (mode !== 0 && mode !== (entry.directory ? 0o040000 : 0o100000))) return "Link or special file";
  if (entry.encrypted) return "Encrypted";
  if (entry.directory) return entry.uncompressedSize === 0 ? "Directory" : "Directory with data";
  if (entry.nestedStatus) return entry.nestedStatus;
  const tgz = /\.(?:tgz|tar\.gz)$/i.test(name);
  if (tgz && entry.nestedChild) return "Nested archive not expanded";
  if (!archiveKind(name) && !tgz) return "Unsupported type";
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || entry.uncompressedSize > MAX_SOURCE_BYTES) return "Too large";
  if (entry.uncompressedSize === 0) return "Empty";
  if (![0, 8].includes(entry.compressionMethod)) return "Unsupported compression";
  return tgz ? "Nested TGZ" : "Candidate";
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
export function pathReview(entries) {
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
    if (rawPath.split("/").some(part=>/[<>:"|?*]|[. ]$/u.test(part)||windowsReservedName(part)))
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
// actual comment and forbids appended bytes. In addition to impossible
// offsets, reject contradictory entry counts for a known single volume.
// Leave backward-offset, extensible-record and prepended-data handling to
// zip.js; only inspect counts in the declared record if its signature matches.
async function validateEndRecord(file, zip, buffer) {
  // Reuse the batch's existing snapshot. Other paths still read only ranges.
  const view = async (offset, length) => buffer
    ? new DataView(buffer, offset, length)
    : new DataView(await file.slice(offset, offset + length).arrayBuffer());
  const end = file.size - (zip.comment?.length || 0) - 22;
  if (end < 0) return;
  const record = await view(end, 22);
  if (record.getUint32(0,true) !== 0x06054b50) return;
  // A Blob is a single-volume archive. In APPNOTE sections 4.4.21/22
  // the per-disk and overall entry counts must therefore agree whenever
  // both fields hold real (non-ZIP64 sentinel) counts.
  const entriesHere = record.getUint16(8,true), entriesTotal = record.getUint16(10,true);
  const mismatch = () => { throw new ArchiveLimitError("ZIP central directory entry counts disagree; ZIP was not analyzed."); };
  if (record.getUint16(4,true) === 0 && record.getUint16(6,true) === 0
      && entriesHere !== 0xffff && entriesTotal !== 0xffff && entriesHere !== entriesTotal) mismatch();
  const requiresZip64 = record.getUint16(4,true) === 0xffff
    || record.getUint16(6,true) === 0xffff || entriesHere === 0xffff || entriesTotal === 0xffff
    || record.getUint32(12,true) === 0xffffffff || record.getUint32(16,true) === 0xffffffff;
  if (!requiresZip64) return;
  if (end < 20) { if (entriesHere === 0xffff && entriesTotal !== 0xffff) mismatch(); return; }
  const locator = end - 20;
  const bytes = await view(locator, 20);
  if (bytes.getUint32(0,true) !== 0x07064b50) {
    if (entriesHere === 0xffff && entriesTotal !== 0xffff) mismatch();
    return;
  }
  const offset = bytes.getBigUint64(8,true);
  if (offset + 56n > BigInt(locator))
    throw new ArchiveLimitError("ZIP64 locator points outside the possible record range; ZIP was not analyzed.");
  // Validate the declared ZIP64 record when the locator identifies it.
  // Leave the dependency's existing prepended/variable-record handling
  // alone if this is not the actual signature.
  const wide = await view(Number(offset), 56);
  if (wide.getUint32(0,true) === 0x06064b50 &&
      wide.getUint32(16,true) === 0 && wide.getUint32(20,true) === 0) {
    const wideHere = wide.getBigUint64(24,true), wideTotal = wide.getBigUint64(32,true);
    if (wideHere !== wideTotal || (entriesHere !== 0xffff && BigInt(entriesHere) !== wideHere)) mismatch();
  }
}

// Shared by inventory, batch and preview. The exact same leaf ordering is
// used in all three workers. Native gzip is required only for nested TGZ;
// the ordinary ZIP paths and their fallback decoder remain independent.
async function nestedBytes(entry,budget) {
  const chunks=[];let size=0;
  await entry.getData(new WritableStream({write(chunk){
    size+=chunk.byteLength;budget.bytes+=chunk.byteLength;
    if(size>MAX_SOURCE_BYTES || budget.bytes>MAX_ARCHIVE_BYTES)throw new Error("Nested byte limit");
    chunks.push(chunk.slice());
  }}), {useWebWorkers:false,useCompressionStream:true,checkCrc32:true,checkAmbiguity:true,checkLocalDirectory:true,checkOverlappingEntry:true});
  if(size!==entry.uncompressedSize)throw new Error("Incorrect nested output length");
  const result=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.byteLength;}
  return result;
}
async function expandNested(all) {
  const warnings=pathReview(all),files=[],budget={bytes:0},checksumScopes=[{name:"",entries:all}];
  let used=all.length,expandedArchives=0,nestedAttempts=0;
  for(const entry of all){
    if(classify(entry)!=="Nested TGZ"){files.push(entry);continue;}
    // Count the outer container in the global entry cap, but not in content
    // coverage after expansion. Report a blocked row on any failed attempt.
    if(warnings.has(entry)||nestedAttempts>=16||budget.bytes>=MAX_ARCHIVE_BYTES){
      files.push(Object.assign(entry,{nestedStatus:"Nested archive not expanded"}));continue;
    }
    nestedAttempts++;
    try {
      const gzip=await nestedBytes(entry,budget);
      const tar=await expandGzip(gzip,budget,MAX_ARCHIVE_BYTES);
      const inner=parseUstar(tar,MAX_ENTRIES-used);
      if(!inner.length){files.push(Object.assign(entry,{nestedStatus:"Empty nested archive"}));continue;}
      used+=inner.length;expandedArchives++;
      const members=[];
      for(const row of inner){
        const child={filename:entry.filename+"!/"+row.name,directory:row.directory,
          symlink:!row.regular&&!row.directory,compressionMethod:0,uncompressedSize:row.size,
          unsafe:row.unsafe,invalidEncoding:row.invalidEncoding,nestedChild:true,
          getData:async sink=>{
            const writer=sink.getWriter();
            try {await writer.write(row.data);await writer.close();}
            finally {writer.releaseLock();}
          }};
        files.push(child);
        members.push({...child,filename:row.name});
      }
      checksumScopes.push({name:entry.filename,entries:members});
    } catch {files.push(Object.assign(entry,{nestedStatus:"Nested archive not expanded"}));}
  }
  return {files,expandedArchives,checksumScopes};
}

export async function readDirectory(file, options = {}) {
  if (file.size > MAX_ARCHIVE_BYTES) throw new ArchiveLimitError("ZIP exceeds the 16 MiB inventory limit.");
  // A batch can read hundreds of small ranges. Avoid creating a Blob stream
  // per entry for small archives. Larger inputs keep the streaming reader.
  const buffer = options.bufferSmallArchive && file.size <= MAX_BUFFERED_ZIP_BYTES
    ? await file.arrayBuffer() : undefined;
  const reader = buffer ? new Uint8ArrayReader(new Uint8Array(buffer)) : new BlobReader(file);
  const zip = new ZipReader(reader, { useWebWorkers: false, checkAmbiguity: true });
  try {
    const all = [];
    for await (const entry of zip.getEntriesGenerator()) {
      if (all.length >= MAX_ENTRIES) throw new ArchiveLimitError("ZIP contains more than 1,000 entries. Inventory not completed. Create a smaller source-only ZIP (exclude dependencies and build output).");
      // A single Blob cannot resolve an entry that declares a different
      // volume, even if its offset happens to point at valid local bytes.
      if (entry.diskNumberStart !== 0) throw new ArchiveLimitError("ZIP entry references another disk; ZIP was not analyzed.");
      all.push(entry);
    }
    await validateEndRecord(file, zip, buffer);
    const expanded=options.expandNestedArchives===false ? {files:all,expandedArchives:0,checksumScopes:[{name:"",entries:all}]} : await expandNested(all);
    const warnings=pathReview(expanded.files),files=[];
    let directories=0;
    for(const entry of expanded.files){
      // A folder marker must not hide a symlink, data or ambiguous name.
      if(classify(entry)==="Directory" && !warnings.has(entry))directories++;
      else files.push(entry);
    }
    return { zip, files, directories, warnings, expandedArchives:expanded.expandedArchives, checksumScopes:expanded.checksumScopes };
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
}

// The checksum/compare workers read exact bytes, without decoding or execution.
// This also permits hashing binary and empty regular files when the integrity
// budget allows it. Count all output including failed extraction.
export async function readArchiveBytes(entry,budget,maxEntryBytes=MAX_SOURCE_BYTES,maxTotalBytes=MAX_ARCHIVE_BYTES) {
  const size=entry.uncompressedSize;
  if (!Number.isSafeInteger(size) || size<0 || size>maxEntryBytes || size>maxTotalBytes-budget.bytes)
    throw new ArchiveOutputLimitError("Declared byte limit");
  let actual=0;
  const chunks=[];
  await entry.getData(new WritableStream({write(chunk){
    actual+=chunk.byteLength;budget.bytes+=chunk.byteLength;
    if(actual>maxEntryBytes || budget.bytes>maxTotalBytes)throw new ArchiveOutputLimitError("Actual byte limit");
    chunks.push(chunk.slice());
  }}), {useWebWorkers:false,useCompressionStream:true,checkCrc32:true,checkAmbiguity:true,checkLocalDirectory:true,checkOverlappingEntry:true});
  if(actual!==size)throw new Error("Incorrect output length");
  const data=new Uint8Array(actual);let offset=0;
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
  return data;
}
