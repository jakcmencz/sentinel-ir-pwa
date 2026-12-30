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
const first = fixture("B",2),large=fixture("A",101);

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
  await page.evaluate(b=>{
    window.data=Uint8Array.from(atob(b),c=>c.charCodeAt(0));
    window.pick=()=>{
      const dt=new DataTransfer();
      dt.items.add(new File([data],"same-name.zip",{type:"application/zip"}));
      const el=document.querySelector("#archive-input");el.files=dt.files;el.dispatchEvent(new Event("change",{bubbles:true}));
    };
    window.testWorker=async kind=>{
      const inventory=kind.startsWith("inventory");
      const w=window.cachedWorker||new Worker(inventory?"archive-worker.js":"archive-analysis-worker.js");
      if(kind==="inventoryReuse")window.cachedWorker=w;
      await new Promise((ok,fail)=>{
        const id=setTimeout(()=>fail(Error("worker timeout")),20000);
        let n=0;
        w.onerror=()=>fail(Error("worker error"));
        w.onmessage=({data:r})=>{
          if(r.type==="batch-entry"&&r.status==="Complete")n++;
          if(r.type.includes("error"))fail(Error("worker reply error"));
          if(r.type==="inventory"||r.type==="batch-done"){
            clearTimeout(id);if((inventory?r.files.length:n)!==2)fail(Error("wrong count"));else ok();
          }
        };
        w.postMessage({type:inventory?"inventory":"analyze-archive",file:new File([data],"same-name.zip",{type:"application/zip"})});
      });
      w.onmessage=w.onerror=null;
      if(!window.cachedWorker)w.terminate();
    };
  },first.buffer.toString("base64"));
  await page.click("#tab-button-facts");
  const input="#archive-input";
  memory(0);
  for(let i=1;i<=rounds;i++){
    const t=now();
    if(mode==="editor"){
      await page.fill("#source","export const item = "+i+";");
      await page.locator('#result-panel[data-state="stale"]').waitFor();
      await page.click("#analyze-button");await ready(page);
    }else if(mode==="native"||mode==="direct"){
      const big=i%4===0;
      if(mode==="native")await page.setInputFiles(input,big?large:first);
      else await page.evaluate(()=>window.pick());
      if(big){
        await page.locator('#archive-panel[data-scan="partial"]').waitFor();
        await page.click("#archive-resume");
      }
      await page.locator('#archive-panel[data-scan="finished"]').waitFor();
      assert.match(await page.innerText("#archive-summary"),big?/101 complete/:/2 complete/);
      await page.evaluate(()=>document.querySelector("#archive-clear").click());
      await page.locator("#archive-review").waitFor({state:"hidden"});
    }else if(mode==="chooser"){
      if(i===1)await page.evaluate(()=>{
        const e=document.createElement("input");e.type="file";e.id="probe-input";e.hidden=true;document.body.append(e);
      });
      await page.setInputFiles("#probe-input",first);
      assert.equal(await page.evaluate(()=>{const e=document.querySelector("#probe-input");const n=e.files.length;e.value="";return n;}),1);
    }else await page.evaluate(kind=>window.testWorker(kind),mode);
    stats.push(Math.round(now()-t));
    if(i===1||i%100===0||i===rounds)memory(i);
    if(errors||outside)throw Error("unexpected browser event");
  }
  await page.evaluate(()=>{window.cachedWorker?.terminate();window.cachedWorker=null;});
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
    page.once("load",()=>mark("load"));
    try{await page.reload({timeout:30000});}
    catch(e){mark("failedDeadline");for(let j=0;j<60&&!nav.load&&!page.isClosed();j++)await new Promise(r=>setTimeout(r,1000));throw e;}
    await ready(page);mark("ready");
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
