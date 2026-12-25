import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {makeZip,makeTgz} from "./archive-fixtures.mjs";
import {verifyArchiveIntegrity,parseChecksumManifest,canonicalChecksumPath} from "../src/archiveIntegrity.js";
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const line=(name,bytes,mode=" ")=>hash(bytes)+" "+mode+name+"\n";
const blob=files=>new Blob([makeZip(files)]);
const verify=(files,options)=>verifyArchiveIntegrity(blob(files),options);
test("three releases: match, checksum changed, code and list both changed; never authenticates publisher",async()=>{
  for(const [code,expected,status] of [["x","x","match"],["x","y","mismatch"],["y","y","match"]]){
    const zip=makeZip([{name:"src/price.js",content:code,deflate:true},{name:"SHA256SUMS",content:line("src/price.js",expected)},{name:"extra.bin",content:"z"}]);
    const r=await verifyArchiveIntegrity(new Blob([zip]));
    assert.equal(r.archiveSha256,hash(zip));assert.equal(r.publisherVerified,false);
    assert.deepEqual(r.checks[0],{scope:"",manifest:"SHA256SUMS",path:"src/price.js",expected:hash(expected),actual:hash(code),status});
    assert.equal(r.counts.unlistedFiles,1);assert.equal(r.counts.scopeFiles,2);
  }
});
test("binary and empty regular targets verified exactly, CRLF list and binary mode supported",async()=>{
  const data=Buffer.from([0,255,1,128,13,10]);
  const r=await verify([{name:"dir/binary data.bin",content:data,deflate:true},{name:"dir/empty",content:""},
    {name:"dir/SHA256SUMS",content:line("binary data.bin",data,"*").toUpperCase().replace("BINARY DATA.BIN","binary data.bin").replace("\n","\r\n")+line("empty","")}]);
  assert.equal(r.counts.matched,2);assert.equal(r.counts.unlistedFiles,0);
});
test("no manifest means unlisted files, not a match",async()=>{
  const r=await verify([{name:"No manifest.js",content:"a"},{name:"dir/"}]);
  assert.equal(r.counts.manifests,0);assert.equal(r.counts.matched,0);assert.equal(r.counts.unlistedFiles,1);
});
test("missing target and link are not matches",async()=>{
  const r=await verify([{name:"SHA256SUMS",content:line("absent","a")+line("symlink","a")},
    {name:"symlink",mode:0o120777,content:"a"}]);
  assert.equal(r.counts.missingTargets,1);assert.equal(r.counts.unverified,1);assert.equal(r.counts.matched,0);
});
test("canonical paths and malformed lines fail the whole manifest without partial matches",async()=>{
  for(const bad of ["../x","/x","./x","a//x","a\\x","C:/x","a/..","x:stream","CON.txt","x.","x ","x\u202e","e\u0301.js"]) {
    assert.equal(canonicalChecksumPath(bad),false,bad);
    const r=await verify([{name:"SHA256SUMS",content:line("ok","x")+line(bad,"x")},{name:"ok",content:"x"}]);
    assert.equal(r.counts.validManifests,0,bad);assert.equal(r.counts.invalidManifests,1,bad);assert.equal(r.counts.matched,0,bad);
  }
  for(const bad of [Buffer.from([0xff]),Buffer.from("\ufeff"+line("x","x")),Buffer.from(hash("x")+" x"),Buffer.from(hash("x")+"  x\rSHA256SUMS")]){
    assert.throws(()=>parseChecksumManifest(bad));
  }
});
test("duplicate checksum records, duplicate files, case and separator aliases fail closed",async()=>{
  for(const files of [
    [{name:"SHA256SUMS",content:line("x","a")+line("x","a")},{name:"x",content:"a"}],
    [{name:"SHA256SUMS",content:line("dir/x","a")},{name:"dir/SHA256SUMS",content:line("x","a")},{name:"dir/x",content:"a"}],
    [{name:"SHA256SUMS",content:line("x","a")},{name:"x",content:"a"},{name:"X",content:"a"}],
    [{name:"SHA256SUMS",content:line("d/x","a")},{name:"d/x",content:"a"},{name:"d\\x",content:"a"}],
    [{name:"SHA256SUMS",content:line("d/x","a")},{name:"d/x",content:"a"},{name:"d",content:"a"}]
  ]){
    const r=await verify(files);assert.equal(r.counts.matched,0);
    assert.ok(r.counts.ambiguous>0);
  }
  await assert.rejects(verify([{name:"SHA256SUMS",content:line("x","a")},{name:"x",content:"a"},{name:"x",content:"a"}]),/Ambiguous archive/);
});
test("nested TGZ manifests use their own scope; outer list can verify container bytes",async()=>{
  const tgz=makeTgz([{name:"package/file.bin",content:"inner"},{name:"package/SHA256SUMS",content:line("file.bin","inner")}]);
  const r=await verify([{name:"p.tgz",content:tgz,deflate:true},
    {name:"SHA256SUMS",content:line("p.tgz",tgz)+line("p.tgz!/package/file.bin","outer")},
    {name:"p.tgz!/package/file.bin",content:"outer"}]);
  assert.equal(r.counts.matched,3);assert.equal(r.counts.mismatched,0);
  assert.deepEqual(r.checks.map(row=>[row.scope,row.path]),[["","p.tgz"],["","p.tgz!/package/file.bin"],["p.tgz","package/file.bin"]]);
});
test("unreadable list, manifest target and output caps cannot claim match",async()=>{
  let r=await verify([{name:"SHA256SUMS",content:line("x","data")},{name:"x",content:"data"}],{maxBytes:line("x","data").length});
  assert.equal(r.counts.unverified,1);
  r=await verify([{name:"SHA256SUMS",content:line("x","a")+line("y","b")},{name:"x",content:"a"}],{maxReferences:1});
  assert.equal(r.counts.skippedManifests,1);assert.equal(r.counts.references,0);
  r=await verify([{name:"SHA256SUMS",mode:0o120777,content:line("x","a")},{name:"x",content:"a"}]);
  assert.equal(r.counts.invalidManifests,1);
  r=await verify([{name:"SHA256SUMS",content:line("d/SHA256SUMS","a")},{name:"d/SHA256SUMS",content:"a"}]);
  assert.equal(r.counts.unverified,1);
});
test("CRC corruption is not a checksum match even when manifest expects corrupted bytes",async()=>{
  const bytes=makeZip([{name:"x",content:"a"},{name:"SHA256SUMS",content:line("x","b")}]);
  bytes[31]=98;
  const r=await verifyArchiveIntegrity(new Blob([bytes]));
  assert.equal(r.counts.matched,0);assert.equal(r.counts.unverified,1);
});
