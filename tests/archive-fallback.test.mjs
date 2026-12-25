import test from "node:test";
import assert from "node:assert/strict";
import { makeZip } from "./archive-fixtures.mjs";

// Separate test file/process: simulate an engine without native decompression
// before zip.js initializes. The built-in, pinned JS codec must still work.
globalThis.DecompressionStream = undefined;
const { runArchiveBatch } = await import("../src/archiveBatch.js");
const limits = { maxFiles:10,maxTotalBytes:100,maxEntryBytes:60,maxReportBytes:2000,maxDetailBytes:400,maxElapsedMs:5000 };
async function run(bytes) {
  const events=[], sources=[];
  await runArchiveBatch(new Blob([bytes]), async (source, options) => {
    sources.push(source);
    return { analysisStatus:"complete",world:{risk:"low"},mission:{target:options.target} };
  }, e => events.push(e), limits);
  return { entries:events.filter(e=>e.type==="batch-entry"), sources };
}
test("ZIP JS codec fallback handles both deflated and stored content without native DecompressionStream", async () => {
  const cooked=await run(makeZip([{name:"a.js",content:"const a = 1;",deflate:true},{name:"b.py",content:"print('hi')"}]));
  assert.deepEqual(cooked.entries.map(e=>e.status),["Complete","Complete"]);
  assert.deepEqual(cooked.sources,["const a = 1;","print('hi')"]);
});
test("ZIP fallback preserves CRC and decompressed-byte boundaries", async () => {
  const crc=makeZip([{name:"a.js",content:"const x=1;",deflate:true}]);
  const centralOffset=crc.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  crc.writeUInt32LE(0,14);crc.writeUInt32LE(0,centralOffset+16);
  const a=await run(crc);
  assert.equal(a.entries[0].status,"Failed");
  assert.deepEqual(a.sources,[]);
  const forged=makeZip([{name:"big.js",content:"x".repeat(10000),deflate:true}]);
  const central=forged.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  forged.writeUInt32LE(1,22);forged.writeUInt32LE(1,central+24);
  const b=await run(forged);
  assert.equal(b.entries[0].status,"Failed");
  assert.deepEqual(b.sources,[]);
});
