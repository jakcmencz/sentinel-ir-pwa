import test from "node:test";
import assert from "node:assert/strict";
import { readDirectory } from "../src/archiveReader.js";
import { readArchiveSource } from "../src/archiveBatch.js";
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
