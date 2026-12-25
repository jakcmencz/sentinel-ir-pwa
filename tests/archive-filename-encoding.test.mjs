import test from "node:test";
import assert from "node:assert/strict";
import { readDirectory, describe } from "../src/archiveReader.js";
import { runArchiveBatch,readArchiveSource } from "../src/archiveBatch.js";

// Deterministic stored ZIPs, containing benign tiny source strings only.
// Includes CP437, malformed UTF-8 flag, literal U+FFFD, and Info-ZIP Unicode path extra.
const vectors = {
  "55-legacy-name": "UEsDBBQAAAAAAAAAIQBk+f4QEgAAABIAAAAHAAAAY2Fmgi5qc2NvbnN0IHZhbHVlID0gNDI7ClBLAQIUAxQAAAAAAAAAIQBk+f4QEgAAABIAAAAHAAAAAAAAAAAAAACkgQAAAABjYWaCLmpzUEsFBgAAAAABAAEANQAAADcAAAAAAA==",
  "56-invalid-utf8-name": "UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAIAAAAYmFkwyguanNjb25zdCB2YWx1ZSA9IDQyOwpQSwMEFAAACAAAAAAhAGT5/hASAAAAEgAAAAUAAABvay5qc2NvbnN0IHZhbHVlID0gNDI7ClBLAQIUAxQAAAgAAAAAIQBk+f4QEgAAABIAAAAIAAAAAAAAAAAAAACkgQAAAABiYWTDKC5qc1BLAQIUAxQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAAAAAAAAAAACkgTgAAABvay5qc1BLBQYAAAAAAgACAGkAAABtAAAAAAA=",
  "69-literal-replacement": "UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAANAAAAbGl0ZXJhbO+/vS5qc2NvbnN0IHZhbHVlID0gNDI7ClBLAwQUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAG9rLmpzY29uc3QgdmFsdWUgPSA0MjsKUEsBAhQDFAAACAAAAAAhAGT5/hASAAAAEgAAAA0AAAAAAAAAAAAAAKSBAAAAAGxpdGVyYWzvv70uanNQSwECFAMUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAAAAAAAAAAAApIE9AAAAb2suanNQSwUGAAAAAAIAAgBuAAAAcgAAAAAA",
  "70-valid-unicode-extra": "UEsDBBQAAAAAAAAAIQBk+f4QEgAAABIAAAAHABYAY2Fmgi5qc3VwEgAB5WF10WNhZsOpY2Fmw6kuanNjb25zdCB2YWx1ZSA9IDQyOwpQSwMEFAAACAAAAAAhAGT5/hASAAAAEgAAAAUAAABvay5qc2NvbnN0IHZhbHVlID0gNDI7ClBLAQIUAxQAAAAAAAAAIQBk+f4QEgAAABIAAAAHABYAAAAAAAAAAACkgQAAAABjYWaCLmpzdXASAAHlYXXRY2Fmw6ljYWbDqS5qc1BLAQIUAxQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAAAAAAAAAAACkgU0AAABvay5qc1BLBQYAAAAAAgACAH4AAACCAAAAAAA=",
  "71-invalid-unicode-extra": "UEsDBBQAAAAAAAAAIQBk+f4QEgAAABIAAAAHABEAY2Fmgi5qc3VwDQAB5WF10WJhZMMoLmpzY29uc3QgdmFsdWUgPSA0MjsKUEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAb2suanNjb25zdCB2YWx1ZSA9IDQyOwpQSwECFAMUAAAAAAAAACEAZPn+EBIAAAASAAAABwARAAAAAAAAAAAApIEAAAAAY2Fmgi5qc3VwDQAB5WF10WJhZMMoLmpzUEsBAhQDFAAACAAAAAAhAGT5/hASAAAAEgAAAAUAAAAAAAAAAAAAAKSBSAAAAG9rLmpzUEsFBgAAAAACAAIAeQAAAH0AAAAAAA=="
};
const archive=id=>new Blob([Buffer.from(vectors[id],"base64")]);
const inspect=async id=>{
  const directory=await readDirectory(archive(id));
  try{return directory.files.map(e=>describe(e,directory.warnings.get(e)));}
  finally{await directory.zip.close();}
};
test("CP437, literal U+FFFD, and valid Unicode override still analyze",async()=>{
  for(const [id,name]of [["55-legacy-name","café.js"],["69-literal-replacement","literal�.js"],["70-valid-unicode-extra","cafécafé.js"]]){
    const files=await inspect(id);
    assert.equal(files[0].name,name);
    assert.equal(files[0].status,"Candidate");
    assert.equal(files[0].pathWarnings,undefined);
    assert.ok((await readArchiveSource(archive(id),0,name)).source.includes("const"));
  }
});
test("malformed UTF-8 names or overrides are blocked, benign neighbor stays eligible",async()=>{
  for(const id of ["56-invalid-utf8-name","71-invalid-unicode-extra"]){
    const files=await inspect(id);
    assert.deepEqual(files.map(f=>[f.name,f.status,f.pathWarnings]),[
      ["bad�(.js","Unsafe path",["path_invalid_encoding"]],["ok.js","Candidate",undefined]
    ]);
    await assert.rejects(()=>readArchiveSource(archive(id),0,"bad�(.js"));
    assert.ok((await readArchiveSource(archive(id),1,"ok.js")).source.includes("const"));
    const events=[];
    await runArchiveBatch(archive(id),async()=>({analysisStatus:"complete",world:{risk:"low"}}),e=>events.push(e));
    assert.deepEqual(events.filter(e=>e.type==="batch-entry").map(e=>[e.index,e.status]),[[1,"Complete"]]);
  }
});
