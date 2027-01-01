// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, webkit, firefox, devices } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

const [profile, mode = "smoke"] = process.argv.slice(2);
const profiles = {
  desktop: [chromium, {viewport:{width:1280,height:800}}],
  windows: [chromium, {viewport:{width:1366,height:768}}],
  linux: [firefox, {viewport:{width:1440,height:900}}],
  apple: [webkit, {viewport:{width:1280,height:800}}],
  macos: [webkit, {viewport:{width:1280,height:800}}],
  android: [chromium, devices["Pixel 7"]],
  iphone: [webkit, devices["iPhone 13"]]
};
if (!Object.hasOwn(profiles,profile) || !["smoke","endurance"].includes(mode))
  throw Error("Choose a profile followed by smoke or endurance");
const [engine, options] = profiles[profile];
const targetMs = mode==="endurance" ? 14_400_000 : 0, targetRounds = 4;
let workMs=0;
const output = "test-results/" + profile;
await mkdir(output,{recursive:true});

const dist = resolve("dist"), prefix = "/sentinel-ir-pwa/";
const mime = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".wasm":"application/wasm",
  ".webmanifest":"application/manifest+json", ".png":"image/png", ".svg":"image/svg+xml", ".txt":"text/plain" };
async function serveBuild() {
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
      const file = decodeURIComponent(url.pathname.slice(prefix.length));
      const path = resolve(dist, file.endsWith("/") || !file ? file + "index.html" : file);
      if (relative(dist,path).startsWith("..")) { res.writeHead(404).end(); return; }
      const bytes = await readFile(path);
      res.setHeader("Content-Type", mime[extname(path)] || "application/octet-stream");
      res.setHeader("Cache-Control", "no-store");
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  return { url:`http://127.0.0.1:${server.address().port}${prefix}`,
    async stop() {server.closeAllConnections(); await new Promise(ok=>server.close(ok));} };
}

import {execFileSync} from "node:child_process";
function memory(){
  const m=process.memoryUsage();
  const mb=bytes=>Math.round(bytes/1048576);
  const out={nodeRSS:mb(m.rss),nodeHeap:mb(m.heapUsed),webkitCount:0,webkitRSS:0,maxWebRSS:0};
  if(process.platform!=="darwin")return {nodeHeap:out.nodeHeap};
  try {
    for(const line of execFileSync("ps",["-axo","pid=,rss=,comm="],{encoding:"utf8"}).split("\n")){
      if(!/webkit|playwright|MiniBrowser|WebContent/i.test(line))continue;
      const match=line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if(!match)continue;
      const kb=Number(match[2]);
      (out.processes??=[]).push({pid:Number(match[1]),name:match[3].split("/").at(-1),rss:Math.round(kb/1024)});
      out.webkitRSS+=kb;
      out.maxWebRSS=Math.max(kb,out.maxWebRSS);
      out.webkitCount++;
    }
    out.webkitRSS=mb(out.webkitRSS*1024);out.maxWebRSS=mb(out.maxWebRSS*1024);
  }catch{out.noPs=true;}
  return out;
}


const app=process.env.APP_REVISION, variant=process.env.VARIANT;
for(const kind of (variant==="base"?["source"]:["source","inventory","batch","control"])){
 const server=await serveBuild(),browser=await webkit.launch();
 let closed=false;
 try{
  const c=await browser.newContext();
  const p=await c.newPage();
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  c.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(server.url).origin)errors.push("external")});
  await p.goto(server.url);
  await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
  await p.locator('#result-panel[data-state="done"]').waitFor();
  assert.equal((await p.innerText("#app-build")).trim(),app.slice(0,8));
  await c.setOffline(true);await server.stop();closed=true;
  const bytes=["A","B"].map(x=>makeZip([{name:"sample.js",deflate:true,content:'export const id="'+x+'";'}]).toString("base64"));
  await p.evaluate(arr=>{window.dataFiles=arr.map(a=>Uint8Array.from(atob(a),c=>c.charCodeAt(0)));},bytes);
  const series=[];
  for(let n=0;n<=240;n+=30){
   if(n)await p.evaluate(async ({kind,variant,n})=>{
     for(let i=n-30;i<n;i++){
       const file=new File([window.dataFiles[i%2]],"same.zip",{type:"application/zip"});
       if(kind==="control"){await file.arrayBuffer();continue}
       const name=kind==="batch"||(kind==="source"&&variant==="base")?"archive-analysis-worker.js":"archive-worker.js";
       const w=window.batchWorker||new Worker(new URL(name,location.href));
       let good=false;
       try{
         await new Promise((ok,fail)=>{
           const timer=setTimeout(()=>fail(Error("timeout")),12000);
           const end=(error)=>{clearTimeout(timer);if(error)fail(Error(error));else ok()};
           w.onerror=()=>end("worker error");
           w.onmessage=({data:r})=>{
             if(kind==="batch"){
               if(r.batchId!==i)return end("stale");
               if(r.type==="batch-start")return;
               if(r.type==="batch-entry"){good=r.status==="Complete";return}
               end(r.type==="batch-done"&&good?null:"batch failed");
             }else if(kind==="inventory")end(r.type==="inventory"&&r.files[0]?.name==="sample.js"?null:"inventory failed");
             else end(r.type==="source"&&r.source==='export const id="'+(i%2?"B":"A")+'";'?null:"incorrect source");
           };
           w.postMessage({type:kind==="batch"?"analyze-archive":kind==="inventory"?"inventory":"read-source",file,index:0,name:"sample.js",batchId:i});
         });
       }finally{
         w.onmessage=w.onerror=null;
         if(kind==="batch"&&(i+1)%128!==0&&i!==239)window.batchWorker=w;
         else{w.terminate();window.batchWorker=null}
       }
     }
   },{kind,variant,n});
   const proc=memory().processes?.filter(x=>x.name.includes("WebContent")).sort((a,b)=>b.rss-a.rss)[0];
   assert.ok(proc);series.push([n,proc.pid,proc.rss,Math.round(performance.now())]);
  }
  assert.deepEqual(errors,[]);
  console.log("ISOLATION",JSON.stringify({variant,kind,app,series}));
 }finally{if(!closed)await server.stop();await browser.close()}
}
