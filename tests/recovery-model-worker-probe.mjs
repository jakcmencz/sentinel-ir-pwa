import { grant } from "./permissions.mjs";
// Explicit real-model audit. Requires the pinned local Qwen3 .gguf file;
// this script never downloads a model and never executes input source code.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,stat} from "node:fs/promises";
import {resolve,relative,extname} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {chromium} from "playwright";
const file=process.argv[2];if(!file)throw Error("Supply pinned Qwen3 GGUF.");
assert.equal((await stat(file)).size,396704416);
const root=resolve(process.env.PWA_OFFLINE_AUDIT_DIST||"dist"),prefix="/sentinel-ir-pwa/";
const mime={".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".png":"image/png",".svg":"image/svg+xml",".txt":"text/plain",".webmanifest":"application/manifest+json"};
const server=createServer(async(req,res)=>{try{
 const pathName=new URL(req.url,"http://127.0.0.1").pathname;if(!pathName.startsWith(prefix)){res.writeHead(404).end();return;}
 let name=decodeURIComponent(pathName.slice(prefix.length));if(!name||name.endsWith("/"))name+="index.html";const path=resolve(root,name);
 if(relative(root,path).startsWith("..")){res.writeHead(404).end();return;}
 res.setHeader("Content-Type",mime[extname(path)]||"application/octet-stream");res.setHeader("Cache-Control","no-store");res.end(await readFile(path));
}catch{res.writeHead(404).end();}});
await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
const url="http://127.0.0.1:"+server.address().port+prefix;
const stop=async()=>{if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}};
const browser=await chromium.launch({headless:true,ignoreDefaultArgs:["--disable-back-forward-cache"],...(process.env.PWA_AUDIT_CHROMIUM?{executablePath:process.env.PWA_AUDIT_CHROMIUM}:{})});
const device=process.env.PWA_AUDIT_DEVICE||"mobile";
const realTimeout=process.env.PWA_AUDIT_REAL_TIMEOUT==="1";
const context=await browser.newContext({viewport:device==="desktop"?{width:1280,height:800}:{width:360,height:800},isMobile:device!=="desktop",hasTouch:device!=="desktop",serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"]});
const external=[],errors=[];context.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});context.on("page",p=>p.on("pageerror",e=>errors.push(String(e))));
function faultHarness({realTimeout}){
 const Native=window.Worker,timeout=window.setTimeout.bind(window);
 window.auditModelFault=null;window.auditWorkerEvents=[];window.auditPageShow=[];
 window.addEventListener("pageshow",e=>window.auditPageShow.push(e.persisted));
 window.setTimeout=(fn,ms,...args)=>timeout(fn,!realTimeout&&window.auditModelFault==="silent"&&ms===90000?400:ms,...args);
 window.Worker=class extends Native{
  postMessage(data,...rest){
   // The genuine Wllama worker is already loaded and verified. Only the
   // first inference RPC in the nominated phase is deliberately failed.
   if(window.auditModelFault&&data?.verb==="wllama.action"){
    const mode=window.auditModelFault;window.auditModelFault=null;
    window.auditWorkerEvents.push(mode);
    this.terminate();
    if(mode==="fatal")timeout(()=>this.onerror?.call(this,new ErrorEvent("error",{message:"Synthetic offline WASM worker crash",cancelable:true})),25);
    return;
   }
   super.postMessage(data,...rest);
  }
 };
}
const state=runner=>runner.evaluate(async()=>({
  model:document.querySelector("#model-status").dataset.state,
  modelMessage:document.querySelector("#model-status").textContent,
  ready:document.querySelector("#runtime-status").dataset.state,
  review:document.querySelector("#review-status").textContent,
  output:document.querySelector("#output").hidden?null:document.querySelector("#output").textContent,
  reviewEnabled:!document.querySelector("#review").disabled,
  cancelEnabled:!document.querySelector("#cancel-review").disabled,
  lock:(await navigator.locks.query()).held.some(l=>l.name==="sentinel-ir-pwa:browser-review"),
  workerEvents:window.auditWorkerEvents
}));
const load=async runner=>{await runner.locator("#model-file").setInputFiles(file);await runner.click("#model-load");await runner.waitForSelector("#model-status[data-state='loaded']",{timeout:180000});};
const unload=async runner=>{await runner.click("#model-unload");await runner.waitForSelector("#model-status[data-state='idle']",{timeout:60000});assert.equal((await state(runner)).lock,false);};
try{
 await context.addInitScript(faultHarness,{realTimeout});
 const main=await context.newPage();await main.goto(url); await grant(main, "ai", "mcp");await main.waitForSelector("#offline-status[data-cache='ready']");
 await main.locator("#source").fill("fetch('https://example.invalid/recovery');");await main.click("#analyze-button");await main.waitForSelector("#result-panel[data-state='done']");
 await main.locator("#local-ai > summary").click();await main.click("#local-ai-copy");await main.waitForFunction(()=>/copied/i.test(document.querySelector("#local-ai-message").textContent));
 const runner=await context.newPage();await runner.goto(url+"local-models/?profile=qwen3"); await grant(runner, "models");await runner.waitForSelector("#runtime-status[data-state='unavailable']");await runner.click("#prepare");await runner.waitForSelector("#runtime-status[data-state='ready']",{timeout:120000});
 await context.setOffline(true);await stop();await assert.rejects(()=>fetch(url));await runner.reload(); await grant(runner, "models");await runner.waitForSelector("#runtime-status[data-state='ready']");assert.equal(await runner.evaluate(()=>navigator.onLine),false);
 await load(runner);await runner.click("#paste-report");await runner.waitForFunction(()=>!document.querySelector("#review").disabled);
 await runner.click("#review");await runner.waitForSelector("#output:visible",{timeout:180000});let control=await state(runner);
 assert.match(control.review,/Local model prioritized existing findings/);assert.equal(control.model,"loaded");assert.equal(control.lock,true);
 console.log("REAL MODEL CONTROL",JSON.stringify(control));
 await runner.evaluate(()=>window.auditModelFault="fatal");await runner.click("#review");
 await runner.waitForSelector("#output:visible",{timeout:30000});await sleep(300);
 let fatal=await state(runner);console.log("MODEL FATAL",JSON.stringify(fatal));
 assert.ok(fatal.workerEvents.includes("fatal"));assert.ok(fatal.output,"deterministic Sentinel fallback remains visible");
 // Baseline can report loaded and keep the lock even though Wllama rejected
 // every RPC after the fatal crash. Patched UI must unload this dead model.
 if(!process.env.AUDIT_OBSERVE_ONLY){assert.equal(fatal.model,"idle");assert.equal(fatal.lock,false);assert.equal(fatal.reviewEnabled,false);}
 if(fatal.model==="loaded"){await runner.click("#review");await runner.waitForSelector("#output:visible",{timeout:30000});console.log("MODEL FATAL RETRY",JSON.stringify(await state(runner)));await unload(runner);}
 await load(runner);
 await runner.evaluate(()=>window.auditModelFault="silent");await runner.click("#review");await sleep(1500);
 let silent=await state(runner);console.log("MODEL SILENT 1.5S",JSON.stringify(silent));
 assert.ok(silent.workerEvents.includes("silent"));
 // The real library is blocked on a dead RPC; request cancel or wait for
 // the accelerated watchdog, then check whether the app can recover.
 if(!realTimeout&&silent.cancelEnabled)await runner.click("#cancel-review");
 await sleep(realTimeout?97000:6500);silent=await state(runner);console.log(realTimeout?"MODEL SILENT REAL WATCHDOG":"MODEL SILENT 8S",JSON.stringify(silent));
 if(!process.env.AUDIT_OBSERVE_ONLY){assert.equal(silent.model,"idle");assert.equal(silent.lock,false);assert.equal(silent.reviewEnabled,false);}
 if(silent.lock)await unload(runner);
 // A new model must actually work after a dead session and its lock are gone.
 await load(runner);await runner.click("#review");await runner.waitForSelector("#output:visible",{timeout:180000});
 let restored=await state(runner);assert.match(restored.review,/Local model prioritized existing findings/);assert.equal(restored.lock,true);
 console.log("REAL MODEL RECOVERED",JSON.stringify(restored));
 if(!process.env.AUDIT_OBSERVE_ONLY){
  const raw=await runner.inputValue("#report");
  const parsed=JSON.parse(raw.trim().startsWith("{")?raw.trim():raw.trim().slice(raw.trim().indexOf("\n\n")+2));
  assert.ok(parsed.signals?.length>0);
  parsed.signals[0].line=77;
  const replacement=JSON.stringify(parsed);
  await runner.evaluate(()=>window.auditModelFault="silent");
  await runner.click("#review");
  await runner.waitForFunction(()=>window.auditWorkerEvents.at(-1)==="silent"&&window.auditModelFault===null);
  await runner.fill("#report",replacement);
  await runner.waitForSelector("#model-status[data-state='idle']",{timeout:14000});
  const changed=await state(runner);
  assert.equal(changed.output,null);assert.equal(changed.lock,false);assert.equal(changed.reviewEnabled,false);
  assert.match(changed.review,/Report normalized locally/);assert.equal(await runner.inputValue("#report"),replacement);
  await load(runner);await runner.click("#review");await runner.waitForSelector("#output:visible",{timeout:180000});
  restored=await state(runner);assert.match(restored.review,/Local model prioritized existing findings/);assert.match(restored.output,/line 77/);
  console.log("REAL MODEL REPLACED REPORT",JSON.stringify(restored));
  // Cancel and explicitly unload before the grace timer, then reload in
  // the exact same runner document and do real inference again. The old
  // watchdog, stale promise and controller must not interfere.
  await runner.evaluate(()=>window.auditModelFault="silent");await runner.click("#review");
  await runner.waitForFunction(()=>window.auditWorkerEvents.at(-1)==="silent"&&window.auditModelFault===null);
  await runner.click("#cancel-review");await unload(runner);
  let manual=await state(runner);assert.equal(manual.reviewEnabled,false);assert.equal(manual.cancelEnabled,false);
  await load(runner);await sleep(5500);
  manual=await state(runner);assert.equal(manual.model,"loaded");assert.equal(manual.lock,true);assert.equal(manual.reviewEnabled,true);
  await runner.click("#review");await runner.waitForSelector("#output:visible",{timeout:180000});
  manual=await state(runner);assert.match(manual.review,/Local model prioritized existing findings/);assert.match(manual.output,/line 77/);
  console.log("REAL MODEL MANUAL UNLOAD RETRY",JSON.stringify(manual));
 }
 // Check genuine back/forward navigation with a model loaded. Chromium may
 // refuse BFCache for an active worker/lock. Record whether restoration is
 // a cached document or new runtime; never guess.
 const cdp=await context.newCDPSession(runner),notRestored=[];
 await cdp.send("Page.enable");cdp.on("Page.backForwardCacheNotUsed",e=>notRestored.push(e.notRestoredExplanations?.map(x=>x.reason)||[]));
 const marker=await runner.evaluate(()=>window.auditMarker=Math.random());
 runner.once("dialog",async dialog=>{assert.equal(dialog.type(),"beforeunload");await dialog.accept();});
 await runner.goto(url,{waitUntil:"domcontentloaded"});await runner.goBack({waitUntil:"domcontentloaded"}); await grant(runner, "models");
 await runner.waitForSelector("#runtime-status[data-state='ready']",{timeout:60000});
 const history=await state(runner),persisted=await runner.evaluate(m=>({sameDocument:window.auditMarker===m,events:window.auditPageShow}),marker);
 console.log("MODEL HISTORY RESTORE",JSON.stringify({history,persisted,notRestored}));
 if(!process.env.AUDIT_OBSERVE_ONLY){assert.equal(history.model,"idle");assert.equal(history.lock,false);assert.equal(history.reviewEnabled,false);}
 if(history.lock)await unload(runner);
 await main.click("#mcp-review-pause");await main.waitForSelector("#mcp-pause-status[data-state='paused']");await main.click("#mcp-review-resume");
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log("MODEL RECOVERY COMPLETE",JSON.stringify({device,realTimeout,network:"offline and origin gone",external,errors}));
}finally{await context.close();await browser.close();await stop();}
