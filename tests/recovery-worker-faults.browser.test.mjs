import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile,mkdtemp,rm } from "node:fs/promises";
import { extname,resolve,relative,join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";
import test from "node:test";

const root=resolve(process.env.PWA_OFFLINE_AUDIT_DIST||"dist");
const prefix="/sentinel-ir-pwa/";
const mimeTypes={".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".png":"image/png",".svg":"image/svg+xml",".txt":"text/plain",".webmanifest":"application/manifest+json"};
async function serveBuild(port=0){
  const server=createServer(async(req,res)=>{
    try{
      const pathName=new URL(req.url,"http://localhost").pathname;
      if(!pathName.startsWith(prefix)){res.writeHead(404).end();return;}
      const path=resolve(root,decodeURIComponent(pathName.slice(prefix.length)||"index.html"));
      if(relative(root,path).startsWith("..")){res.writeHead(404).end();return;}
      res.setHeader("Content-Type",mimeTypes[extname(path)]||"application/octet-stream");res.setHeader("Cache-Control","no-store");res.end(await readFile(path));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(port,"127.0.0.1",ok));
  return {port:server.address().port,stop:async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));}};
}
const launch={headless:true,...(process.env.PWA_AUDIT_CHROMIUM?{executablePath:process.env.PWA_AUDIT_CHROMIUM}:{})};
const opts=device=>({serviceWorkers:"allow",viewport:device==="mobile"?{width:360,height:800}:{width:1280,height:800},isMobile:device==="mobile",hasTouch:device==="mobile"});
const ready=page=>page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
const done=page=>page.waitForSelector('#result-panel[data-state="done"]',{timeout:30000});

// All real workers and the real build are retained. The wrapper only injects
// a single, named worker boundary fault; test-only state never enters the
// product build. Accelerating the 120-second watchdog proves its logic, not
// actual timing or a particular device's RAM exhaustion behavior.
function installWorkerFaultHarness(){
  const Native=window.Worker;
  const timer=window.setTimeout.bind(window);
  window.auditFault=null;window.auditEvents=[];window.auditLate=null;
  window.setTimeout=(fn,ms,...args)=>timer(fn,window.auditFault?.mode==="timeout"&&ms===120000?400:ms,...args);
  window.Worker=class extends Native{
    constructor(url,options){
      const name=options?.name||"";
      if(window.auditFault?.name===name&&window.auditFault?.mode==="ctor"){
        window.auditEvents.push("ctor:"+name);window.auditFault=null;throw new DOMException("Test-only resource denial","QuotaExceededError");
      }
      super(url,options);this.auditName=name;this.auditEntries=0;
    }
    get onmessage(){return super.onmessage;}
    set onmessage(handler){
      super.onmessage=event=>{
        let f=window.auditFault;
        if(f?.name===this.auditName&&f.mode==="hold-reply"&&event.data?.type==="analysis-result"){
          window.auditEvents.push("hold-reply:"+this.auditName);
          window.auditLate=()=>handler.call(this,event);window.auditFault=null;return;
        }
        handler?.call(this,event);
        f=window.auditFault;
        if(f?.name===this.auditName&&f.mode==="partial-crash"&&event.data?.type==="batch-entry"&&++this.auditEntries===f.entries){
          window.auditFault=null;window.auditEvents.push("partial-crash:"+this.auditEntries);
          this.terminate();this.dispatchEvent(new ErrorEvent("error",{message:"Synthetic worker stopped after verified results",cancelable:true}));
        }
      };
    }
    postMessage(data,...rest){
      const f=window.auditFault;
      if(f?.name===this.auditName){
        if(f.mode==="crash"||f.mode==="messageerror"){
          window.auditFault=null;window.auditEvents.push(f.mode+":"+this.auditName);
          const type=f.mode==="crash"?"error":"messageerror";
          timer(()=>{
            if(type==="messageerror"){
              // A synthetic MessageEvent dispatched after Worker.terminate()
              // is discarded by this browser. Call the installed boundary
              // callback before termination to model a structured-clone error.
              this.onmessageerror?.call(this,new MessageEvent("messageerror"));
              this.terminate();
            }else{this.terminate();this.dispatchEvent(new ErrorEvent("error",{message:"Synthetic worker crash",cancelable:true}));}
          },30);return;
        }
        if(f.mode==="post-throw"){window.auditFault=null;window.auditEvents.push("post-throw:"+this.auditName);throw new DOMException("Synthetic message pressure","DataCloneError");}
        if(f.mode==="timeout"||f.mode==="hang"){window.auditEvents.push(f.mode+":"+this.auditName);return;}
      }
      super.postMessage(data,...rest);
    }
  };
}
async function fault(page,name,mode,extra={}){
  await page.evaluate(f=>window.auditFault=f,{name,mode,...extra});
}
async function inspectState(page){
  return page.evaluate(()=>({
    state:document.querySelector("#result-panel").dataset.state,
    source:document.querySelector("#source").value,
    risk:document.querySelector("#risk-pill").textContent,
    compact:document.querySelector("#ir-output").textContent,
    copy:!document.querySelector("#copy-ir").disabled,
    error:document.querySelector("#error-message").textContent
  }));
}
const editor="sentinel-ir-analysis";
const batch="sentinel-ir-archive-analysis";
const comparison="sentinel-ir-zip-comparison";
const code=i=>"const draft"+i+" = 123;\nfetch('https://example.invalid/recovery');";
const archive=makeZip(Array.from({length:130},(_,i)=>({name:"file-"+i+".js",content:"const n = "+i+";"})));
for(const device of ["desktop","mobile"]){
  test(device+" worker crash, unreadable reply, resource denial, timeout, cancel and retry",async()=>{
    const browser=await chromium.launch(launch);const context=await browser.newContext(opts(device));let server=await serveBuild();
    try{
      await context.addInitScript(installWorkerFaultHarness);
      const page=await context.newPage();await page.goto("http://127.0.0.1:"+server.port+prefix,{waitUntil:"networkidle"});await ready(page);await done(page);
      const appErrors=[];page.on("pageerror",error=>appErrors.push(error.message));
      await server.stop();server=undefined;await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);await ready(page);
      for(const [i,mode] of ["crash","post-throw","messageerror","timeout"].entries()){
        const draft=code(i);await page.locator("#source").fill(draft);await fault(page,editor,mode);
        await page.locator("#analyze-button").click();await page.waitForSelector('#result-panel[data-state="error"]',{timeout:10000}).catch(async e=>{console.log("DIAG",mode,JSON.stringify(await inspectState(page)),JSON.stringify(await page.evaluate(()=>window.auditEvents)));throw e;});
        const failed=await inspectState(page);assert.equal(failed.source,draft);assert.equal(failed.risk,"Unknown");assert.equal(failed.copy,false);assert.doesNotMatch(failed.compact,/"analysisStatus":/);
        if(mode==="timeout")assert.match(failed.error,/timed out/i);
        await fault(page,editor,"none");await page.locator("#analyze-button").click();await done(page);
        const recovered=await inspectState(page);assert.equal(recovered.source,draft);assert.equal(recovered.copy,true);assert.equal(JSON.parse(recovered.compact).analysisStatus,"complete");
        console.log("WORKER RECOVERY",device,mode,failed.risk,recovered.risk);
      }
      const draft=code(9);await page.locator("#source").fill(draft);await fault(page,editor,"hang");
      await page.locator("#analyze-button").click();await page.waitForSelector('#result-panel[data-state="running"]');
      await page.locator("#cancel-analysis").click();let state=await inspectState(page);
      assert.equal(state.state,"stale");assert.equal(state.source,draft);assert.equal(state.copy,false);
      await fault(page,editor,"ctor");await page.locator("#analyze-button").click();
      await page.waitForSelector('#result-panel[data-state="error"]');state=await inspectState(page);
      assert.equal(state.source,draft);assert.equal(state.risk,"Unknown");assert.equal(state.copy,false);
      await fault(page,editor,"none");await page.locator("#analyze-button").click();await done(page);
      console.log("WORKER RECOVERY",device,"cancel+constructor-denial+retry");
      // A genuine old worker result arrives after the draft has changed;
      // hold it in the harness, not a crafted output from an external actor.
      const old=code(10);await page.locator("#source").fill(old);await fault(page,editor,"hold-reply");
      await page.locator("#analyze-button").click();
      await page.waitForFunction(()=>typeof window.auditLate==="function",{timeout:10000});
      const replacement="const safeReplacement = 1;";
      await page.locator("#source").fill(replacement);
      await page.evaluate(()=>window.auditLate());
      state=await inspectState(page);assert.equal(state.state,"stale");assert.equal(state.source,replacement);assert.equal(state.copy,false);
      await page.locator("#analyze-button").click();await done(page);
      state=await inspectState(page);assert.equal(state.source,replacement);assert.equal(state.risk,"low");
      console.log("WORKER RECOVERY",device,"late-real-result-rejected",JSON.stringify(await page.evaluate(()=>window.auditEvents)));
      assert.deepEqual(appErrors,[]);
    }finally{await context.close();await browser.close();await server?.stop();}
  });

  test(device+" partial ZIP results survive worker crash, resume, cancellation; comparison recovers with unchanged inputs",async()=>{
    const browser=await chromium.launch(launch);const context=await browser.newContext(opts(device));let server=await serveBuild();
    try{
      await context.addInitScript(installWorkerFaultHarness);
      const page=await context.newPage();await page.goto("http://127.0.0.1:"+server.port+prefix,{waitUntil:"networkidle"});await ready(page);await done(page);
      page.on("dialog",dialog=>void dialog.accept());const draft=code(50);await page.locator("#source").fill(draft);
      await page.locator("#archive-auto").uncheck();await server.stop();server=undefined;await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);await ready(page);
      await page.locator("#archive-input").setInputFiles({name:"partial.zip",mimeType:"application/zip",buffer:archive});
      await page.waitForSelector('#archive-panel[data-state="done"]');
      await fault(page,batch,"partial-crash",{entries:5});
      await page.locator("#archive-analyze").click();await page.waitForSelector('#archive-panel[data-scan="partial"]',{timeout:15000}).catch(async e=>{console.log("DIAG partial",await page.locator("#archive-status").textContent(),await page.locator("#archive-summary").textContent(),JSON.stringify(await page.evaluate(()=>window.auditEvents)));throw e;});
      let summary=await page.locator("#archive-summary").textContent();
      assert.match(summary,/5\/130 files fully parsed/);assert.match(summary,/125 candidates not processed/);
      assert.match(await page.locator("#archive-status").textContent(),/worker stopped/i);
      const firstIdentity=await page.locator("#archive-report-identity").textContent();
      await fault(page,batch,"hang");await page.locator("#archive-resume").click();
      await page.waitForSelector('#archive-panel[data-scan="running"]');await page.locator("#archive-clear").click();
      await page.waitForSelector('#archive-panel[data-scan="partial"]');
      summary=await page.locator("#archive-summary").textContent();assert.match(summary,/5\/130 files fully parsed/);
      await fault(page,batch,"none");
      for(let attempts=0;attempts<3&&await page.locator("#archive-resume").isVisible();attempts++){
        await page.locator("#archive-resume").click();
        await page.waitForFunction(()=>document.querySelector("#archive-panel").dataset.scan!=="running",null,{timeout:60000});
      }
      await page.waitForSelector('#archive-panel[data-scan="finished"]');summary=await page.locator("#archive-summary").textContent();assert.match(summary,/130\/130 files fully parsed/);assert.match(summary,/0 candidates not processed/);
      const finalIdentity=await page.locator("#archive-report-identity").textContent();
      assert.notEqual(finalIdentity,firstIdentity);
      assert.equal(await page.locator("#source").inputValue(),draft);
      // Old report entry numbers are bound to analysis ID+revision.
      const [_,id,revision]=firstIdentity.match(/Analysis ID: ([a-f0-9-]+) · Revision (\d+)/i);
      const lookup=page.locator("#archive-report-lookup");if(!await lookup.evaluate(x=>x.open))await lookup.locator("summary").click();
      await page.locator("#archive-report-reference").fill(id+"/"+revision+"/#1");await page.locator("#archive-report-open").click();
      assert.match(await page.locator("#archive-lookup-status").textContent(),/different analysis or revision/);
      const compareDetails=page.locator("#compare-panel");if(!await compareDetails.evaluate(e=>e.open))await compareDetails.locator("summary").first().click();
      const before=makeZip([{name:"a.js",content:"a"}]);const after=makeZip([{name:"a.js",content:"b"}]);
      await page.locator("#compare-before").setInputFiles({name:"before.zip",mimeType:"application/zip",buffer:before});
      await page.locator("#compare-after").setInputFiles({name:"after.zip",mimeType:"application/zip",buffer:after});
      await fault(page,comparison,"hang");await page.locator("#compare-start").click();await page.waitForSelector('#compare-panel[data-comparison="running"]');
      await page.locator("#compare-cancel").click();await page.waitForSelector('#compare-panel[data-comparison="idle"]');
      assert.equal(await page.locator("#compare-summary").isVisible(),false);
      await fault(page,comparison,"post-throw");await page.locator("#compare-start").click();await page.waitForSelector('#compare-panel[data-comparison="error"]');
      assert.equal(await page.locator("#compare-summary").isVisible(),false);
      await fault(page,comparison,"none");await page.locator("#compare-start").click();await page.waitForSelector('#compare-panel[data-comparison="complete"]');
      assert.match(await page.locator("#compare-summary").textContent(),/1 changed/);
      assert.match(await page.locator("#archive-summary").textContent(),/130\/130 files fully parsed/);
      assert.equal(await page.locator("#source").inputValue(),draft);
      console.log("ZIP RECOVERY",device,"5/130 interrupted, 130/130 resumed, stale ref rejected, comparison retry worked");
    }finally{await context.close();await browser.close();await server?.stop();}
  });
}

// Real renderer crash, not a synthetic error event. Profile cache persisted
// across a browser relaunch with no network. The app deliberately does not
// save drafts; a crash is not a promise of source/report recovery.
test("mobile renderer crash and cold restart with origin gone",async()=>{
  let server=await serveBuild(),context;
  const profile=await mkdtemp(join(tmpdir(),"sentinel-renderer-crash-"));
  const url="http://127.0.0.1:"+server.port+prefix;
  try{
    context=await chromium.launchPersistentContext(profile,{...launch,...opts("mobile")});
    const page=context.pages()[0];await page.goto(url,{waitUntil:"networkidle"});await ready(page);await done(page);
    const build=await page.locator("#app-build").textContent();await page.locator("#source").fill(code(90));await page.locator("#analyze-button").click();await done(page);
    await server.stop();server=undefined;await assert.rejects(()=>fetch(url));await context.setOffline(true);await ready(page);
    const cdp=await context.newCDPSession(page);
    const crashed=page.waitForEvent("crash",{timeout:10000});
    void cdp.send("Page.crash").catch(()=>{});
    await crashed;
    await context.close();context=undefined;
    context=await chromium.launchPersistentContext(profile,{...launch,...opts("mobile"),offline:true});
    const restarted=context.pages()[0];await restarted.goto(url,{waitUntil:"networkidle"});await ready(restarted);await done(restarted);
    assert.equal(await restarted.locator("#app-build").textContent(),build);assert.equal(await restarted.evaluate(()=>navigator.onLine),false);
    assert.doesNotMatch(await restarted.locator("#source").inputValue(),/draft90/);
    await restarted.locator("#source").fill("const recovered = 'fresh';");await restarted.locator("#analyze-button").click();await done(restarted);
    assert.equal(JSON.parse((await inspectState(restarted)).compact).analysisStatus,"complete");
    console.log("RENDERER CRASH",build,"offline cache recovered; old unsaved draft intentionally absent");
  }finally{await context?.close();await server?.stop();await rm(profile,{recursive:true,force:true});}
});
