import { execFileSync } from 'node:child_process';
// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, webkit, devices } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

const [profile, mode = "smoke"] = process.argv.slice(2);
const profiles = {
  desktop: [chromium, {viewport:{width:1280,height:800}}],
  android: [chromium, devices["Pixel 7"]],
  iphone: [webkit, devices["iPhone 13"]]
};
if (!Object.hasOwn(profiles,profile) || !["smoke","two-hours","four-hours"].includes(mode))
  throw Error("Use desktop, android or iphone, followed by smoke, two-hours or four-hours");
const [engine, options] = profiles[profile];
const targetMs = mode === "four-hours" ? 14_400_000 : mode === "two-hours" ? 7_200_000 : 0;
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
const server = await serveBuild();
let browser, stopped = false, started, completed=0, step="setup", longestMs=0;
let outside=0, errors=0, downloads=0;
function healthy() {
  assert.deepEqual({outside,errors,downloads},{outside:0,errors:0,downloads:0});
}
// Keep one timing sample per completed round, without recording user content.
let workMs=0,startUTC;
const times=[];
let lastNav=null, lastDialog=null, dialogCount=0, crashCount=0;
const navTimes=[], scanTimes=[];
function stats(values) {
  const block = list => {
    const ordered=list.map(x=>x.ms).sort((a,b)=>a-b);
    return {count:ordered.length,median:ordered[Math.floor(ordered.length/2)]??null,
      p95:ordered[Math.ceil(ordered.length*.95)-1]??null};
  };
  return {all:block(values),first:block(values.filter(x=>x.at<600000)),
          last:block(values.filter(x=>x.at>=targetMs-600000))};
}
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
  const summary = {profile,mode,status,step,completed,targetMs,startUTC,workMs,app:process.env.APP_REVISION,
    lastNav,lastDialog,dialogCount,crashCount,
    ...(status==="running"?{}:{readyTimes:stats(navTimes),firstBatchTimes:stats(scanTimes)}),
    elapsedMs:started===undefined?0:Math.floor(performance.now()-started),
    longestMs,outside,errors,downloads,...(status==="running"?{}:timings()),revision:process.env.GITHUB_SHA ?? "local"};
  await writeFile(output+"/summary.tmp",JSON.stringify(summary,null,2)+"\n");
  await rename(output+"/summary.tmp",output+"/summary.json");
  if (status!=="running" || completed%50===0) console.log(JSON.stringify(summary));
}

try {
  browser = await engine.launch();
  const context = await browser.newContext({...options,serviceWorkers:"allow"});
  await context.addInitScript(installProbes);
  const page = await context.newPage();
  const origin = new URL(server.url).origin;
  context.on("request", r=>{
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==origin) outside++;
  });
  page.on("pageerror",()=>errors++);
  page.on("download",()=>downloads++);
  // Keep only the most recent navigation, and never capture clipboard or source.
  let pendingNav=false, tick=0;
  const mark=key=>{if(pendingNav)lastNav[key]??=Math.round(performance.now()-tick)};
  page.on("crash",()=>{crashCount++;errors++;mark("crash")});
  page.on("close",()=>mark("closed"));
  page.on("framedetached",frame=>{if(frame===page.mainFrame())mark("detached")});
  page.on("request",r=>{if(r.isNavigationRequest())mark("requested")});
  page.on("requestfailed",r=>{
    if(pendingNav && r.isNavigationRequest()){
      mark("failed");lastNav.failure=r.failure()?.errorText?.slice(0,100);
    }
  });
  page.on("response",r=>{
    if(pendingNav && r.request().isNavigationRequest()){
      mark("response");lastNav.http=r.status();lastNav.serviceWorker=r.fromServiceWorker();
    }
  });
  page.on("framenavigated",f=>{if(f===page.mainFrame())mark("committed")});
  page.on("domcontentloaded",()=>mark("dom"));
  page.on("load",()=>mark("loaded"));
  async function reloadOffline(){
    tick=performance.now();lastNav={cycle:completed};pendingNav=true;
    try{
      await page.reload({timeout:30000});
      await ready();
      mark("cacheReady");
      await page.locator('#result-panel[data-state="done"]').waitFor();
      mark("ready");
      navTimes.push({at:tick-started,ms:lastNav.ready});
    }catch(error){
      mark("aborted");
      console.log("RELOAD_INCIDENT",JSON.stringify({lastNav,crashCount,lastDialog,dialogCount}));
      throw error;
    }finally{pendingNav=false}
  }
  async function waitForCondition(...args){
    const handle=await page.waitForFunction(...args);
    await handle.dispose();
  }
  let discard=null;
  page.on("dialog", async d=>{
    lastDialog=d.type();dialogCount++;
    if (d.type()==="beforeunload"){mark("beforeUnload");await d.accept();mark("accepted")}
    else if (d.type()==="confirm" && d.message().startsWith("Discard the current ZIP analysis")) {
      const decision = discard;
      discard=null;
      if (decision===null) errors++;
      if (decision) await d.accept(); else await d.dismiss();
    } else { errors++; await d.dismiss(); }
  });
  const press = selector=>profile==="desktop" ? page.click(selector) : page.tap(selector);
  const scan = state=>page.locator('#archive-panel[data-scan="'+state+'"]').waitFor({timeout:45000});
  const receipt = page.locator("#archive-report-status");
  const ready = () => page.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
  async function counts(writes) {
    assert.deepEqual(await page.evaluate(()=>[probe.writes.length,probe.downloads.length]),[writes,0]);
  }
  async function visibleReceipt(pattern) {
    assert.match(await receipt.innerText(),pattern);
    await waitForCondition(()=>{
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
    await waitForCondition(()=>!!probe.pending);
    assert.ok(await page.isDisabled("#archive-copy-agent"));
    return page.evaluate(()=>probe.writes.at(-1));
  }
  async function settle(fail) {
    await page.evaluate(fail=>probe.pending(fail),fail);
    await waitForCondition(()=>!document.querySelector("#archive-copy-agent").disabled);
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
  async function checkSecondTab(draft) {
    step="open second offline tab";
    const other=await context.newPage();
    other.on("pageerror",()=>errors++);
    other.on("download",()=>downloads++);
    try {
      await other.goto(server.url);
      await other.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60_000});
      await other.locator('#result-panel[data-state="done"]').waitFor();
      assert.equal(await other.evaluate(()=>navigator.onLine),false);
      assert.notEqual(await other.inputValue("#source"),draft);
      await other.fill("#source","export const secondary = 1;");
      step="analyze in second offline tab";
      await other.locator("#analyze-button").click({timeout:30_000});
      await other.locator('#result-panel[data-state="done"]').waitFor();
      assert.equal(await other.textContent("#archive-report-identity"),"");
    } finally {
      await other.close();
      await page.bringToFront();
    }
    step="verify original offline draft";
    assert.equal(await page.inputValue("#source"),draft);
    assert.equal(await page.getAttribute("#result-panel","data-state"),"stale");
    healthy();
  }
  async function round(index) {
    const replace = index%2===1, fail = index%4>=2;
    step="offline reload";
    if (completed<4) console.log({round:index+1,replace,rejectAgentWrite:fail});
    await reloadOffline();
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await locked();
    await counts(0);
    assert.equal(await page.textContent("#archive-report-identity"),"");

    step="edit and scan first batch";
    const draft="const unsaved_draft = "+index+";";
    await page.fill("#source",draft);
    if (index%16===0) await checkSecondTab(draft);
    step="scan first batch";
    const scanStart=performance.now();
    await page.setInputFiles("#archive-input",first);
    await scan("partial");
    scanTimes.push({at:scanStart-started,ms:Math.round(performance.now()-scanStart)});
    const a=await holdCopy("report");
    assert.equal(a.coverage.analyzed,100);
    assert.equal(a.coverage.skippedByBudget,1);
    assert.equal(a.revision,1);
    assert.equal(a.files[0].path,"synthetic_A/item-0.js");

    step="cancel permission during pending write";
    await press("#archive-download-agent");
    await page.locator("#permission-dialog").waitFor();
    assert.ok(await page.isDisabled("#permission-accept"));
    const rotate = profile!=="desktop" && replace;
    const size = page.viewportSize();
    if (rotate) await page.setViewportSize({width:size.height,height:size.width});
    if (profile==="desktop" && replace) await page.keyboard.press("Escape");
    else await press("#permission-decline");
    await page.locator("#permission-dialog").waitFor({state:"detached"});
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
    await page.locator("#permission-dialog").waitFor({state:"detached"});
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
    await waitForCondition(()=>document.querySelector("#archive-report-status").textContent.includes("Path-free agent summary copied"));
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
  await page.goto(server.url);
  await ready();
  assert.equal((await page.innerText("#app-build")).trim(),process.env.APP_REVISION.slice(0,8));
  await server.stop();
  stopped=true;
  await context.setOffline(true);
  startUTC=new Date().toISOString();
  console.log("OFFLINE_START",profile,process.env.APP_REVISION,mode,targetMs);
  async function sample(n){
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    const rows=execFileSync("ps",["-eo","pid=,rss=,comm="],{encoding:"utf8"})
      .trim().split("\n").filter(x=>/chrome-headless|headless_shell/.test(x)).map(x=>x.trim().split(/\s+/));
    const top=rows.sort((a,b)=>Number(b[1])-Number(a[1]))[0];
    console.log("STAGE",JSON.stringify({profile,n,kind:process.env.CASE,pid:top?.[0],
      largestMiB:top?Math.round(Number(top[1])/1024):null,nodeMiB:Math.round(process.memoryUsage().rss/1048576)}));
  }
  await sample(0);
  started=performance.now();
  await record("running");
  // Never finish halfway through the four combinations of ZIP and write outcome.
  do {
    const t=performance.now();
    if(process.env.CASE==="reload"){
      await reloadOffline();assert.equal(await page.evaluate(()=>navigator.onLine),false);await locked();await counts(0);healthy();
    }else await round(completed);
    completed++;
    if(completed%12===0)await sample(completed);
    const ms=Math.round(performance.now()-t);
    times.push({t:Math.floor(t-started),ms});
    longestMs=Math.max(longestMs,ms);
    await record("running");
  } while (completed<48 || completed%4 || performance.now()-started<targetMs);
  workMs=Math.floor(performance.now()-started);
  assert.ok(workMs>=targetMs);
  step="verify final reload";
  await reloadOffline();
  await locked();
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await counts(0);
  healthy();
  await record("passed");
} catch (error) {
  await record("failed");
  throw error;
} finally {
  if (!stopped) await server.stop();
  await browser?.close();
}
