import { ArchiveOutputLimitError, classify, displayArchiveName, MAX_ARCHIVE_BYTES, MAX_SOURCE_BYTES, pathReview, readArchiveBytes, readDirectory } from "./archiveReader.js";

import { windowsReservedName } from "./windowsPath.js";

const MAX_MANIFEST_BYTES=128*1024;
const MAX_MANIFESTS=32;
const MAX_REFERENCES=1000;
const MAX_ELAPSED_MS=60_000;
// Only canonical, literal paths are accepted. No filesystem normalization,
// absolute names, aliases, traversal, escapes or Windows device/ADS names.
export function canonicalChecksumPath(name) {
  return typeof name==="string" && name.length>0 && name.length<=512
    && name===name.normalize("NFC") && !/[\\\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u.test(name)
    && name.split("/").every(part=>part.length>0 && part!=="." && part!==".."
      && !/[<>:"|?*]|[. ]$/u.test(part)
      && !windowsReservedName(part));
}
const isManifest=name=>/(?:^|\/)SHA256SUMS$/i.test(name);

export function parseChecksumManifest(bytes,maxReferences=MAX_REFERENCES) {
  const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  const rows=[];
  for(const line of text.split("\n")) {
    const clean=line.endsWith("\r")?line.slice(0,-1):line;
    if(clean==="")continue;
    const match=/^([0-9a-fA-F]{64}) [ *](.+)$/u.exec(clean);
    if(!match || !canonicalChecksumPath(match[2]))throw new Error("Unsupported or noncanonical checksum record");
    if(rows.length>=maxReferences)throw new ArchiveOutputLimitError("Checksum record limit");
    rows.push({expected:match[1].toLowerCase(),relative:match[2]});
  }
  if(!rows.length)throw new Error("Empty manifest");
  return rows;
}

export async function sha256(bytes) {
  if(!globalThis.crypto?.subtle)throw new Error("WebCrypto unavailable");
  const digest=await globalThis.crypto.subtle.digest("SHA-256",bytes);
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,"0")).join("");
}

const blockingWarnings=new Set(["path_alias","path_parent_conflict","path_invalid_encoding","path_windows_compatibility"]);
function readable(entry,warnings) {
  const kind=classify(entry);
  return canonicalChecksumPath(entry.filename) && !entry.directory
    && !["Unsafe path","Link or special file","Encrypted","Directory with data","Directory"].includes(kind)
    && !warnings?.some(w=>blockingWarnings.has(w))
    && ([0,8].includes(entry.compressionMethod));
}

// Every checksum reference resolves in its own ZIP or expanded USTAR scope.
// A nested TAR name is never concatenated and then looked up against outer ZIP
// names. The local view renders labels, but they are not filesystem paths.
export async function verifyArchiveIntegrity(file, options={}) {
  const limit={maxBytes:MAX_ARCHIVE_BYTES,maxEntryBytes:MAX_SOURCE_BYTES,maxManifests:MAX_MANIFESTS,maxReferences:MAX_REFERENCES,maxElapsedMs:MAX_ELAPSED_MS,...options};
  let zip;
  const result={archiveSha256:null,manifests:[],checks:[],counts:{
    manifests:0,validManifests:0,invalidManifests:0,skippedManifests:0,
    references:0,matched:0,mismatched:0,missingTargets:0,ambiguous:0,unverified:0,
    unlistedFiles:0,scopeFiles:0},publisherVerified:false};
  const started=Date.now(),budget={bytes:0};
  try {
    const directory=await readDirectory(file);zip=directory.zip;
    result.archiveSha256=await sha256(await file.arrayBuffer());
    let attempted=0;
    for(const scope of directory.checksumScopes) {
      const warnings=pathReview(scope.entries);
      const exact=new Map();
      for(const entry of scope.entries) {
        const group=exact.get(entry.filename)||[];
        group.push(entry);exact.set(entry.filename,group);
      }
      const referenced=new Set(),pending=new Map();
      const names=scope.entries.filter(e=>!e.directory && !isManifest(e.filename));
      result.counts.scopeFiles+=names.length;
      const scopeName=displayArchiveName(scope.name);
      for(const manifest of scope.entries.filter(e=>!e.directory&&isManifest(e.filename))) {
        result.counts.manifests++;
        const manifestRow={scope:scopeName,path:displayArchiveName(manifest.filename),status:"invalid"};
        result.manifests.push(manifestRow);
        if(attempted>=limit.maxManifests || Date.now()-started>=limit.maxElapsedMs) {
          manifestRow.status="skipped";result.counts.skippedManifests++;continue;
        }
        attempted++;
        try {
          if(!readable(manifest,warnings.get(manifest)) || exact.get(manifest.filename)?.length!==1)
            throw new Error("Ambiguous or unreadable manifest");
          const bytes=await readArchiveBytes(manifest,budget,Math.min(MAX_MANIFEST_BYTES,limit.maxEntryBytes),limit.maxBytes);
          const refs=parseChecksumManifest(bytes,limit.maxReferences-result.counts.references);
          // A manifest lives relative to its containing directory.
          const prefix=manifest.filename.slice(0,manifest.filename.lastIndexOf("/")+1);
          if(refs.some(ref=>!canonicalChecksumPath(prefix+ref.relative)))throw new Error("Noncanonical target");
          manifestRow.status="valid";result.counts.validManifests++;
          for(const ref of refs) {
            const full=prefix+ref.relative;
            const row={scope:scopeName,manifest:manifestRow.path,path:displayArchiveName(full),expected:ref.expected,actual:null,status:"unverified"};
            const group=pending.get(full)||[];
            group.push(row);pending.set(full,group);
            result.checks.push(row);result.counts.references++;
            referenced.add(full);
          }
        } catch(error) {
          if(error instanceof ArchiveOutputLimitError) {
            manifestRow.status="skipped";result.counts.skippedManifests++;
          } else result.counts.invalidManifests++;
        }
      }
      for(const [name,rows] of pending) {
        const targets=exact.get(name)||[];
        let status,actual=null;
        if(rows.length!==1 || targets.length>1)status="ambiguous";
        else if(!targets.length)status="missing-target";
        else if(warnings.get(targets[0])?.some(w=>blockingWarnings.has(w)))status="ambiguous";
        else if(isManifest(name)||!readable(targets[0],warnings.get(targets[0]))||Date.now()-started>=limit.maxElapsedMs)status="unverified";
        else {
          try {
            actual=await sha256(await readArchiveBytes(targets[0],budget,limit.maxEntryBytes,limit.maxBytes));
            status=actual===rows[0].expected?"match":"mismatch";
          } catch { status="unverified"; }
        }
        for(const row of rows) {
          row.status=status;row.actual=actual;
          result.counts[{"match":"matched","mismatch":"mismatched","missing-target":"missingTargets","ambiguous":"ambiguous","unverified":"unverified"}[status]]++;
        }
      }
      result.counts.unlistedFiles+=names.filter(e=>!referenced.has(e.filename)).length;
    }
    return result;
  } finally {await zip?.close().catch(()=>undefined);}
}
