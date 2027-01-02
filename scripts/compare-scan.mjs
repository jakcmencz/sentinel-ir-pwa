// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, webkit, firefox, devices } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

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


const app=process.env.APP_REVISION;
for (const phase of ["direct","analysis"]){
const server=await serveBuild(),browser=await webkit.launch();
let closed=false;
try{
  const c=await browser.newContext(),p=await c.newPage(),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("crash",()=>errors.push("crash"));
  p.on("download",()=>errors.push("download"));
  c.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(server.url).origin)errors.push("external")});
  const ready=async()=>{
    await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
    await p.locator('#result-panel[data-state="done"]').waitFor();
    assert.equal((await p.innerText("#app-build")).trim(),app.slice(0,8));
    assert.equal(await p.evaluate(()=>navigator.onLine),false);
  };
  await p.goto(server.url);
  await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
  await c.setOffline(true);await server.stop();closed=true;
  await p.reload();await ready();
  const code='export const test = "Žluťoučký 🐎";';
  await p.fill("#source","// untouched draft");
  const bytes=makeZip([{name:"sample.js",deflate:true,content:code}]);
  await p.evaluate(({code,bytes,phase})=>{
    const f=new File([new Uint8Array(bytes)],"same.zip",{type:"application/zip"});
    const stats=window.stats={reads:0,correct:0,scans:0,inventories:0,live:0};
    window.confirm=m=>m.startsWith("Discard the current ZIP analysis");
    window.Worker=class extends window.Worker{
      constructor(u,o){
        super(u,o);
        if(!o?.name?.startsWith("sentinel-ir-archive"))return;
        this.watch=true;stats.live++;
        this.addEventListener("message",({data})=>{
          if(data.type==="source"){stats.reads++;if(data.source===code)stats.correct++}
          if(data.type==="inventory")stats.inventories++;
          if(data.type==="batch-done")stats.scans++;
        });
      }
      terminate(){if(this.watch){this.watch=false;stats.live--} super.terminate()}
    };
    document.querySelector("#archive-auto").checked=phase!=="inventory";
    window.pick=()=>{
      const dt=new DataTransfer();dt.items.add(f);
      const input=document.querySelector("#archive-input");input.files=dt.files;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    };
    window.workFile=f;
    window.pick();
  },{code,phase,bytes:[...bytes]});
  await p.locator(phase==="inventory"?'#archive-panel[data-state="done"]':'#archive-panel[data-scan="finished"]').waitFor();
  if(phase==="preview"){
    if(!await p.locator("#archive-detail").evaluate(el=>el.open))await p.click("#archive-detail-title");
    await p.locator("#archive-list .archive-view-ir").first().click();
  }
  const rows=[];
  await p.waitForTimeout(16000); // release initial setup workers in both arms
  const snap=async label=>{
    const procs=memory().processes.filter(x=>x.name.includes("WebContent")).sort((a,b)=>b.rss-a.rss);
    assert.ok(procs.length);
    const rec={phase,label,pid:procs[0].pid,rss:procs[0].rss,processCount:procs.length,all:procs.map(x=>[x.pid,x.rss]),
      ...await p.evaluate(()=>({...window.stats,nodes:document.getElementsByTagName("*").length}))};
    rows.push(rec);console.log("SNAP",JSON.stringify(rec));
  };
  await snap("start");
  const t=performance.now();
  for(let block=0;block<4;block++){
    if(phase==="direct"){
      await p.evaluate(async block=>{
        // Real worker, same source and per-request budget without rendering responses.
        const w=new Worker(new URL("archive-analysis-worker.js",location.href),{name:"sentinel-ir-archive-analysis"});
        try{
          for(let index=0;index<128;index++){
            const batchId=128*block+index+1;
            await new Promise((ok,fail)=>{
              const timer=setTimeout(()=>fail(Error("direct timeout")),30000);
              let complete=false;
              w.onerror=()=>fail(Error("direct worker error"));
              w.onmessage=({data:r})=>{
                if(r.batchId!==batchId)return fail(Error("batch mismatch"));
                if(r.type==="batch-start")return;
                if(r.type==="batch-entry"){complete=r.status==="Complete";return;}
                clearTimeout(timer);
                if(r.type==="batch-done" && complete)ok();else fail(Error("incomplete batch"));
              };
              w.postMessage({type:"analyze-archive",file:window.workFile,batchId,completedIndices:[],remainingDetailBytes:2097152});
            });
          }
        }finally{w.terminate()}
      },block);
    }
    else await p.evaluate(async phase=>{
      const panel=document.querySelector("#archive-panel");
      const action=phase==="analysis"?"#archive-analyze":"#archive-open-source";
      const attr=phase==="preview"?"data-preview":phase==="analysis"?"data-scan":"data-state";
      const goal=phase==="preview"?"idle":phase==="analysis"?"finished":"done";
      for(let i=0;i<128;i++){
        await new Promise((ok,fail)=>{
          const timer=setTimeout(()=>fail(Error(phase+" deadline")),30000);
          const observer=new MutationObserver(()=>{
            if(panel.getAttribute(attr)!==goal)return;
            observer.disconnect();clearTimeout(timer);ok();
          });
          observer.observe(panel,{attributes:true,attributeFilter:[attr]});
          if(phase==="inventory")window.pick();else document.querySelector(action).click();
          if(panel.getAttribute(attr)!=="running")fail(Error("not started "+phase));
        });
        if(phase==="analysis"&&!document.querySelector("#archive-summary").textContent.includes("1 complete"))throw Error("incomplete");
      }
    },phase);
    await snap("block"+(block+1));
  }
  const last=rows.at(-1),elapsed=Math.round(performance.now()-t);
  assert.equal(last.reads,phase==="preview"?512:0);
  assert.equal(last.correct,last.reads);
  assert.equal(last.scans,(phase==="analysis"||phase==="direct")?513:phase==="inventory"?0:1);
  assert.equal(last.inventories,phase==="inventory"?513:1);
  await p.click("#archive-clear");
  await p.waitForSelector("#archive-panel[data-state=idle]",{state:"attached"});
  await p.evaluate(()=>{delete window.pick;delete window.workFile});
  await snap("clear");
  await p.waitForTimeout(5000);await snap("5s");
  await p.waitForTimeout(55000);await snap("60s");
  assert.equal(rows.at(-1).live,0);
  assert.equal(await p.inputValue("#source"),"// untouched draft");
  assert.equal(await p.innerText("#archive-report-identity"),"");
  await p.reload();await ready();assert.deepEqual(errors,[]);
  console.log("RESULT",JSON.stringify({app,phase,elapsed,pids:[...new Set(rows.map(r=>r.pid))],rss:rows.map(r=>r.rss),errors,offline:true}));
}finally{if(!closed)await server.stop();await browser.close()}
}
