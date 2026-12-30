// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, webkit } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

const dist = resolve(process.argv[2] || "dist"), prefix = "/sentinel-ir-pwa/";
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

function fixture(label,count) {
  const files = Array.from({length:count}, (_,i) => ({
    name:"synthetic_"+label+"/item-"+i+".js", content:"export const sample_"+label+" = "+i+";"
  }));
  return {name:"same-name.zip",mimeType:"application/zip",buffer:makeZip(files)};
}
const first = fixture("A",2);

import {execFileSync} from "node:child_process";
const [label,mode,count] = process.argv.slice(3);
const rounds=Number(count);
assert.ok(Number.isInteger(rounds) && rounds>0);
const out="test-results/zip-performance/";
await mkdir(out,{recursive:true});
const median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
const now=()=>performance.now();
const samples=[], stats=[];
function memory(i) {
  const processes=execFileSync("ps",["-axo","pid=,ppid=,rss=,comm="],{encoding:"utf8"}).split("\n").map(line=>{
    const m=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if(!m||!/webkit|playwright|MiniBrowser|webcontent/i.test(m[4]))return;
    return {pid:+m[1],parent:+m[2],rss:Math.round(+m[3]/1024),name:m[4].split("/").at(-1)};
  }).filter(Boolean);
  const x={i,processes,node:Math.round(process.memoryUsage().rss/1048576)};
  samples.push(x); console.log("MEM",label,mode,JSON.stringify(x));
}
const server=await serveBuild();
let browser,stopped=false,errors=0,outside=0;
try {
  browser=await (process.env.LOCAL_CHECK?chromium:webkit).launch();
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  const origin=new URL(server.url).origin;
  context.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==origin)outside++;});
  const setup=async p=>{
    p.on("pageerror",e=>{errors++;console.log("JS error",e.message)});
    p.on("crash",()=>{errors++;console.log("CRASH",stats.length)});
    p.on("dialog",async d=>{if(d.type()==="beforeunload")console.log("NAV dialog");await d.accept()});
    await p.goto(server.url);
    await ready(p);
  };
  const ready=async p=>{
    await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
    await p.locator('#result-panel[data-state="done"]').waitFor();
  };
  const main=await context.newPage();
  await setup(main);
  await server.stop();stopped=true;await context.setOffline(true);
  await main.reload();await ready(main);
  const id=await main.innerText("#app-build");
  console.log("INFO",label,mode,id,browser.version());
  if(process.env.EXPECT_BUILD)assert.equal(id,process.env.EXPECT_BUILD.slice(0,8));
  const page=main;
  // Synthetic only. Both variants use the exact same application worker files.
  // Change only the number of completed requests allowed per worker instance.
  const reuse=mode==="sixteen"?16:1;
  await page.evaluate(arr=>{
    const fixtures=arr.map(b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0)));
    const workers=new Map(), baseline=new Map();
    window.resetGroup=()=>{for(const w of workers.values())w.terminate();workers.clear();};
    window.runPair=async i=>{
      const tag=i%2?"A":"B",key=i%2?0:1;
      const file=new File([fixtures[key]],"same.zip",{type:"application/zip"});
      const op=type=>new Promise((resolve,reject)=>{
        const inventory=type==="inventory",source=type==="read-source";
        if(!workers.has(type))workers.set(type,new Worker(inventory?"archive-worker.js":"archive-analysis-worker.js"));
        const w=workers.get(type);
        const timer=setTimeout(()=>end("timeout"),30000);
        const got=[];
        function end(error) {
          clearTimeout(timer);
          w.onerror=w.onmessage=w.onmessageerror=null;
          error?reject(Error(type+" "+error)):resolve();
        }
        w.onerror=w.onmessageerror=()=>end("worker error");
        w.onmessage=({data:r})=>{
          if(r.type.includes("error"))return end("reply error");
          if(inventory){
            return end(r.type==="inventory"&&r.files.length===2&&r.files[0].name==="src/same.js"?null:"directory");
          }
          if(source)return end(r.type==="source"&&r.name==="src/same.js"&&r.source==='export const version = "'+tag+'";'?null:"stale source");
          if(r.type==="batch-entry")got.push([r.index,r.status,r.compact]);
          if(r.type==="batch-done"){
            if(got.length!==2||got.some(([index,status,compact],j)=>index!==j||status!=="Complete"||!compact))return end("incomplete");
            const answer=JSON.stringify(got);
            if(!baseline.has(tag))baseline.set(tag,answer);
            if(baseline.get(tag)!==answer)return end("different result");
            if(baseline.size===2&&baseline.get("A")===baseline.get("B"))return end("indistinguishable test inputs");
            return end();
          }
        };
        w.postMessage({type,file,index:0,name:"src/same.js"});
      });
      await op("inventory");await op("analyze-archive");await op("read-source");
    };
  },["A","B"].map(tag=>makeZip([{name:"src/same.js",content:'export const version = "'+tag+'";'},{name:"src/second.js",content:tag==="A"?"export const a=1;":"export function tally(n){return n+2;}"}]).toString("base64")));
  memory(0);
  for(let i=1;i<=rounds;i++){
    const t=now();
    await page.evaluate(async({i,reuse})=>{await window.runPair(i);if(i%reuse===0)window.resetGroup();},{i,reuse});
    stats.push(Math.round(now()-t));
    if(i===1||i%100===0||i===rounds)memory(i);
    if(errors||outside)throw Error("unexpected browser event");
  }
  await page.evaluate(()=>{window.resetGroup();});
  await new Promise(r=>setTimeout(r,1500));
  memory(rounds+1);
  const nav={};
  await page.evaluate(()=>{
    for(const n of ["beforeunload","pagehide"])addEventListener(n,()=>console.log("stage-"+n),{once:true});
  });
  const start=now(),mark=n=>{nav[n]??=Math.round(now()-start)};
  page.on("console",m=>{if(m.text().startsWith("stage-"))mark(m.text())});
  page.on("request",r=>{if(r.isNavigationRequest())mark("request")});
  page.on("response",r=>{if(r.request().isNavigationRequest())mark("response")});
  page.once("domcontentloaded",()=>mark("dom"));
  try{
    await page.reload({timeout:30000});mark("load");await ready(page);mark("ready");
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    assert.equal(await page.innerText("#app-build"),id);
  }finally{
    const mem=samples.map(r=>r.processes.filter(p=>/WebContent/.test(p.name)).sort((a,b)=>b.rss-a.rss)[0]?.rss);
    console.log("RESULT",JSON.stringify({mode,n:stats.length,mem,nav,errors,outside,first:median(stats.slice(0,100)),last:median(stats.slice(-100))}));
  }
}finally{
  await writeFile(out+label+"-"+mode+".json",JSON.stringify({stats,samples,errors,outside}));
  await browser?.close();
  if(!stopped)await server.stop();
}
