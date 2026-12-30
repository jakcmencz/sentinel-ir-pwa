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
const first = fixture("A",101);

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
    p.on("dialog",d=>d.accept());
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
  const init=async p=>p.evaluate((base64)=>{
    window.archiveBytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    window.ops={rows:0,redraws:0};
    new MutationObserver(list=>{
      for(const m of list){
        if(m.target.id==="archive-list")ops.rows+=m.addedNodes.length;
        if(m.target.id==="archive-summary")ops.redraws++;
      }
    }).observe(document.querySelector("#archive-panel"),{childList:true,subtree:true});
  },first.buffer.toString("base64"));
  await init(main);
  for(let i=1;i<=rounds;i++){
    const p=mode==="fresh"?await context.newPage():main;
    if(p!==main){await setup(p);await init(p);}
    let a=0,b=0,c=0;
    const t=now();
    if(mode==="workers"){
      const times=await p.evaluate(async()=>{
        const file=new File([window.archiveBytes],"same-name.zip",{type:"application/zip"});
        const run=(type,completedIndices=[])=>new Promise((resolve,reject)=>{
          const inventory=type==="inventory",w=new Worker(inventory?"archive-worker.js":"archive-analysis-worker.js");
          const start=performance.now();let n=0;
          const timer=setTimeout(()=>end("timeout"),45000);
          function end(reason){clearTimeout(timer);w.terminate();reason?reject(Error(reason)):resolve(Math.round(performance.now()-start));}
          w.onerror=()=>end("worker error");
          w.onmessage=({data})=>{
            if(data.type==="inventory")end(data.files.length!==101&&"inventory");
            if(data.type==="batch-entry"&&data.status==="Complete")n++;
            if(data.type==="batch-done")end(n!==(completedIndices.length?1:100)&&"wrong coverage");
            if(data.type.includes("error"))end("scan error");
          };
          w.postMessage({type,file,completedIndices});
        });
        return [await run("inventory"),await run("analyze-archive"),await run("analyze-archive",Array.from({length:100},(_,j)=>j))];
      });
      [a,b,c]=times;
    }else if(mode==="editor"){
      await p.fill("#source","export const item = "+i+";");
      await p.locator('#result-panel[data-state="stale"]').waitFor();
      await p.click("#analyze-button");await ready(p);
    }else{
      await p.setInputFiles("#archive-input",first);
      await p.locator('#archive-panel[data-scan="partial"]').waitFor({timeout:45000});
      a=Math.round(now()-t);
      const click=now();
      await p.click("#archive-resume");
      b=Math.round(now()-click);
      const done=now();
      await p.locator('#archive-panel[data-scan="finished"]').waitFor({timeout:45000});
      c=Math.round(now()-done);
      assert.match(await p.innerText("#archive-summary"),/101 complete/);
      await p.click("#archive-clear");
      await p.locator("#archive-review").waitFor({state:"hidden"});
    }
    const row={i,ms:Math.round(now()-t),a,b,c,...await p.evaluate(()=>{const o=window.ops;window.ops={rows:0,redraws:0};return o;})};
    stats.push(row);
    if(i===1||i%20===0||i===rounds)memory(i);
    if(p!==main)await p.close();
    if(errors||outside)throw Error("unexpected browser event");
  }
  const rel=now();
  await main.reload({timeout:30000});await ready(main);
  const reload=Math.round(now()-rel);
  const n=Math.max(1,Math.floor(rounds/4));
  const summary={label,mode,rounds,reload,errors,outside,metrics:{}};
  for(const key of ["ms","a","b","c","rows","redraws"]){
    const data=stats.map(x=>x[key]);
    summary.metrics[key]=[median(data.slice(0,n)),median(data.slice()),median(data.slice(-n))];
  }
  console.log("RESULT",JSON.stringify(summary));
}finally{
  await writeFile(out+label+"-"+mode+".json",JSON.stringify({stats,samples,errors,outside}));
  await browser?.close();
  if(!stopped)await server.stop();
}
