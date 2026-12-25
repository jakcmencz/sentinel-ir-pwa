import test from "node:test";
import assert from "node:assert/strict";
import { readDirectory } from "../src/archiveReader.js";
import { readArchiveSource, runArchiveBatch } from "../src/archiveBatch.js";
import { verifyArchiveIntegrity } from "../src/archiveIntegrity.js";
import { compareArchives } from "../src/archiveCompare.js";
const vectors = {
  "14-false-eocd-comment": "UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAb2suanNjb25zdCB2YWx1ZSA9IDQyOwpQSwECFAMUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAAAAAAAAAAAApIEAAAAAb2suanNQSwUGAAAAAAEAAQAzAAAANQAAABYAbm90ZSBQSwUGIG5vdCBhIGhlYWRlcg==",
  "28-entry-zip64": "UEsDBC0AAAgAAAAAIQBk+f4Q//////////8FABQAb2suanMBABAAEgAAAAAAAAASAAAAAAAAAGNvbnN0IHZhbHVlID0gNDI7ClBLAQIUAy0AAAgAAAAAIQBk+f4Q//////////8FABQAAAAAAAAAAACkgQAAAABvay5qcwEAEAASAAAAAAAAABIAAAAAAAAAUEsFBgAAAAABAAEARwAAAEkAAAAAAA==",
  "65-whole-zip64": "UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAb2suanNjb25zdCB2YWx1ZSA9IDQyOwpQSwECFAMUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAAAAAAAAAAAApIEAAAAAb2suanNQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAMwAAAAAAAAA1AAAAAAAAAFBLBgcAAAAAaAAAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA==",
  "66-bad-zip64-locator": "UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAb2suanNjb25zdCB2YWx1ZSA9IDQyOwpQSwECFAMUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAAAAAAAAAAAApIEAAAAAb2suanNQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAMwAAAAAAAAA1AAAAAAAAAFBLBgcAAAAAzwAAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA=="
};
const bytes=id=>Buffer.from(vectors[id],"base64");
const archive=id=>new Blob([bytes(id)]);
test("valid whole ZIP64, per-entry ZIP64 and normal EOCD-like comments remain accepted",async()=>{
  for(const id of ["65-whole-zip64","28-entry-zip64","14-false-eocd-comment"]){
    const dir=await readDirectory(archive(id));
    try{assert.equal(dir.files.length,1);}
    finally{await dir.zip.close();}
    assert.ok((await readArchiveSource(archive(id),0,"ok.js")).source.includes("const"));
  }
  const whole=bytes("65-whole-zip64");
  const comment=Buffer.from("comment PK\x05\x06 not a header");
  whole.writeUInt16LE(comment.length,whole.length-2);
  assert.ok((await readArchiveSource(new Blob([whole,comment]),0,"ok.js")).source.includes("const"));
});
test("ZIP64 locator cannot point past its record bounds, even if zip.js could recover",async()=>{
  await assert.rejects(()=>readDirectory(archive("66-bad-zip64-locator")),/ZIP64 locator points outside/);
  const bytesAtLocator=bytes("65-whole-zip64");
  const index=bytesAtLocator.indexOf(Buffer.from([0x50,0x4b,0x06,0x07]));
  bytesAtLocator.writeBigUInt64LE(BigInt(index-20),index+8);
  await assert.rejects(()=>readDirectory(new Blob([bytesAtLocator])),/ZIP64 locator points outside/);
});

test("single-volume ZIP and ZIP64 must not declare contradictory entry counts",async()=>{
  for (const id of ["28-entry-zip64","14-false-eocd-comment"]) {
    const b=bytes(id), end=b.indexOf(Buffer.from([0x50,0x4b,5,6]));
    // Locate the actual EOCD (the second fixture also contains the signature in its comment).
    for (const count of [0,2,0xffff]) {
      b.writeUInt16LE(count,end+8);
      const file=new Blob([b]),events=[];
      await assert.rejects(()=>readDirectory(file),/entry counts disagree/);
      await assert.rejects(()=>readArchiveSource(file,0,"ok.js"),/entry counts disagree/);
      await assert.rejects(()=>verifyArchiveIntegrity(file),/entry counts disagree/);
      await runArchiveBatch(file,()=>{throw new Error("unexpected parser call");},event=>events.push(event));
      assert.equal(events.at(-1).type,"batch-error");
      const compared=[];
      await compareArchives(archive(id),file,event=>compared.push(event));
      assert.equal(compared.at(-1).type,"comparison-error");
    }
  }
  for(const count of [0n,2n]) {
    const b=bytes("65-whole-zip64"), end=b.indexOf(Buffer.from([0x50,0x4b,6,6]));
    b.writeBigUInt64LE(count,end+24);
    await assert.rejects(()=>readDirectory(new Blob([b])),/entry counts disagree/);
  }
});


test("single-volume ZIP must not resolve an entry that declares another disk",async()=>{
  for (const id of ["28-entry-zip64","14-false-eocd-comment","65-whole-zip64"]) {
    const b=bytes(id), central=b.indexOf(Buffer.from([0x50,0x4b,1,2]));
    b.writeUInt16LE(1,central+34);
    const file=new Blob([b]);
    await assert.rejects(()=>readDirectory(file),/another disk/);
    await assert.rejects(()=>readArchiveSource(file,0,"ok.js"),/another disk/);
    await assert.rejects(()=>verifyArchiveIntegrity(file),/another disk/);
  }
});
