import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeZip } from "./archive-fixtures.mjs";
import { readDirectory, describe } from "../src/archiveReader.js";
import { verifyArchiveIntegrity, canonicalChecksumPath } from "../src/archiveIntegrity.js";
import { compareArchives } from "../src/archiveCompare.js";
import { runArchiveBatch } from "../src/archiveBatch.js";

test("documented Windows device-name variants warn, refuse checksum identity and compare as unknown without blocking local inspection", async () => {
  const source="const harmless=1;";
  const hash=createHash("sha256").update(source).digest("hex");
  for(const name of ["COM¹.js","LPT².ts","src/CoM³.py","folder/LpT¹/helper.js","CON.js","NUL.js","ordinary².js","COM10.js","LPT4x.ts","console.js"]){
    const reserved=["COM¹.js","LPT².ts","src/CoM³.py","folder/LpT¹/helper.js","CON.js","NUL.js"].includes(name);
    const zip=new Blob([makeZip([{name,content:source},{name:"SHA256SUMS",content:hash+"  "+name+"\n"}])]);
    const d=await readDirectory(zip);
    const entry=d.files[0];
    const inventory=describe(entry,d.warnings.get(entry));
    await d.zip.close();
    assert.equal(inventory.status,"Candidate",name);
    assert.equal(!!inventory.pathWarnings?.includes("path_windows_compatibility"),reserved,name);
    assert.equal(canonicalChecksumPath(name),!reserved,name);
    const check=await verifyArchiveIntegrity(zip);
    assert.equal(check.counts.matched,reserved?0:1,name);
    const events=[];
    await compareArchives(zip,zip,event=>events.push(event));
    const row=events.at(-1).rows.find(row=>row.before[0]?.name===name);
    assert.equal(row.status,reserved?"Unknown":"Same bytes",name);
    const scans=[];
    await runArchiveBatch(zip,async()=>({analysisStatus:"complete",world:{risk:"low"}}),e=>scans.push(e));
    assert.equal(scans.find(e=>e.type==="batch-entry"&&e.index===0)?.status,"Complete",name);
  }
});
