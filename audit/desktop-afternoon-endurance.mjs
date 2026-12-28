import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, appendFile, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { makeZip } from "../tests/archive-fixtures.mjs";

const duration = Number(process.env.SOAK_SECONDS || 14400) * 1000;
assert.ok(Number.isFinite(duration) && duration > 0);
const prefix = "/sentinel-ir-pwa/", root = resolve("dist");
const types = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".wasm":"application/wasm", ".svg":"image/svg+xml", ".png":"image/png", ".webmanifest":"application/manifest+json", ".txt":"text/plain" };
const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,"http://localhost").pathname;
    if (!path.startsWith(prefix)) return res.writeHead(404).end();
    let name = decodeURIComponent(path.slice(prefix.length));
    if (!name || name.endsWith("/")) name += "index.html";
    const file = resolve(root,name);
    if (relative(root,file).startsWith("..")) return res.writeHead(404).end();
    res.writeHead(200,{"Content-Type":types[extname(file)] || "application/octet-stream","Cache-Control":"no-store"}).end(await readFile(file));
  } catch { if(!res.headersSent)res.writeHead(404);res.end(); }
});
await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
const url = `http://127.0.0.1:${server.address().port}${prefix}`, origin = new URL(url).origin;
const profile = await mkdtemp(join(tmpdir(),"sentinel-desktop-endurance-"));
const ready = page=>page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
const done = page=>page.waitForSelector('#result-panel[data-state="done"]',{timeout:30000});
const file = (name,entries)=>({name,mimeType:"application/zip",buffer:makeZip(entries)});
const opts = {headless:true,viewport:{width:1366,height:768},serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"],acceptDownloads:true};
let context,page,cdp,offline=false;
const unexpected=[], errors=[], results=[];
const log = async (value) => {const line=JSON.stringify(value);console.log(line);await appendFile("desktop-endurance.jsonl",line+"\n");};
async function openContext(){
  context=await chromium.launchPersistentContext(profile,opts);
  context.setDefaultTimeout(15000);
  context.on("request",r=>{if(/^https?:/.test(r.url()) && new URL(r.url()).origin!==origin) unexpected.push(r.url());});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
  if(offline)await context.setOffline(true);
  page=context.pages()[0]||await context.newPage();
  page.on("pageerror",err=>errors.push(String(err)));
  page.on("dialog",dialog=>dialog.accept());
  await page.goto(url);await ready(page);await done(page);
  if(offline)assert.equal(await page.evaluate(()=>navigator.onLine),false);
  cdp=await context.newCDPSession(page);await cdp.send("Performance.enable");
}
async function closeContext(){await context?.close();context=undefined;}
async function heap(){
  const {metrics}=await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.filter(m=>["JSHeapUsedSize","JSHeapTotalSize","Documents","Nodes","JSEventListeners"].includes(m.name)).map(m=>[m.name,m.value]));
}
async function cycle(i){
  // Clear archive state on the same live page rather than reopening each cycle.
  if(await page.locator("#archive-clear").isVisible())await page.click("#archive-clear");
  const code=`const desktopAudit = ${i};\n`;
  await page.locator("#language-select").selectOption("javascript");
  await page.locator("#source").fill(code);
  await page.locator("#source").press("Control+Enter");await done(page);
  const ir=JSON.parse(await page.locator("#ir-output").textContent());assert.equal(ir.analysisStatus,"complete");
  await page.locator("#tab-button-ir").click();await page.click("#copy-ir");
  await page.waitForFunction(()=>document.querySelector("#copy-ir").textContent==="Copied");
  assert.deepEqual(JSON.parse(await page.evaluate(()=>navigator.clipboard.readText())),ir);
  await page.locator("#editor-fullscreen-button").click();
  await page.setViewportSize({width:1024,height:768});
  await page.locator("#source-fullscreen-close").click();
  await page.setViewportSize({width:1366,height:768});
  assert.equal(await page.locator("#source").inputValue(),code);
  for(const scope of ["ai","mcp"]){
    await page.click(scope==="ai"?"#enable-ai":"#enable-mcp");
    await page.waitForSelector("#permission-dialog");
    assert.ok(await page.locator("#permission-accept").isDisabled());
    await page.selectOption("#permission-language",["en","cs","ar","he","zh-Hant"][i%5]);
    assert.ok(await page.locator("#permission-accept").isDisabled());
    await page.locator("#permission-check").check();
    await page.click("#permission-decline");
    await page.waitForSelector("#permission-dialog",{state:"hidden"});
  }
  assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
  assert.ok(await page.locator(".mcp-integration").isHidden());
  const count=i%5===0?250:60;
  const entries=Array.from({length:count},(_,n)=>({name:`src/f-${String(n).padStart(3,"0")}.js`,content:`export const n=${n+i};\n`}));
  await page.locator("#archive-input").setInputFiles(file("example.zip",entries));
  let batches=1;
  while(true){
    await page.waitForSelector('#archive-panel[data-scan="partial"],#archive-panel[data-scan="finished"]',{timeout:120000});
    if(await page.getAttribute("#archive-panel","data-scan")==="finished")break;
    assert.ok(batches<10,"ZIP batch progress stalled");
    await page.click("#archive-resume");batches++;
    await page.waitForFunction(()=>document.querySelector("#archive-panel").dataset.scan!=="partial",null,{timeout:10000}).catch(()=>{});
  }
  assert.match(await page.locator("#archive-summary").innerText(),new RegExp(count+"/"+count+" files checked"));
  const download=page.waitForEvent("download");
  await page.click("#archive-download-report");
  const report=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.equal(report.files.length,count);
  assert.equal(report.coverage.failed,0);
  assert.equal(report.coverage.skippedByBudget,0);
  await page.click("#archive-clear");
  assert.equal(await page.locator("#source").inputValue(),code);
  if(i%3===0){
    if(!(await page.locator("#compare-panel").evaluate(el=>el.open)))await page.locator("#compare-panel > summary").click();
    await page.locator("#compare-before").setInputFiles(file("before.zip",entries));
    const newer=entries.map((e,n)=>n<5? {...e,content:"const newValue=42;"}:e);
    await page.locator("#compare-after").setInputFiles(file("after.zip",newer));
    await page.click("#compare-start");
    await page.waitForSelector('#compare-panel[data-comparison="complete"]',{timeout:120000});
    assert.match(await page.locator("#compare-summary").innerText(),/5 changed · 0 added · 0 removed/);
    await page.click("#compare-clear");
  }
  assert.equal(await page.locator("#source").inputValue(),code);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(errors,[]);
  return {count,batches,heap:await heap()};
}
const startWall=new Date().toISOString();
try{
  await openContext();
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await closeContext();
  server.closeAllConnections();await new Promise(ok=>server.close(ok));
  await assert.rejects(()=>fetch(url));offline=true;
  await openContext();
  const began=performance.now();
  await log({type:"start",wall:new Date().toISOString(),durationMs:duration,base:"cf384b10205b5a7f038068979a1030411084c357",originStopped:true,offline:true});
  for(let i=1;performance.now()-began<duration;i++){
    const cycleStart=performance.now();
    try{
      const data=await cycle(i);
      const result={type:"cycle",i,ok:true,elapsedMs:Math.round(performance.now()-began),cycleMs:Math.round(performance.now()-cycleStart),...data};
      results.push(result);await log(result);
      if(i%10===0){
        await closeContext();await openContext();
        await log({type:"cold-restart",i,elapsedMs:Math.round(performance.now()-began)});
      }
    }catch(err){
      const result={type:"cycle",i,ok:false,elapsedMs:Math.round(performance.now()-began),error:String(err)};
      results.push(result);await log(result);
      try{await page.screenshot({path:"desktop-last-failure.png"});}catch{}
      try{await closeContext();await openContext();}catch(recovery){await log({type:"recovery-failed",error:String(recovery)});}
    }
    await new Promise(ok=>setTimeout(ok,Math.min(15000,Math.max(0,duration-(performance.now()-began)))));
  }
  const elapsedMs=Math.round(performance.now()-began);
  const passed=results.filter(r=>r.ok).length, failed=results.length-passed;
  const times=results.filter(r=>r.ok).map(r=>r.cycleMs).sort((a,b)=>a-b);
  const heaps=results.filter(r=>r.ok).map(r=>r.heap.JSHeapUsedSize).filter(Number.isFinite);
  const summary={type:"summary",startWall,endWall:new Date().toISOString(),elapsedMs,targetMs:duration,cycles:results.length,passed,failed,externalRequests:unexpected.length,pageErrors:errors.length,cycleMedianMs:times[Math.floor(times.length/2)]??null,cycleP95Ms:times[Math.max(0,Math.ceil(times.length*.95)-1)]??null,peakRendererJSHeapBytes:heaps.length?Math.max(...heaps):null};
  await log(summary);await writeFile("desktop-endurance-summary.json",JSON.stringify(summary,null,2));
  assert.ok(elapsedMs>=duration,"wall duration incomplete");
  assert.ok(passed>0,"no successful cycles");
  assert.equal(failed,0,"some scenarios failed");
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
}finally{
  await closeContext();if(server.listening){server.closeAllConnections();await new Promise(ok=>server.close(ok));}
  await rm(profile,{recursive:true,force:true});
}
