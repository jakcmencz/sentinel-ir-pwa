// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const targetMs = mode === "endurance" ? 7_200_000 : 0;
const output = "test-results/interruptions/" + profile;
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

function fixtures(){
  const build=(tag,count,padding=0)=>makeZip([
    {name:"src/same.js",content:'export const version = "'+tag+'";',deflate:true},
    ...Array.from({length:count-1},(_,i)=>({name:"src/part"+i+".js",content:"export const a="+i+";"})),
    ...(padding?[{name:"notes.dat",content:Buffer.alloc(padding)}]:[])
  ]);
  const big=(tag,extra)=>build(tag,2,2*1024*1024+extra-build(tag,2,1).length+1);
  return [build("A",2),build("A",101),build("B",2),big("B",0),big("B",1)].map(b=>b.toString("base64"));
}
async function cycle({w=window,round,stage}){
  w.auditRound=round;
  const doc=w.document;
  const setStep=s=>{w.lastAuditStep=s;stage?.(s);};
  const get=sel=>doc.querySelector(sel);
  const check=(v,why)=>{if(!v)throw Error(w.lastAuditStep+" / "+why)};
  const sleep=n=>new Promise(r=>setTimeout(r,n));
  const wait=async(fn,label,max=30000)=>{
    const start=performance.now();
    while(!fn()){check(performance.now()-start<max,label);await sleep(25);}
  };
  const pick=sel=>{
    const el=get(sel);check(el&&!el.disabled&&el.getClientRects().length,sel+" missing or disabled");
    el.scrollIntoView({block:"center",behavior:"instant"});el.click();
  };
  const input=(sel,value,type="input")=>{
    const el=get(sel);el.value=value;el.dispatchEvent(new w.Event(type,{bubbles:true}));
  };
  const load=i=>{
    const dt=new w.DataTransfer();
    const f=new w.File([w.samples[i]],"project.zip",{type:"application/zip"});
    if(i>2)check(f.size===2097152+i-3,"fixture size");
    dt.items.add(f);
    const el=get("#archive-input");el.files=dt.files;
    el.dispatchEvent(new w.Event("change",{bubbles:true}));
  };
  const scan=s=>wait(()=>get("#archive-panel").dataset.scan===s,"scan "+s,60000);
  const identity=()=>get("#archive-report-identity").textContent;
  const view=async()=>{
    pick("#archive-detail-title");
    await wait(()=>!!get("#archive-list .archive-view-ir"),"list");
    check(get("#archive-list .archive-name").textContent.includes("src/same.js"),"wrong item");
    pick("#archive-list .archive-view-ir");
    check(!get("#archive-ir-detail").hidden,"findings hidden");
  };
  const source=()=>get("#source").value;
  const dirty='// Rozpracováno č. '+round+' — 東京 📱\nexport const draft = '+round+';';
  const draft=dirty+'\n// přidáno během čtení';
  const big=round%4===0,kind=round%16===0?3:round%16===1?4:2;
  let expected=null,wrong=0;
  const expect=(what,yes)=>{check(!expected,"unanswered dialog");expected={what,yes};};
  const old=w.confirm;
  w.confirm=msg=>{
    const item=expected;expected=null;
    if(!item||!msg.startsWith(item.what)){wrong++;return false;}
    return item.yes;
  };
  const intact=()=>{check(!wrong&&!expected,"dialog mismatch");check(source()===draft,"lost edit");check(get("#result-panel").dataset.state==="stale","stale result not marked");};
  const archive="Discard the current ZIP analysis",editor="Replace the source currently in the editor";
  try{
    setStep("choose A");
    input("#source",dirty);
    const start=performance.now();
    load(big?1:0);
    if(big){
      await scan("partial");
      pick("#archive-detail-title");
      await wait(()=>!!get("#archive-list li"),"first rows");
      input("#archive-filter","analyzed","change");
      input("#archive-search","src/");
      pick("#archive-next");
      const first=get("#archive-list .archive-name").textContent;
      check(first.startsWith("Entry #26 "),"wrong initial page");
      pick("#archive-resume");await scan("finished");
      check(get("#archive-filter").value==="analyzed"&&get("#archive-search").value==="src/"&&get("#archive-list .archive-name").textContent===first,"page moved");
      check(get("#archive-summary").textContent.includes("101 complete"),"partial after resume");
      pick("#archive-prev");
      pick("#archive-list .archive-view-ir");
    }else{await scan("finished");await view();}
    const scanMs=Math.round(performance.now()-start);
    const a=identity();check(a.length>0,"identity A");
    setStep("type during pending read");
    pick("#archive-open-source");
    check(get("#archive-panel").dataset.preview==="running","not reading");
    input("#source",draft);
    await wait(()=>get("#archive-source-status").textContent.startsWith("Editor unchanged"),"stale read");
    intact();
    setStep("decline replacing report");
    expect(archive,false);load(kind);
    intact();check(identity()===a&&!get("#archive-ir-detail").hidden,"report changed on cancel");
    setStep("replace A with B during pending read");
    pick("#archive-open-source");
    check(get("#archive-panel").dataset.preview==="running","second read not pending");
    const sourceStarts=w.auditHistory.filter(r=>r.n===round&&r.job==="sentinel-ir-archive-source").length;
    check(sourceStarts===1,"stale worker already started");
    const second=performance.now();
    expect(archive,true);load(kind);
    await scan("finished");
    const replaceMs=Math.round(performance.now()-second);
    const b=identity();
    check(b.length>0&&a!==b,"reused identity");
    check(w.auditHistory.filter(r=>r.n===round&&r.job==="sentinel-ir-archive-source").length===1,"cancelled source launched");
    check(get("#archive-filter").value==="all"&&get("#archive-search").value===""&&!get("#archive-detail").open,"stale navigation");
    check(get("#archive-summary").textContent.includes("2 complete"),"coverage B");
    intact();await view();
    setStep("refuse editor overwrite");
    expect(editor,false);pick("#archive-open-source");
    await wait(()=>!expected&&get("#archive-panel").dataset.preview!=="running","refusal");intact();
    check(identity()===b,"identity changed");
    setStep("accept B explicitly");
    expect(editor,true);pick("#archive-open-source");
    await wait(()=>!expected&&get("#result-panel").dataset.state==="done","source B analysis");
    check(source()==='export const version = "B";',"wrong source");
    check(!wrong&&identity()===b,"unexpected dialog or changed report");
    setStep("clear report and verify B");
    expect(archive,true);pick("#archive-clear");
    check(!wrong&&!expected&&get("#archive-review").hidden&&identity()==="","report not cleared");
    check(get("#local-ai-status").dataset.state==="locked"&&get("#mcp-gate").hidden===false,"permission changed");
    check(!get("#archive-list li")&&source()==='export const version = "B";',"residual state");
    check(doc===w.document,"document replaced");
    return {scanMs,replaceMs,big,kind,overflow:doc.documentElement.scrollWidth>doc.documentElement.clientWidth+1};
  }finally{w.confirm=old;}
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

const app=process.env.APP_REVISION||"local";
const server=await serveBuild(),origin=new URL(server.url).origin;
let browser,stopped=false,started,completed=0,errors=0,outside=0,downloads=0,overflows=0,secondary=0;
let workers;
const nav={},points=[],samples=[];
const mid=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)]??null;
const now=()=>performance.now();
let step="setup",startUTC,incidents=0;
async function save(status){
  const windowEnd=targetMs||600000;
  const windows=[points.filter(x=>x.t<600000),points.filter(x=>x.t>=windowEnd-600000&&x.t<windowEnd)];
  const segments=Object.fromEntries(["ms","scanMs","replaceMs"].map(k=>[k,windows.map(list=>mid(list.map(x=>x[k])))]));
  const result={profile,status,app,step,workers,incidents,successful:points.length,completed,elapsedMs:started?Math.floor(now()-started):0,targetMs,errors,outside,downloads,overflows,secondary,
    big:points.filter(x=>x.big).length,boundary:points.filter(x=>x.kind>2).length,nav,segments,medianMs:mid(points.map(x=>x.ms)),
    p95Ms:points.map(p=>p.ms).sort((a,b)=>a-b)[Math.ceil(points.length*.95)-1],startUTC,endUTC:new Date().toISOString()};
  console.log("REPORT",JSON.stringify(result));
  await writeFile(output+"/summary.json",JSON.stringify({...result,samples},null,2));
}
try{
  browser=await engine.launch();
  console.log("ENGINE",profile,process.platform,browser.version());
  const context=await browser.newContext(options);
  context.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==origin)outside++;});
  const setup=async p=>{
    p.on("pageerror",e=>{errors++;console.log("JS error",e.message)});
    p.on("crash",()=>{errors++;console.log("CRASH",completed)});
    p.on("download",()=>downloads++);
    p.on("dialog",async d=>{if(d.type()!=="beforeunload")errors++;await d.accept()});
    await p.goto(server.url);await ready(p);
  };
  const ready=async p=>{
    await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
    await p.locator('#result-panel[data-state="done"]').waitFor();
    assert.equal((await p.innerText("#app-build")).trim(),app.slice(0,8));
    assert.equal(await p.getAttribute("#local-ai-status","data-state"),"locked");
  };
  const page=await context.newPage();await setup(page);
  await server.stop();stopped=true;await context.setOffline(true);
  await page.reload();await ready(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await page.evaluate(arr=>{window.samples=arr.map(b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0)));},fixtures());
  page.on("console",m=>{if(m.text().startsWith("PROBE"))console.log(m.text())});
  const result=await page.evaluate(async()=>{
    const groups=[];
    let next=0;
    for(const limit of [1,128,128,1]){
      const group={limit,batches:0,complete:0,bad:0,badFirst:0,examples:[]};
      groups.push(group);
      let worker;
      try{
        for(let i=0;i<128;i++){
          if(i%limit===0){
            worker?.terminate();
            worker=new Worker(new URL("archive-analysis-worker.js",location.href),{name:"sentinel-ir-archive-analysis"});
          }
          const batchId=++next;
          await new Promise((ok,fail)=>{
            let entries=0;
            const timer=setTimeout(()=>fail(Error("timeout")),30000);
            worker.onmessage=({data:r})=>{
              if(r.batchId!==batchId)throw Error("wrong id");
              if(r.type==="batch-entry"){
                entries++;
                if(r.index===100&&r.status==="Skipped")return;
                if(r.status==="Complete")group.complete++;
                else{
                  group.bad++;if(!(i%limit))group.badFirst++;
                  if(group.examples.length<20)group.examples.push({i,index:r.index,status:r.status,detail:r.detail,reason:r.compact?JSON.parse(r.compact).facts?.reason:null,location:r.parseLocation});
                }
              }
              if(r.type==="batch-error")fail(Error("batch failed"));
              if(r.type==="batch-done"){
                clearTimeout(timer);
                if(entries!==101)fail(Error("entry count"));else ok();
              }
            };
            worker.onerror=()=>fail(Error("worker error"));
            worker.postMessage({type:"analyze-archive",batchId,file:new File([window.samples[1]],"project.zip",{type:"application/zip"})});
          });
          group.batches++;
        }
      }finally{worker?.terminate()}
      console.log("PROBE",JSON.stringify(group));
    }
    return groups;
  });
  console.log("REPORT",JSON.stringify({app,errors,downloads,outside,result}));
  assert.equal(errors+downloads+outside,0);
  assert.ok(result.every(x=>x.bad===0&&x.complete===12800));
}finally{if(!stopped)await server.stop();await browser?.close();}
