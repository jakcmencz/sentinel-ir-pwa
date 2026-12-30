// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, webkit, firefox, devices } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

const [profile, mode = "smoke", phase = "reload"] = process.argv.slice(2);
const profiles = {
  desktop: [chromium, {viewport:{width:1280,height:800}}],
  windows: [chromium, {viewport:{width:1366,height:768}}],
  linux: [firefox, {viewport:{width:1440,height:900}}],
  macos: [webkit, {viewport:{width:1280,height:800}}],
  android: [chromium, devices["Pixel 7"]],
  iphone: [webkit, devices["iPhone 13"]]
};
if (!Object.hasOwn(profiles,profile) || !["smoke","pages","endurance"].includes(mode))
  throw Error("Use desktop, android or iphone, followed by smoke, pages or endurance and a phase");
const [engine, options] = profiles[profile];
const targetMs = mode === "endurance" ? 19_800_000 : 0;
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

// Holding a write until a chosen UI event makes the ordering reproducible on
// fast and slow machines. Never replace the clipboard on the host computer.
function installProbes() {
  const probe = window.probe = {writes:[], downloads:[], pending:null, hold:false};
  Object.defineProperty(navigator,"clipboard",{value:{writeText: async text => {
    probe.writes.push(JSON.parse(text));
    if (probe.hold) await new Promise((resolve,reject) => {
      probe.pending = fail => {
        probe.pending=null;
        probe.hold=false;
        if (fail) reject(new DOMException("Test cancellation", "NotAllowedError"));
        else resolve();
      };
    });
  }}});
  document.addEventListener("click", event => {
    if (event.target instanceof HTMLAnchorElement && event.target.download) {
      event.preventDefault();
      probe.downloads.push(event.target.download);
    }
  },true);
}

function fixture(label,count) {
  const files = Array.from({length:count}, (_,i) => ({
    name:"synthetic_"+label+"/item-"+i+".js", content:"export const sample_"+label+" = "+i+";"
  }));
  return {name:"same-name.zip",mimeType:"application/zip",buffer:makeZip(files)};
}
const first = fixture("A",101), second = fixture("B",2);
const server = mode==="pages" ? {url:"https://jakcmencz.github.io/sentinel-ir-pwa/", stop: async()=>{}} : await serveBuild();
let browser, stopped = false, started, completed=0, step="setup", longestMs=0;
import {execFileSync} from "node:child_process";
let startedUTC;
const incidents=[];
function memory(){
  const m=process.memoryUsage();
  const mb=bytes=>Math.round(bytes/1048576);
  const out={nodeRSS:mb(m.rss),nodeHeap:mb(m.heapUsed),webkitCount:0,webkitRSS:0,maxWebRSS:0};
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
let outside=0, errors=0, downloads=0;
const app=process.env.APP_REVISION;
const samples=[];
let markers={};
function mark(k,t) {markers[k]=Math.round(performance.now()-t);}
function breakdown() {
  const values=(list,k)=>list.map(x=>x[k]).filter(Number.isFinite).sort((a,b)=>a-b);
  const mid=(list,k)=>{const a=values(list,k);return a[Math.floor(a.length/2)]??null;};
  const result={};
  for (const k of ["analyze","reload","loadToReady","scan100","scan101","scan2","mainFirst100","resumeClick","remaining"]) result[k]=[mid(times.filter(x=>x.t<600000),k),mid(times.filter(x=>x.t>=(targetMs||600000)-600000 && x.t<(targetMs||600000)),k)];
  return result;
}
function healthy() {
  assert.deepEqual({outside,errors,downloads},{outside:0,errors:0,downloads:0});
}
// Keep one timing sample per completed round, without recording user content.
const times=[];
function timings() {
  const values = times.map(x=>x.ms).sort((a,b)=>a-b);
  const median = list=>list.length?list.sort((a,b)=>a-b)[Math.floor(list.length/2)]:null;
  const period = 600_000;
  const windowEnd = targetMs || period;
  return {medianMs:median(values),p95Ms:values[Math.ceil(.95*values.length)-1]??null,
    firstWindowMs:median(times.filter(x=>x.t<period).map(x=>x.ms)),
    lastWindowMs:median(times.filter(x=>x.t>=windowEnd-period && x.t<windowEnd).map(x=>x.ms))};
}
async function record(status) {
  const summary = {profile,phase,app,mode,status,step,completed,startedUTC,endedUTC:new Date().toISOString(),targetMs,
    elapsedMs:started===undefined?0:Math.floor(performance.now()-started),
    longestMs,outside,errors,downloads,incidents,...(status==="running"?{}:{...timings(),segments:breakdown(),samples}),revision:process.env.GITHUB_SHA ?? "local"};
  await writeFile(output+"/summary.json",JSON.stringify(summary,null,2)+"\n");
  if (status!=="running" || completed%200===0) console.log(JSON.stringify(summary));
}

try {
  browser = await engine.launch();
  const context = await browser.newContext({...options,serviceWorkers:"allow"});
  await context.addInitScript(installProbes);
  let page = await context.newPage();
  const primary=page;
  primary.on("crash",()=>console.log("PRIMARY CRASH",completed,step,memory()));
  console.log("ENGINE",profile,process.platform,browser.version());
  const origin = new URL(server.url).origin;
  context.on("request", r=>{
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==origin) outside++;
  });
  let discard=null;
  function observe(page) {
  page.on("pageerror",()=>errors++);
  page.on("download",()=>downloads++);
  page.on("dialog", async d=>{
    if (d.type()==="beforeunload") await d.accept();
    else if (d.type()==="confirm" && d.message().startsWith("Discard the current ZIP analysis")) {
      const decision = discard;
      discard=null;
      if (decision===null) errors++;
      if (decision) await d.accept(); else await d.dismiss();
    } else { errors++; await d.dismiss(); }
  });
  }
  observe(page);
  // No ElementHandles or predicate handles held between waits.
  const waitVisible = (target,selector,options)=>target.locator(selector).first().waitFor(options);
  const condition = async (target,...params)=>{const h=await target.waitForFunction(...params);await h.dispose();};
  const press = selector=>!options.hasTouch ? page.click(selector) : page.tap(selector);
  const scan = state=>waitVisible(page,'#archive-panel[data-scan="'+state+'"]',{timeout:45000});
  let receipt = page.locator("#archive-report-status");
  const ready = () => waitVisible(page,'#offline-status[data-cache="ready"]',{timeout:60000});
  async function counts(writes) {
    assert.deepEqual(await page.evaluate(()=>[probe.writes.length,probe.downloads.length]),[writes,0]);
  }
  async function visibleReceipt(pattern) {
    assert.match(await receipt.innerText(),pattern);
    await condition(page,()=>{
      const r=document.querySelector("#archive-report-status").getBoundingClientRect();
      const help=document.querySelector(".assistant-launch");
      const b=help.getBoundingClientRect();
      const covered=b.width && getComputedStyle(help).visibility==="visible"
        && b.top<r.bottom && b.bottom>r.top && b.left<r.right && b.right>r.left;
      return !covered && r.height>0 && r.top>=-1 && r.bottom<=innerHeight+1;
    },null,{timeout:5000});
  }
  async function locked() {
    assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
    assert.ok(await page.isHidden(".mcp-integration"));
  }
  async function holdCopy(type) {
    await page.evaluate(()=>{probe.hold=true;});
    await press("#archive-copy-"+type);
    await condition(page,()=>!!probe.pending);
    assert.ok(await page.isDisabled("#archive-copy-agent"));
    return page.evaluate(()=>probe.writes.at(-1));
  }
  async function settle(fail) {
    await page.evaluate(fail=>probe.pending(fail),fail);
    await condition(page,()=>!document.querySelector("#archive-copy-agent").disabled);
  }
  async function lookup(report,stale) {
    const lookup = page.locator("#archive-report-lookup");
    if (!await lookup.evaluate(el=>el.open)) await press("#archive-report-lookup > summary");
    await page.fill("#archive-report-reference",report.analysisId+"/"+report.revision+"/#1");
    await press("#archive-report-open");
    assert.match(await page.innerText("#archive-lookup-status"),
      stale ? /different analysis or revision/ : /Showing entry #1/);
    if (stale) assert.ok(await page.isHidden("#archive-ir-detail"));
    else assert.equal(await page.textContent("#archive-ir-title"),"synthetic_B/item-0.js");
  }
  async function round(index) {
    const replace = index%2===1, fail = index%4>=2;
    step="offline reload";
    if (completed<4) console.log({round:index+1,replace,rejectAgentWrite:fail});
    const begin=performance.now();
    await page.reload();
    mark("reload",begin);
    await ready();
    await waitVisible(page,'#result-panel[data-state="done"]');
    mark("loadToReady",begin);
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await locked();
    await counts(0);
    assert.equal(await page.textContent("#archive-report-identity"),"");

    step="edit and scan first batch";
    const draft="const unsaved_draft = "+index+";";
    await page.fill("#source",draft);
    const input=performance.now();
    await page.setInputFiles("#archive-input",first);
    await scan("partial");
    mark("scan100",input);
    const a=await holdCopy("report");
    assert.equal(a.coverage.analyzed,100);
    assert.equal(a.coverage.skippedByBudget,1);
    assert.equal(a.revision,1);
    assert.equal(a.files[0].path,"synthetic_A/item-0.js");

    step="cancel permission during pending write";
    await press("#archive-download-agent");
    await waitVisible(page,"#permission-dialog");
    assert.ok(await page.isDisabled("#permission-accept"));
    const rotate = options.hasTouch && replace;
    const size = page.viewportSize();
    if (rotate) await page.setViewportSize({width:size.height,height:size.width});
    if (!options.hasTouch && replace) await page.keyboard.press("Escape");
    else await press("#permission-decline");
    await waitVisible(page,"#permission-dialog",{state:"detached"});
    await settle(!fail);
    await locked();
    await counts(1);
    await visibleReceipt(/No agent download started/);

    if (rotate) {
      step="return to portrait after refusal";
      await page.setViewportSize(size);
      await visibleReceipt(/No agent download started/);
    }

    step="change mind about replacing the ZIP";
    discard=false;
    await page.setInputFiles("#archive-input",second);
    assert.equal(discard,null);
    assert.ok((await page.innerText("#archive-report-identity")).includes(a.analysisId));
    assert.ok(await page.isVisible("#archive-resume"));
    assert.equal(await page.inputValue("#source"),draft);

    step="accept without exporting";
    await press("#archive-copy-agent");
    await page.check("#permission-check");
    await press("#permission-accept");
    await waitVisible(page,"#permission-dialog",{state:"detached"});
    await visibleReceipt(/No agent copy made.*private paths/);
    await counts(1);

    step="explicit copy before interruption";
    const old=await holdCopy("agent");
    assert.equal(old.coverage.inspected,a.coverage.analyzed);
    assert.equal(old.analysisId,a.analysisId);
    assert.equal(old.revision,a.revision);
    assert.doesNotMatch(JSON.stringify(old),/synthetic_|sample_|same-name/);
    step=replace?"replace ZIP during copy":"continue batch during copy";
    if (replace) {
      discard=true;
      await page.setInputFiles("#archive-input",second);
      assert.equal(discard,null);
    } else await press("#archive-resume");
    await scan("finished");
    assert.ok(await page.isDisabled("#archive-copy-agent"));
    await settle(fail);
    await counts(2);
    assert.doesNotMatch(await receipt.textContent(),/summary copied|Clipboard unavailable/);
    if (!fail) assert.match(await receipt.textContent(),/earlier copy finished/);

    step="fresh copy at the viewport edge";
    await page.locator("#archive-copy-agent").evaluate(el=>{
      el.scrollIntoView({block:"end",behavior:"instant"});
      window.scrollBy(0,8);
    });
    await press("#archive-copy-agent");
    await condition(page,()=>document.querySelector("#archive-report-status").textContent.includes("Path-free agent summary copied"));
    await counts(3);
    await visibleReceipt(/Path-free agent summary copied/);
    step="stale reference";
    const current=await page.evaluate(()=>probe.writes.at(-1));
    assert.equal(current.coverage.inspected,replace?2:101);
    assert.equal(current.revision,replace?1:2);
    assert.equal(current.analysisId===old.analysisId,!replace);
    assert.doesNotMatch(JSON.stringify(current),/synthetic_|sample_|same-name/);
    await lookup(old,true);
    if (replace) await lookup(current,false);
    assert.equal(await page.inputValue("#source"),draft);
    step="clear ZIP and preserve editor";
    discard=true;
    await press("#archive-clear");
    assert.equal(discard,null);
    assert.equal(await page.textContent("#archive-report-identity"),"");
    assert.ok(await receipt.isHidden());
    assert.equal(await page.inputValue("#source"),draft);
    await counts(3);
    healthy();
  }
  let fixedDocument;
  async function sessionRound(i) {
    step="same document / edit";
    if(i===0) fixedDocument=await page.evaluateHandle(()=>document);
    assert.ok(await fixedDocument.evaluate(d=>d===document));
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await locked();
    const draft=Array.from({length:i%4===0?240:12},(_,k)=>"export const sample_"+i+"_"+k+" = "+k+";").join("\n");
    await page.fill("#source",draft);
    await waitVisible(page,'#result-panel[data-state="stale"]');
    if(i%4===0) {
      step="fullscreen and return";
      const size=page.viewportSize();
      await press("#editor-fullscreen-button");
      await waitVisible(page,"#source-fullscreen-close");
      if(options.hasTouch){
        await page.setViewportSize({width:size.height,height:size.width});
        await condition(page,()=>{const b=document.querySelector("#source-fullscreen-close").getBoundingClientRect();return b.width && b.x>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1;});
      }
      await press("#source-fullscreen-close");
      if(options.hasTouch) await page.setViewportSize(size);
      await waitVisible(page,"#source-fullscreen-close",{state:"hidden"});
      assert.equal(await page.inputValue("#source"),draft);
    }
    step="local analysis and tabs";
    const t=performance.now();
    await press("#analyze-button");
    await waitVisible(page,'#result-panel[data-state="done"]');
    mark("analyze",t);
    const tab=["facts","size","ir","signals"][i%4];
    await press("#tab-button-"+tab);
    assert.equal(await page.getAttribute("#tab-button-"+tab,"aria-selected"),"true");
    assert.ok(await page.isVisible("#tab-"+tab));
    const unsaved=draft+"\n// edit "+i;
    await page.fill("#source",unsaved);
    await waitVisible(page,'#result-panel[data-state="stale"]');
    if (i%4===1) {
      step="offline guide and language";
      await press(".assistant-help");
      const panel=page.locator("#assistant-panel");
      await panel.waitFor({state:"visible"});
      if(await panel.getAttribute("lang")!=="cs") await panel.getByRole("button",{name:"Česky",exact:true}).click();
      await page.fill("#assistant-question","porovnat dva zipy");
      await page.press("#assistant-question","Enter");
      assert.match(await panel.innerText(),/Jak porovnat dva ZIPy/);
      await panel.getByRole("button",{name:"English",exact:true}).click();
      await panel.getByRole("button",{name:"Close guide",exact:true}).click();
      await panel.waitFor({state:"hidden"});
      assert.equal(await page.inputValue("#assistant-question"),"");
    }
    if(i%4===2) {
      step="refuse permission after switching language";
      await press("#enable-ai");
      await waitVisible(page,"#permission-dialog");
      await page.selectOption("#permission-language","cs");
      await page.check("#permission-check");
      await page.selectOption("#permission-language","ar");
      assert.ok(await page.isDisabled("#permission-accept"));
      assert.ok(!await page.isChecked("#permission-check"));
      await press("#permission-decline");
      await waitVisible(page,"#permission-dialog",{state:"detached"});
      await locked();
    }
    if(i%12===3) {
      step="offline second tab while drafting";
      const other=await context.newPage();
      let crashed=false;
      other.on("crash",()=>{crashed=true;console.log("SECONDARY CRASH",completed,step,memory());});
      try{
        observe(other);
        await other.goto(server.url);
        await waitVisible(other,'#offline-status[data-cache="ready"]');
        await waitVisible(other,'#result-panel[data-state="done"]');
        assert.equal(await other.getAttribute("#local-ai-status","data-state"),"locked");
        assert.notEqual(await other.inputValue("#source"),unsaved);
        const original=page;
        try {
          page=other;
          receipt=page.locator("#archive-report-status");
          await round(Math.floor(i/12));
          await page.reload();await ready();await locked();await counts(0);
        } finally {
          page=original;receipt=page.locator("#archive-report-status");
        }
      }catch(e){
        if(!crashed&&!/Page crashed/.test(String(e)))throw e;
        assert.equal(page,primary);
        assert.ok(await fixedDocument.evaluate(d=>d===document));
        assert.equal(await primary.inputValue("#source"),unsaved);
        incidents.push({completed,step,ms:Math.round(performance.now()-started),draftIntact:true});
        console.log("INCIDENT",JSON.stringify(incidents.at(-1)));
        discard=null;
      }finally{await other.close().catch(()=>{});await page.bringToFront();}
    }
    step="ZIP cancel clear and restore editor";
    const scanStart=performance.now();
    await page.setInputFiles("#archive-input",i%4===3 ? first:second);
    if(i%4===3) {
      await scan("partial");
      mark("mainFirst100",scanStart);
      const click=performance.now();
      await press("#archive-resume");
      mark("resumeClick",click);
    }
    const finish=performance.now();
    await scan("finished");
    if(i%4===3)mark("remaining",finish);
    mark(i%4===3 ? "scan101":"scan2",scanStart);
    const identity=await page.innerText("#archive-report-identity");
    assert.ok(identity.length);
    discard=false;
    await press("#archive-clear");
    assert.equal(discard,null);
    assert.equal(await page.innerText("#archive-report-identity"),identity);
    discard=true;
    await press("#archive-clear");
    assert.equal(discard,null);
    await waitVisible(page,"#archive-review",{state:"hidden"});
    assert.equal(await page.inputValue("#source"),unsaved);
    assert.equal(await page.getAttribute("#result-panel","data-state"),"stale");
    await counts(0);
    healthy();
  }
  await page.goto(server.url);
  await ready();
  if(app) assert.equal((await page.innerText("#app-build")).trim(),app.slice(0,8));
  await server.stop();
  stopped=true;
  await context.setOffline(true);
  await page.reload();
  await ready();
  await waitVisible(page,'#result-panel[data-state="done"]');
  await locked();
  startedUTC=new Date().toISOString();
  started=performance.now();
  await record("running");
  // Never finish halfway through the four combinations of ZIP and write outcome.
  do {
    const t=performance.now();
    markers={};
    if(phase==="reload") await round(completed); else await sessionRound(completed);
    completed++;
    const ms=Math.round(performance.now()-t);
    times.push({t:Math.floor(t-started),ms,...markers});
    if (completed===1 || completed%250===0) {
      const row=await page.evaluate(()=>({nodes:document.getElementsByTagName("*").length,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,workers:navigator.serviceWorker.controller!==null}));
      Object.assign(row,memory(),{pages:context.pages().length,elapsedMs:Math.round(performance.now()-started)});
      samples.push({completed,...row});
      console.log("CHECKPOINT",completed,JSON.stringify(row));
    }
    longestMs=Math.max(longestMs,ms);
    await record("running");
  } while (completed%4 || performance.now()-started<targetMs);
  step="verify final reload";
  if (phase==="session") assert.ok(await fixedDocument.evaluate(d=>d===document));
  await page.evaluate(()=>{
    for(const n of ["beforeunload","pagehide"])addEventListener(n,()=>console.log("stage-"+n),{once:true});
  });
  const nav={},start=performance.now(),markReload=n=>{nav[n]??=Math.round(performance.now()-start);console.log("FINAL NAV",n,nav[n])};
  page.on("console",m=>{if(m.text().startsWith("stage-"))markReload(m.text())});
  page.on("request",r=>{if(r.isNavigationRequest())markReload("request")});
  page.on("response",r=>{if(r.request().isNavigationRequest())markReload("response")});
  page.once("domcontentloaded",()=>markReload("dom"));
  page.once("load",()=>markReload("load"));
  try{
    await page.reload({timeout:30000});
  }catch(error){
    // Leave the original 30 s decision intact. If a late load arrives,
    // collect the navigation timing once, without retrying the navigation.
    markReload("failedDeadline");
    console.log("FAIL reload deadline",JSON.stringify(nav));
    for(let i=0;i<60&&!nav.load&&!page.isClosed();i++)await new Promise(r=>setTimeout(r,1000));
    throw error;
  }
  console.log("FINAL LOAD",nav.load);
  await ready();
  await locked();
  await counts(0);
  healthy();
  if(targetMs) assert.ok(performance.now()-started>=targetMs);
  await record(incidents.length?"completed_with_incidents":"passed");
  if(incidents.length)process.exitCode=1;
} catch (error) {
  await record("failed");
  throw error;
} finally {
  if (!stopped) await server.stop();
  await browser?.close();
}
