// One-level npm-style gzip/USTAR inspection. No extraction to disk and no
// recursive interpretation of archive payloads. PAX/GNU/sparse extensions
// are deliberately rejected rather than guessing which path/size is real.
const BLOCK = 512;
const zero = bytes => bytes.every(byte => byte === 0);
const ascii = bytes => String.fromCharCode(...bytes);
const utf8 = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true});
const displayUtf8 = new TextDecoder("utf-8", {ignoreBOM:true});
const badPath = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;
function number(field) {
  const match=ascii(field).match(/^ *([0-7]+)[\x00 ]*$/);
  if (!match) throw new Error("Unsupported TAR numeric field");
  const value=Number.parseInt(match[1],8);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid TAR size");
  return value;
}
function nameField(field) {
  const nul=field.indexOf(0);
  if (nul>=0 && !zero(field.subarray(nul))) throw new Error("Ambiguous TAR name");
  return nul<0 ? field : field.subarray(0,nul);
}
function decodeName(bytes) {
  try {return {value:utf8.decode(bytes),invalid:false};}
  catch {return {value:displayUtf8.decode(bytes),invalid:true};}
}
export function parseUstar(bytes, maxEntries) {
  const entries=[];
  if (bytes.length%BLOCK) throw new Error("Truncated TAR");
  for (let offset=0;offset+BLOCK<=bytes.length;) {
    const header=bytes.subarray(offset,offset+BLOCK);
    if (zero(header)) {
      if (offset+2*BLOCK>bytes.length || !zero(bytes.subarray(offset))) throw new Error("Invalid TAR end marker");
      return entries;
    }
    if (entries.length>=maxEntries) throw new Error("TAR entry limit");
    if (ascii(header.subarray(257,265))!=="ustar\0"+"00") throw new Error("Only POSIX USTAR supported");
    let sum=0;
    for(let i=0;i<BLOCK;i++)sum+=i>=148&&i<156?32:header[i];
    if (sum!==number(header.subarray(148,156))) throw new Error("Invalid TAR header checksum");
    const type=header[156];
    // Ordinary file, hardlink, symlink, devices, directory, FIFO. Every other
    // type can override metadata, sizes or structure; reject the whole TAR.
    if (![0,48,49,50,51,52,53,54].includes(type)) throw new Error("Unsupported TAR entry type");
    const size=number(header.subarray(124,136));
    const dataStart=offset+BLOCK, dataEnd=dataStart+size;
    const next=dataStart+Math.ceil(size/BLOCK)*BLOCK;
    if (!Number.isSafeInteger(next)||next>bytes.length||!zero(bytes.subarray(dataEnd,next))) throw new Error("Invalid TAR padding or size");
    const name=decodeName(nameField(header.subarray(0,100)));
    const prefix=decodeName(nameField(header.subarray(345,500)));
    const value=(prefix.value?prefix.value+"/":"")+name.value;
    const path=value.replace(/\\/g,"/");
    const memberName=name.value.replace(/\\/g,"/");
    const unsafe=!name.value||name.invalid||prefix.invalid||badPath.test(value)||path.startsWith("/")||memberName.startsWith("/")||/^[a-z]:/i.test(memberName)
      || /^[a-z]:/i.test(path)||path.split("/").some(part=>part==="."||part==="..");
    const regular=type===0||type===48, directory=type===53;
    if (regular && size!==0 && path.endsWith("/")) throw new Error("Ambiguous TAR file");
    entries.push({name:value,invalidEncoding:name.invalid||prefix.invalid,unsafe,regular,directory,
      data:bytes.subarray(dataStart,dataEnd),size});
    offset=next;
  }
  throw new Error("Missing TAR end marker");
}

// The caller's cumulative budget includes output from all attempted nested
// archives, even if a decompressor or TAR parser later rejects one.
export async function expandGzip(bytes,budget,maxBytes) {
  if (typeof DecompressionStream!=="function") throw new Error("Gzip decompression unavailable");
  if (bytes.length<18||bytes[0]!==31||bytes[1]!==139||bytes[2]!==8) throw new Error("Not gzip");
  const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks=[];let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;budget.bytes+=value.byteLength;
      if(budget.bytes>maxBytes)throw new Error("Nested output budget reached");
      chunks.push(value);
    }
    const result=new Uint8Array(size);
    let at=0;for(const chunk of chunks){result.set(chunk,at);at+=chunk.byteLength;}
    return result;
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
