/**
 * Verify the exact bytes claimed by both offline manifests, and compare a
 * second build or the public deployment. Vite/Rolldown can give byte-identical
 * entry JS different chunk filenames in different checkout paths; report that
 * as a non-byte-reproducible build, NEVER silently call it byte-identical.
 *
 * node audit/repro-assets.mjs
 * REPRO_OTHER_DIST=/tmp/second/dist node audit/repro-assets.mjs
 * REPRO_LIVE=1 REPRO_EXPECTED_BUILD=<commit> node audit/repro-assets.mjs
 */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readdir,readFile,writeFile} from "node:fs/promises";
import {resolve,relative} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
const digest=(bytes,algo="sha256",encoding="hex")=>createHash(algo).update(bytes).digest(encoding);
const sri=bytes=>"sha384-"+digest(bytes,"sha384","base64");
const lexical=(a,b)=>a<b?-1:a>b?1:0;
const sortObj=obj=>Object.fromEntries(Object.entries(obj).sort(([a],[b])=>lexical(a,b)));
const corePattern=/\[\{"integrity":"sha384-[^"]+".*?\}\]/;
const optionalPattern=/const ASSETS=(\[[^\n]+?\]);/;
function safePath(path){
  assert.match(path,/^[\w.\-/]+$/);assert.ok(!path.startsWith("/")&&!path.split("/").includes("..")&&!path.includes("//"),"unsafe manifest path");
  return path;
}
async function fromDisk(path){
  const dir=resolve(path),files=new Map();
  async function visit(d){
    for(const dirent of await readdir(d,{withFileTypes:true})){
      const p=resolve(d,dirent.name);
      if(dirent.isDirectory())await visit(p);
      else if(dirent.isFile())files.set(safePath(relative(dir,p).split("\\").join("/")),await readFile(p));
      else throw Error("Unexpected non-regular file in dist "+p);
    }
  }
  await visit(dir);return files;
}
function manifests(files){
  const core=files.get("sw.js").toString("utf8"),optional=files.get("local-models/sw.js").toString("utf8");
  const cm=core.match(corePattern),om=optional.match(optionalPattern);
  assert.ok(cm,"core offline manifest not found");assert.ok(om,"optional offline manifest not found");
  const rawMain=JSON.parse(cm[0]),model=JSON.parse(om[1]);
  // Workbox appends an integrity-less duplicate webmanifest. Match the actual
  // service-worker policy: allow only same revision; retain verified entry.
  const entries=new Map();
  for(const entry of rawMain){
    const prior=entries.get(entry.url);
    if(prior)assert.equal(prior.revision,entry.revision,"conflicting offline entry revisions");
    if(!prior||entry.integrity)entries.set(entry.url,entry);
  }
  const main=[...entries.values()];
  assert.ok(main.length>0&&model.length>0);
  assert.ok(main.every(entry=>entry.integrity?.startsWith("sha384-")));
  return {core,optional,main,rawMain,model,coreRaw:cm[0],modelRaw:om[1]};
}
async function fromPublic(){
  // Fixed project origin only; no untrusted URL from user or archive content.
  const base="https://jakcmencz.github.io/sentinel-ir-pwa/";
  async function get(path){
    safePath(path);
    const {stdout}=await exec("curl",["--fail","--silent","--show-error","--max-time","30","--retry","1",base+path],{encoding:"buffer",maxBuffer:24*1024*1024});
    return stdout;
  }
  const files=new Map([["sw.js",await get("sw.js")],["local-models/sw.js",await get("local-models/sw.js")]]);
  const m=manifests(files);
  const paths=[...m.main.map(x=>safePath(x.url)),...m.model.map(x=>"local-models/"+safePath(x.path))];
  assert.equal(new Set(paths).size,paths.length);
  for(let i=0;i<paths.length;i+=4)await Promise.all(paths.slice(i,i+4).map(async p=>files.set(p,await get(p))));
  // Re-fetch core and model worker once to avoid comparing data spanning deployments.
  assert.deepEqual(await get("sw.js"),files.get("sw.js"),"public deployment changed during audit");
  assert.deepEqual(await get("local-models/sw.js"),files.get("local-models/sw.js"),"public optional runtime changed during audit");
  return files;
}
function verify(label,files){
  const m=manifests(files);
  for(const [entries,prefix,key] of [[m.main,"","url"],[m.model,"local-models/","path"]]){
    const all=new Set();
    for(const entry of entries){
      const path=prefix+safePath(entry[key]);assert.ok(!all.has(path));all.add(path);
      assert.ok(files.has(path),label+" missing "+path);
      assert.equal(sri(files.get(path)),entry.integrity,label+" SHA-384 mismatch "+path);
      if(entry.revision!==undefined&&entry.revision!==null)assert.equal(digest(files.get(path),"md5"),entry.revision,label+" Workbox revision mismatch "+path);
    }
  }
  const wanted=process.env.REPRO_EXPECTED_BUILD;
  if(wanted){assert.match(wanted,/^[a-f0-9]{40}$/i);assert.ok(m.core.includes(wanted),label+" wrong commit in service worker");}
  const sha256=sortObj(Object.fromEntries([...files].map(([path,data])=>[path,digest(data)])));
  const result={label,files:files.size,coreManifestEntries:m.main.length,optionalManifestEntries:m.model.length,sha256,coreWorkerSha256:digest(files.get("sw.js")),optionalWorkerSha256:digest(files.get("local-models/sw.js"))};
  console.log(JSON.stringify({label,files:result.files,verifiedCore:m.main.length,verifiedOptional:m.model.length,coreWorkerSha256:result.coreWorkerSha256,optionalWorkerSha256:result.optionalWorkerSha256}));
  return result;
}
function compare(label,first,second){
  const m1=manifests(first),m2=manifests(second);
  const expected1=m1.main.filter(e=>/^assets\/index-[\w-]+\.js$/.test(e.url)),expected2=m2.main.filter(e=>/^assets\/index-[\w-]+\.js$/.test(e.url));
  assert.equal(expected1.length,1);assert.equal(expected2.length,1);
  const js1=expected1[0].url,js2=expected2[0].url;
  const exactMatches=[],onlyOne=[],different=[];
  for(const p of new Set([...first.keys(),...second.keys()])){
    if(!first.has(p)||!second.has(p))onlyOne.push(p);else if(first.get(p).equals(second.get(p)))exactMatches.push(p);else different.push(p);
  }
  // Narrow equivalence check: only the entry filename may be normalized.
  // Never mask asset hash differences or unexpected service-worker logic.
  assert.deepEqual(first.get(js1),second.get(js2),label+" JS payload differs");
  const html1=first.get("index.html").toString("utf8").replace(js1,"assets/index-ENTRY.js");
  const html2=second.get("index.html").toString("utf8").replace(js2,"assets/index-ENTRY.js");
  assert.equal(html1,html2,label+" normalized HTML differs");
  function normalizedCore(m,js,html){
    const normalized=m.rawMain.map(e=>e.url==="index.html"?{...e,integrity:sri(Buffer.from(html)),revision:digest(html,"md5")}:
      e.url===js?{...e,url:"assets/index-ENTRY.js"}:e);
    return m.core.replace(m.coreRaw,JSON.stringify(normalized));
  }
  assert.equal(normalizedCore(m1,js1,html1),normalizedCore(m2,js2,html2),label+" normalized core worker differs");
  for(const file of new Set([...first.keys(),...second.keys()])){
    if([js1,js2,"index.html","sw.js"].includes(file))continue;
    assert.ok(first.has(file)&&second.has(file),label+" unmatched path "+file);
    assert.deepEqual(first.get(file),second.get(file),label+" payload differs "+file);
  }
  const result={label,byteIdentical:onlyOne.length===0&&different.length===0,exactMatches:exactMatches.sort(lexical),different:different.sort(lexical),onlyOne:onlyOne.sort(lexical),mainChunkA:js1,mainChunkB:js2,mainChunkSha256:digest(first.get(js1)),narrowNormalizedEquivalence:true};
  console.log(JSON.stringify({label,byteIdentical:result.byteIdentical,exactMatches:result.exactMatches.length,different:result.different,onlyOne:result.onlyOne,mainChunkA:js1,mainChunkB:js2,mainChunkSha256:result.mainChunkSha256,narrowNormalizedEquivalence:true}));
  return result;
}
const local=await fromDisk("dist"),report={local:verify("local",local),comparisons:[]};
if(process.env.REPRO_OTHER_DIST){const other=await fromDisk(process.env.REPRO_OTHER_DIST);report.other=verify("independent build",other);report.comparisons.push(compare("independent build",local,other));}
if(process.env.REPRO_LIVE==="1"){const live=await fromPublic();report.live=verify("public deployment",live);report.comparisons.push(compare("public deployment",local,live));}
if(process.env.REPRO_ASSET_OUTPUT)await writeFile(process.env.REPRO_ASSET_OUTPUT,JSON.stringify(report,null,2));
console.log("PASS: verified all listed integrity hashes; exact vs narrow normalized build equivalence reported separately.");
