// Four-hour defensive endurance: benign local fixtures only. No production service or external target.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js";

const durationMs=Number(process.env.AUDIT_SECONDS??14400)*1000;
const intervalMs=Number(process.env.AUDIT_INTERVAL_SECONDS??30)*1000;
assert(Number.isFinite(durationMs)&&durationMs>=0);
const prefix="/sentinel-ir-pwa/", dist=resolve("dist");
const out=resolve("audit-privacy-evidence");
await mkdir(out,{recursive:true});
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain",".json":"application/json"};
const network=[], errors=[], results=[], markers=[];
let requestCount=0;
const server=createServer(async(req,res)=>{
  requestCount++;
  try {
    const url=new URL(req.url,"http://127.0.0.1");
    if(!["GET","HEAD"].includes(req.method) || markers.some(marker=>req.url.includes(marker))) network.push({kind:"unexpected-local-request",method:req.method,url:req.url});
    if(!["GET","HEAD"].includes(req.method)||!url.pathname.startsWith(prefix)){res.writeHead(404).end();return;}
    const name=decodeURIComponent(url.pathname.slice(prefix.length));
    const file=resolve(dist,!name||name.endsWith("/")?name+"index.html":name);
    if(relative(dist,file).startsWith("..")){res.writeHead(404).end();return;}
    res.setHeader("Content-Type",mime[extname(file)]??"application/octet-stream");
    res.setHeader("Cache-Control","no-store");
    res.end(req.method==="HEAD"?undefined:await readFile(file));
  }catch{res.writeHead(404).end();}
});
await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
const origin="http://127.0.0.1:"+server.address().port,url=origin+prefix;
const browser=await chromium.launch({headless:true,args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
const context=await browser.newContext({viewport:{width:1280,height:800},acceptDownloads:true});
context.setDefaultTimeout(20000);
context.on("request",r=>{
  if(new URL(r.url()).origin!==origin||!["GET","HEAD"].includes(r.method())||markers.some(m=>r.url().includes(m)||r.postData()?.includes(m))) network.push({kind:"unexpected-browser-request",method:r.method(),url:r.url()});
});
await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
let page;
async function newPage(){
  const p=await context.newPage();
  p.on("pageerror",e=>errors.push(String(e)));
  p.on("dialog",d=>d.accept());
  return p;
}
async function ready(){
  await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:45000});
  await page.waitForSelector('#result-panel[data-state="done"]',{timeout:45000});
}
async function refuse(scope){
  if(scope==="models"){
    await page.goto(url+"local-models/?profile=qwen3");
    await page.waitForSelector("#permission-dialog");
    assert.equal(await page.getAttribute("#model-download","href"),null);
  } else {
    await page.click("#enable-"+scope);
  }
  const d=page.locator("#permission-dialog");
  await d.waitFor({state:"visible"});
  assert.equal(await d.locator("#permission-check").isChecked(),false);
  assert.equal(await d.locator("#permission-accept").isDisabled(),true);
  await d.locator("#permission-decline").click();
  await d.waitFor({state:"hidden"});
  if(scope==="ai") assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
  if(scope==="mcp") assert.equal(await page.isHidden(".mcp-integration"),true);
  if(scope==="models") {
    assert.equal(await page.isHidden("#model-controls"),true);
    assert.equal(await page.getAttribute("#model-download","href"),null);
  }
}
async function analyze(code){
  await page.fill("#source",code);
  await page.click("#analyze-button");
  await page.waitForSelector('#result-panel[data-state="done"]');
  return JSON.parse(await page.textContent("#ir-output"));
}
async function zipFixture(marker){
  const writer=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false,level:0});
  await writer.add(marker+"/alpha.js",new TextReader("export const value = 42;"));
  await writer.add(marker+"/beta.py",new TextReader("def add(x, y):\n    return x + y\n"));
  await writer.add(marker+"/README.md",new TextReader("A benign local fixture.\n"));
  return Buffer.from(await writer.close());
}
async function storageMarker(marker){
  const found=await page.evaluate(async marker=>{
    const stores=[...Object.entries(localStorage),...Object.entries(sessionStorage)];
    if(JSON.stringify(stores).includes(marker)) return "web-storage";
    const dbNames=(await indexedDB.databases()).map(x=>x.name??"");
    if(dbNames.some(x=>x.includes(marker))) return "database-name";
    for(const name of await caches.keys()){
      if(name.includes(marker)) return "cache-name";
      const cache=await caches.open(name);
      const keys=await cache.keys();
      if(keys.some(k=>k.url.includes(marker)))return "cache-url";
    }
    return null;
  },marker);
  assert.equal(found,null);
}
let baseline, totalPass=0, totalFail=0;
const began=new Date().toISOString();
let started=0;
async function cycle(i){
  const marker="SENTINEL_LOCAL_TEST_"+String(i).padStart(6,"0");
  markers.push(marker);
  const oldNetwork=network.length,oldErrors=errors.length;
  await context.setOffline(false);
  await page.goto(url);
  await ready();
  if(i%2===0){await context.setOffline(true);await page.reload();await ready();}
  await refuse("ai");
  await refuse("mcp");
  const code="// harmless fixture "+marker+"\nconst total = 2 + 3;\n";
  const ir=await analyze(code);
  const expect={analysisStatus:ir.analysisStatus,risk:ir.world?.risk};
  if(baseline===undefined)baseline=expect;
  assert.deepEqual(expect,baseline);
  const repeat=await analyze(code);
  assert.deepEqual(repeat,ir,"identical source changed IR in same session");
  const zip=await zipFixture(marker);
  await page.setInputFiles("#archive-input",{name:marker+".zip",mimeType:"application/zip",buffer:zip});
  await page.waitForSelector('#archive-panel[data-state="done"][data-scan="finished"]',{timeout:45000});
  await page.click("#archive-integrity-run");
  const sha=createHash("sha256").update(zip).digest("hex");
  await page.waitForFunction(hash=>document.getElementById("archive-integrity-hash")?.textContent?.toLowerCase().includes(hash),sha,{timeout:45000});
  assert.equal((await page.textContent("#archive-integrity-hash")).trim().toLowerCase(),sha);
  // Path-free AI export itself is permission-gated; test refusal before explicitly granting this local export.
  await page.click("#archive-download-agent");
  await page.waitForSelector("#permission-dialog");
  assert.equal(await page.isDisabled("#permission-accept"),true);
  await page.click("#permission-decline");
  await page.locator("#permission-dialog").waitFor({state:"hidden"});
  await page.click("#enable-ai");
  await page.check("#permission-check");
  await page.click("#permission-accept");
  await page.locator("#permission-dialog").waitFor({state:"hidden"});
  const [download]=await Promise.all([page.waitForEvent("download"),page.click("#archive-download-agent")]);
  const report=JSON.parse(await readFile(await download.path(),"utf8"));
  assert.equal(JSON.stringify(report).includes(marker),false,"path-free report disclosed synthetic folder name");
  await download.delete();
  await page.click("#archive-clear");
  await page.waitForSelector('#archive-panel[data-state="idle"]');
  await storageMarker(marker);
  if(i%4===0){
    await context.setOffline(false);
    await refuse("models");
    await page.goto(url);await ready();
  }
  await page.reload();await ready();
  assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
  assert.equal(await page.isHidden(".mcp-integration"),true);
  assert.equal((await page.inputValue("#source")).includes(marker),false,"synthetic code persisted after reload");
  await storageMarker(marker);
  assert.equal(network.length,oldNetwork,"unexpected network request");
  assert.equal(errors.length,oldErrors,"uncaught page error");
}
async function snapshot(final=false){
  const report={startedAt:began,elapsedSeconds:Math.floor((performance.now()-started)/1000),targetSeconds:durationMs/1000,cycles:results.length,passed:totalPass,failed:totalFail,requestCount,unexpectedRequests:network,uncaughtErrors:errors,final,results};
  await writeFile(resolve(out,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,results:undefined,unexpectedRequests:network.length,uncaughtErrors:errors.length}));
}
try{
  page=await newPage();
  await page.goto(url);await ready();
  started=performance.now();
  let i=0;
  do{
    const cycleStart=performance.now();
    try {await cycle(i);totalPass++;results.push({i,ok:true,seconds:(performance.now()-cycleStart)/1000});}
    catch(e){
      totalFail++;results.push({i,ok:false,seconds:(performance.now()-cycleStart)/1000,error:String(e)});
      console.error("cycle failure",i,String(e));
      try{await page.screenshot({path:resolve(out,"failure-"+i+".png"),fullPage:true,timeout:10000});}catch{}
      try{await page.close();page=await newPage();}catch{}
    }
    i++;
    await snapshot();
    if(performance.now()-started<durationMs) await sleep(Math.min(intervalMs,Math.max(0,durationMs-(performance.now()-started))));
  }while(performance.now()-started<durationMs);
  await snapshot(true);
  assert.ok(performance.now()-started>=durationMs,"did not run full requested time");
  assert.equal(totalFail,0);
  assert.equal(network.length,0);
  assert.equal(errors.length,0);
} finally{
  await context.close();await browser.close();
  server.closeAllConnections();await new Promise(ok=>server.close(ok));
}
