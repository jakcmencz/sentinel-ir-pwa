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
const targetMs = mode==="endurance" ? (profile==="windows"?360000:3600000) : 0, targetRounds = Number(process.env.ROUNDS || 320);
const lane=process.env.LANE || "full", tag=process.env.TAG || lane;
assert(["full","solo","scan","inventory"].includes(lane));
assert(Number.isInteger(targetRounds) && targetRounds>=32 && targetRounds%16===0);
const reuse=process.env.DISPATCH==="reuse";
const isolated=["inventory","scan"].includes(lane);
let workMs=0;
const output = "test-results/" + profile + "-" + tag;
await mkdir(output,{recursive:true});

const dist = resolve(process.env.BUILD_DIR || "dist"), prefix = "/sentinel-ir-pwa/";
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
async function cycle({w=window,round,stage,lane}){
  if(!w.cycleForTest && typeof cycle==="function") w.cycleForTest=cycle;
  w.auditRound=round;
  const doc=w.document;
  const beforeRead=w.readTotalMs;
  const setStep=s=>{w.lastAuditStep=s;stage?.(s);};
  const get=sel=>doc.querySelector(sel);
  const check=(v,why)=>{if(!v)throw Error(w.lastAuditStep+" / "+why)};
  let polls=0,waited=0;
  const sleep=n=>new Promise(r=>{
    const since=performance.now();
    setTimeout(()=>{polls++;waited+=performance.now()-since;r();},n);
  });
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
    if(typeof WeakRef==="function") {
      const refs=w.weakFiles??=[];
      if(refs.length<96) refs.push(new WeakRef(f));
    }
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
    if(lane==="inventory" || lane==="scan"){
      get("#archive-auto").checked=lane==="scan";
      const timings=[];
      for(const i of [big?1:0,kind]){
        const before=performance.now();
        load(i);
        await wait(()=>get("#archive-panel").dataset.state==="done","inventory");
        if(lane==="scan"){
          if(i===1){await scan("partial"); pick("#archive-resume");}
          await scan("finished");
          check(get("#archive-summary").textContent.includes((i===1?"101":"2")+" complete"),"coverage");
          expect(archive,true);
        } else check(get("#archive-panel").dataset.scan==="idle","unexpected scan");
        timings.push(Math.round(performance.now()-before));
        pick("#archive-clear");
        check(!expected&&!wrong&&identity()===""&&!get("#archive-list li"),"reset");
      }
      return {scanMs:timings[0],replaceMs:timings[1],readMs:0,big,kind,overflow:doc.documentElement.scrollWidth>doc.documentElement.clientWidth+1};
    }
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
    return {polls,waited:Math.round(waited),readMs:Math.round(w.readTotalMs-beforeRead),scanMs,replaceMs,big,kind,overflow:doc.documentElement.scrollWidth>doc.documentElement.clientWidth+1};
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
  const segments=Object.fromEntries(["ms","scanMs","replaceMs","readMs"].map(k=>[k,windows.map(list=>mid(list.map(x=>x[k])))]));
  if(status==="running" && started) workMs=Math.floor(now()-started);
  const result={profile,lane,tag,reuse,status,app,mode,minRounds:targetRounds,workMs,step,workers,incidents,successful:points.length,completed,elapsedMs:started?Math.floor(now()-started):0,targetMs,errors,outside,downloads,overflows,secondary,
    big:points.filter(x=>x.big).length,boundary:points.filter(x=>x.kind>2).length,nav,segments,medianReadMs:mid(points.map(x=>x.readMs)),medianMs:mid(points.map(x=>x.ms)),
    p95Ms:points.map(p=>p.ms).sort((a,b)=>a-b)[Math.ceil(points.length*.95)-1],startUTC,endUTC:new Date().toISOString()};
  console.log("REPORT",JSON.stringify(result));
  await writeFile(output+"/summary.tmp",JSON.stringify({...result,samples,points}));
  await rename(output+"/summary.tmp",output+"/summary.json");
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
  await page.evaluate(()=>{const w=window;
    const RecentWorker=w.Worker;
    const history=w.auditHistory=[];w.readTotalMs=0;w.readCount=0;
    const meter=w.workerStats={created:0,batches:0,maxUse:0,late:0,terminated:0};
    w.Worker=class ObservedWorker extends RecentWorker {
      constructor(url,opts){
        super(url,opts);
        if(!opts?.name?.startsWith("sentinel-ir-archive"))return;
        this.job=opts.name;
        if(this.job==="sentinel-ir-archive-source"){
          meter.previewStarts=(meter.previewStarts||0)+1;
          meter.previewPath=new URL(url,location.href).pathname;
        }
        if(this.job==="sentinel-ir-archive-analysis")this.generation=++meter.created;
        this.addEventListener("message",({data:r})=>{
          if(r.type==="source"&&this.t0){
            w.readTotalMs+=performance.now()-this.t0;
            w.readCount++;
          }
          const row=this.active;
          if(!row)return;
          if(this.generation&&r.batchId!==row.id){meter.late++;return;}
          if(r.type==="batch-entry"){
            if(r.status!=="Complete")(row.notes??=[]).push([r.index,r.status,r.detail?.slice(0,100),r.engineStatus,r.compact?JSON.parse(r.compact).facts?.reason?.slice(0,140):null,r.parseLocation]);
            else row.complete=(row.complete||0)+1;
          }else row.type=r.type;
        });
        this.addEventListener("error",()=>{if(this.active)this.active.error=true});
      }
      postMessage(m,...args){
        if(this.job){
          if(this.job==='sentinel-ir-archive-source')this.t0=performance.now();
          const row=this.active={n:w.auditRound,job:this.job};
          if(this.generation){
            row.generation=this.generation;row.use=this.uses=(this.uses||0)+1;row.id=m.batchId;
            meter.batches++;meter.maxUse=Math.max(meter.maxUse,row.use);
          }
          history.push(row);if(history.length>10)history.shift();
        }
        return super.postMessage(m,...args);
      }
      terminate(){if(this.generation)meter.terminated++;super.terminate()}
    };

  });
  console.log("OFFLINE_START",profile,app,mode,targetMs);
  started=now();startUTC=new Date().toISOString();await save("running");
  let last=started, nextMap=900;
  const oldPids=new Set();
  do{
    const t=now();
    if(lane==="full" && completed%16===0){
      step="keyboard and second offline tab";
      const text="// keep across tabs "+completed;
      await page.fill("#source",text);
      await page.locator("#source").press("End");
      await page.keyboard.type("!");
      const other=await context.newPage();
      try{
        await setup(other);
        assert.notEqual(await other.inputValue("#source"),text+"!");
        await other.fill("#source","export const other = "+completed+";");
        await other.click("#analyze-button",{timeout:30000});await ready(other);
        assert.equal(await other.textContent("#archive-report-identity"),"");
      }catch(e){
        console.log("TAB_INCIDENT",completed,String(e).slice(0,200));
        throw e;
      }finally{await other.close();}
      await page.bringToFront();
      assert.equal(await page.inputValue("#source"),text+"!");
      assert.equal(await page.getAttribute("#result-panel","data-state"),"stale");
      secondary++;
    }
    step="same name, pending read and editor refusal";
    let row;
    try{
      row=await page.evaluate(reuse && completed ? arg=>window.cycleForTest(arg) : cycle,{round:completed,lane});
    }
    catch(e){
      const snapshot=await page.evaluate(()=>{
        const get=s=>document.querySelector(s),panel=get("#archive-panel");
        return {stage:window.lastAuditStep,state:panel.dataset.state,scan:panel.dataset.scan,preview:panel.dataset.preview,
          status:get("#archive-status").textContent.slice(0,200),sourceStatus:get("#archive-source-status").textContent.slice(0,140),
          summary:get("#archive-summary").textContent.slice(0,420),cache:get("#offline-status").dataset.cache,
          hasEdit:get("#source").value.endsWith("// přidáno během čtení"),history:window.auditHistory.map(r=>({...r,notes:r.notes?.slice(0,3)}))};
      }).catch(()=>null);
      incidents++;
      console.log("INCIDENT",JSON.stringify({completed,why:String(e).split("\\n")[0].slice(0,220),snapshot}));
      // Never pass a run with an incident. Resume only if the late edit is
      // present and the failed or incomplete report can be safely dismissed.
      if(snapshot?.stage!=="replace A with B during pending read"||!snapshot.hasEdit||!/(coverage B|scan finished)/.test(String(e)))throw e;
      const clean=await page.evaluate(()=>{
        const el=document.querySelector("#archive-clear");
        const old=window.confirm;
        window.confirm=msg=>msg.startsWith("Discard the current ZIP analysis");
        try{for(let i=0;i<2&&!el.hidden;i++)el.click();}finally{window.confirm=old;}
        return document.querySelector("#archive-review").hidden&&document.querySelector("#source").value.endsWith("// přidáno během čtení");
      });
      if(!clean||incidents>=20)throw e;
      completed++;continue;
    }
    if(row.overflow)overflows++;
    assert.equal(errors+outside+downloads,0);
    completed++;
    points.push({t:t-started,ms:Math.round(now()-t),...row});
    if(completed===1||completed%16===0){
      const m=memory();
      const p=m.processes?.filter(p=>p.name.includes("WebContent")).sort((a,b)=>b.rss-a.rss)[0];
      const rec={completed,sec:Math.floor((now()-started)/1000),nodeHeap:m.nodeHeap,pid:p?.pid,name:p?.name,rss:p?.rss,nodes:await page.evaluate(()=>document.getElementsByTagName("*").length)};
      Object.assign(rec,await page.evaluate(()=>({
        retained:(window.weakFiles||[]).filter(f=>f.deref()).length,
        tracked:window.weakFiles?.length, resources:performance.getEntriesByType("resource").length,
        timeOrigin:performance.timeOrigin, workers:window.workerStats.created,
        reads:window.readCount
      })));
      if(rec.pid){
        oldPids.add(rec.pid);
        if(rec.sec>=nextMap){
          nextMap+=2500;
          try {
            const lines=execFileSync("vmmap",["-summary",String(rec.pid)],{encoding:"utf8",timeout:10000,stdio:["ignore","pipe","pipe"]}).split("\n");
            rec.vm=lines.filter(x=>/^Physical footprint|^MALLOC|^JavaScript|^WebKit|^JIT|^VM_ALLOCATE|^TOTAL/.test(x.trim())).map(s=>s.trim().slice(0,200)).slice(0,30);
          } catch {rec.vm=null;}
        }
      }
      samples.push(rec);console.log("SAMPLE",JSON.stringify(rec));
    }
    if(completed===1||now()-last>60000){await save("running");last=now();}
  }while(completed<targetRounds || now()-started<targetMs || completed%16!==0);
  workMs=Math.floor(now()-started);
  workers=await page.evaluate(()=>({...window.workerStats,reads:window.readCount}));
  const summarize=rows=>Object.fromEntries(["ms","scanMs","replaceMs","readMs"].map(key=>[key,mid(rows.map(row=>row[key]))]));
  const eligible=points.slice(16).filter((_,i)=>i%16!==0);
  assert(eligible.length);
  console.log("BLOCK",JSON.stringify({profile,lane,tag,app,cycles:points.length,secondary,workers,
    first:summarize(eligible.slice(0,45)),last:summarize(eligible.slice(-45)),
    warm:summarize(eligible),warmP95:eligible.map(p=>p.ms).sort((a,b)=>a-b)[Math.ceil(eligible.length*.95)-1],
    firstRSS:mid(samples.slice(1,5).map(x=>x.rss)),lastRSS:mid(samples.slice(-4).map(x=>x.rss))}));
  if(process.platform==="darwin"){
    await new Promise(resolve=>setTimeout(resolve,15000));
    const pid=samples.at(-1).pid;
    const final=memory().processes?.find(p=>p.pid===pid);
    console.log("QUIET",JSON.stringify({pid,rss:final?.rss,retained:await page.evaluate(()=>(window.weakFiles||[]).filter(f=>f.deref()).length)}));
  }
  step="final reload";
  await page.evaluate(()=>{
    for(const n of ["beforeunload","pagehide"])addEventListener(n,()=>console.log("stage-"+n),{once:true});
  });
  const start=now(),mark=n=>{nav[n]??=Math.round(now()-start)};
  page.on("console",m=>{if(m.text().startsWith("stage-"))mark(m.text())});
  page.on("request",r=>{if(r.isNavigationRequest())mark("request")});
  page.on("response",r=>{if(r.request().isNavigationRequest())mark("response")});
  page.once("domcontentloaded",()=>mark("dom"));
  page.once("load",()=>mark("load"));
  try{
    await page.reload({timeout:30000});
  }catch(error){
    // Leave the original 30 s decision intact. If a late load arrives,
    // collect the navigation timing once, without retrying the navigation.
    mark("failedDeadline");
    console.log("FAIL reload deadline",JSON.stringify(nav));
    for(let i=0;i<60&&!nav.load&&!page.isClosed();i++)await new Promise(r=>setTimeout(r,1000));
    throw error;
  }
  await ready(page);mark("ready");
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.equal(await page.textContent("#archive-report-identity"),"");
  assert.equal(errors+outside+downloads,0);
  assert.ok(completed>=4&&now()-started>=targetMs);
  assert.equal(incidents,0,"Unresolved incidents in the measured workload");
  assert.equal(overflows,0);
  assert.equal(workers.late,0);
  assert.equal(workers.reads,isolated?0:3*completed);
  assert.ok(completed>=targetRounds && workMs>=targetMs);
  assert.ok(workers.maxUse<=128 && (lane==="inventory"?workers.batches===0:workers.batches>=completed*2));

  if(!isolated)assert.ok(workers.previewStarts>0 && workers.previewStarts<completed);
  assert.equal(secondary,lane==="full"?Math.ceil(completed/16):0);
  if(process.platform==="darwin")assert(samples.every(x=>x.pid && x.rss>0));
  const periods=[];
  const span=profile==="windows"?60000:600000;
  for(let n=0;n<6;n++){
    const block=points.filter(p=>p.t>=span*n&&p.t<span*(n+1));
    const mem=samples.filter(p=>p.sec>=span*n/1000&&p.sec<span*(n+1)/1000&&p.rss);
    assert(block.length>=16,"Missing window");
    periods.push({n,count:block.length,...summarize(block),p95:block.map(x=>x.ms).sort((a,b)=>a-b)[Math.ceil(.95*block.length)-1],
      rss:mid(mem.map(x=>x.rss)),polls:mid(block.map(x=>x.polls)),waited:mid(block.map(x=>x.waited))});
  }
  const metrics={app,profile,tag,lane,reuse,workMs,completed,span,periods,pids:[...oldPids]};
  if(profile!=="windows"){
    const a=periods[1],b=periods[5];
    const valid=oldPids.size===1&&periods.every(v=>v.rss>0);
    const rise=b.rss-a.rss;
    const growing=periods.slice(2).every((v,i)=>v.rss>periods[i+1].rss);
    const slow=b.ms>1.10*a.ms||b.p95>1.15*a.p95;
    const review=!valid||rise>32||growing||slow;
    Object.assign(metrics,{valid,rise,growing,slow,assessment:review?"REVIEW":"WITHIN_PILOT_LIMITS"});
    if(review)console.log("::warning::WebKit performance requires review. See VERDICT and raw samples.");
  }
  if(profile!=="windows" && process.env.GITHUB_STEP_SUMMARY){
    const {appendFile}=await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY,"## WebKit · "+tag+" · "+metrics.assessment+"\n\n"+
      "Compare minutes 10–20 with 50–60. Review RSS growth above 32 MiB, strictly rising medians, median time up over 10%, p95 up over 15%, or inconsistent PID. Functional completion alone does not clear performance.\n\n"+
      "|Minutes|Cycles|Median ms|p95 ms|WebContent RSS MiB|\n|---|---:|---:|---:|---:|\n"+
      periods.map(x=>"|"+[x.n*10+"–"+(x.n+1)*10,x.count,x.ms,x.p95,x.rss].join("|")+"|").join("\n")+"\n");
  }
  console.log("VERDICT",JSON.stringify(metrics));
  await writeFile(output+"/metrics.json",JSON.stringify(metrics));
  await save("passed");
}catch(e){await save("failed");throw e}
finally{if(!stopped)await server.stop();await browser?.close();}
