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
  await p.setInputFiles("#archive-input",{name:"same.zip",mimeType:"application/zip",buffer:makeZip([{name:"sample.js",deflate:true,content:code}])});
  await p.locator('#archive-panel[data-scan="finished"]').waitFor();
  if(!await p.locator("#archive-detail").evaluate(el=>el.open))await p.click("#archive-detail-title");
  await p.locator("#archive-list .archive-view-ir").first().click();
  await p.evaluate(code=>{
    const state=window.audit={opens:0,correct:0,declines:0,terminated:0,bad:0};
    window.confirm=message=>{
      if(message.startsWith("Replace the source currently in the editor"))state.declines++;
      else if(message.startsWith("Discard the current ZIP analysis"))return true;
      else state.bad++;
      return false;
    };
    window.Worker=class extends window.Worker {
      constructor(url,o){
        super(url,o);
        if(o?.name!=="sentinel-ir-archive-source")return;
        this.preview=true;
        state.opens++;
        this.addEventListener("message",({data})=>{
          if(data.type==="source" && data.name==="sample.js" && data.source===code)state.correct++;
          else state.bad++;
        });
      }
      terminate(){if(this.preview)state.terminated++;super.terminate();}
    };
  },code);
  console.log("STRESS",browser.version(),app);
  const started=performance.now(),segments=[];
  for(let block=0;block<40;block++){
    const row=await p.evaluate(async()=>{
      const el=document.querySelector("#archive-open-source"),status=document.querySelector("#archive-source-status");
      const times=[];
      for(let j=0;j<256;j++){
        const t=performance.now();
        await new Promise((ok,fail)=>{
          const observer=new MutationObserver(()=>{
            if(el.disabled)return;
            observer.disconnect();clearTimeout(timer);
            if(!status.textContent.startsWith("Editor unchanged"))fail(Error("unexpected response: "+status.textContent));
            else ok();
          });
          observer.observe(el,{attributes:true,attributeFilter:["disabled"]});
          const timer=setTimeout(()=>{observer.disconnect();fail(Error("deadline"));},22000);
          el.click();
        });
        times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {...window.audit,median:times[128],p95:times[243]};
    });
    const count=(block+1)*256;
    assert.equal(row.bad,0);assert.equal(row.correct,count);assert.equal(row.declines,count);
    assert.equal(row.opens,count/128);assert.equal(row.terminated,row.opens);
    assert.equal(await p.inputValue("#source"),"// untouched draft");
    const proc=memory().processes.filter(x=>x.name.includes("WebContent")).sort((a,b)=>b.rss-a.rss)[0];
    const sample={count,...row,pid:proc.pid,rss:proc.rss,ms:Math.round(performance.now()-started)};
    console.log("SUSTAINED",JSON.stringify(sample));segments.push(sample);
    assert.deepEqual(errors,[]);
  }
  await p.click("#archive-clear");
  await p.reload();await ready();
  assert.deepEqual(errors,[]);
  console.log("FINAL_OFFLINE_OK",new Set(segments.map(x=>x.pid)).size,"PID(s)");
}finally{if(!closed)await server.stop();await browser.close()}
