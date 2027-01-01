import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";
import { createHash } from "node:crypto";
import test from "node:test";

const root = resolve(process.env.PWA_OFFLINE_AUDIT_DIST || "dist");
const prefix = "/sentinel-ir-pwa/";
const mimeTypes = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css",
  ".wasm":"application/wasm", ".png":"image/png", ".svg":"image/svg+xml",
  ".txt":"text/plain", ".webmanifest":"application/manifest+json"
};
async function serveBuild(port=0) {
  const server=createServer(async (req,res)=>{
    try {
      const pathname=new URL(req.url,"http://localhost").pathname;
      if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
      const path=resolve(root,decodeURIComponent(pathname.slice(prefix.length)||"index.html"));
      if(relative(root,path).startsWith("..")){res.writeHead(404).end();return;}
      res.setHeader("Content-Type",mimeTypes[extname(path)]||"application/octet-stream");
      res.setHeader("Cache-Control","no-store");
      res.end(await readFile(path));
    } catch {res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(port,"127.0.0.1",ok));
  return {port:server.address().port,stop:async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));}};
}
const ready=page=>page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
const done=page=>page.waitForSelector('#result-panel[data-state="done"]',{timeout:30000});
const content="const recoveryCanary = 42;\n";
const hash=createHash("sha256").update(content).digest("hex");
const zip=makeZip([{name:"recover.js",content},{name:"SHA256SUMS",content:hash+"  recover.js\n"}]);
const draft="const unsavedRecoveryCanary = 99;";

async function evict(page,name){
  return page.evaluate(async asset=>{
    let removed=0;
    for(const cacheName of await caches.keys()){
      const cache=await caches.open(cacheName);
      for(const key of await cache.keys())if(new URL(key.url).pathname.endsWith("/"+asset)&&await cache.delete(key))removed++;
    }
    return removed;
  },name);
}
async function inspectArchive(page){
  await page.locator("#archive-input").setInputFiles({name:"recovery.zip",mimeType:"application/zip",buffer:zip});
  await page.waitForSelector('#archive-panel[data-scan="finished"]');
  assert.match(await page.locator("#archive-summary").textContent(),/1 complete/);
}
async function action(page,scenario){
  if(scenario==="checksum"){
    await page.locator("#archive-integrity-run").click();
    await page.waitForFunction(()=>document.querySelector("#archive-integrity").dataset.verification==="idle"
      && /Could not/.test(document.querySelector("#archive-integrity-status").textContent));
    assert.equal(await page.locator("#archive-integrity-summary").isVisible(),false);
  }else if(scenario==="preview"){
    const d=page.locator("#archive-detail");
    if(!await d.evaluate(e=>e.open))await d.locator("summary").click();
    await page.locator(".archive-view-ir").first().click();
    await page.locator("#archive-open-source").click();
    await page.waitForFunction(()=>/Could not read/.test(document.querySelector("#archive-source-status").textContent));
    assert.equal(await page.locator("#archive-panel").getAttribute("data-preview"),"idle");
  }else if(scenario==="inventory"){
    await page.locator("#archive-clear").click();
    await page.locator("#archive-input").setInputFiles({name:"fresh.zip",mimeType:"application/zip",buffer:zip});
    await page.waitForSelector('#archive-panel[data-state="error"]');
  }else throw Error("unknown scenario");
}
for(const device of ["desktop","mobile"]) {
  for(const scenario of ["checksum","preview","inventory"]){
    test(device+" "+scenario+" worker failure invalidates offline readiness and recovers after reconnect", async()=>{
      const browser=await chromium.launch({headless:true,...(process.env.PWA_AUDIT_CHROMIUM?{executablePath:process.env.PWA_AUDIT_CHROMIUM}:{})});
      const context=await browser.newContext({
        serviceWorkers:"allow",viewport:device==="mobile"?{width:360,height:800}:{width:1280,height:800},
        isMobile:device==="mobile",hasTouch:device==="mobile"
      });
      let server=await serveBuild(),port=server.port;
      const url="http://127.0.0.1:"+port+prefix;
      try{
        const page=await context.newPage();
        page.on("dialog",dialog=>void dialog.accept()); // all data synthetic
        await page.goto(url,{waitUntil:"networkidle"});await ready(page);await done(page);
        await page.locator("#source").fill(draft);
        await inspectArchive(page);
        if(scenario==="checksum"){
          await page.locator("#archive-integrity-run").click();
          await page.waitForSelector("#archive-integrity-summary:not([hidden])");
          assert.match(await page.locator("#archive-integrity-summary").textContent(),/1 matched/);
        }
        await server.stop();server=undefined;
        await assert.rejects(()=>fetch(url));
        await context.setOffline(true);
        await page.waitForFunction(()=>!navigator.onLine);
        await sleep(1750);await ready(page);
        // All three actions now run in fresh instances of the lighter archive worker.
        assert.ok(await evict(page,"archive-worker.js")>0);
        const before=await page.locator("#archive-summary").textContent();
        await action(page,scenario);
        let invalidated=false;
        try{
          await page.waitForFunction(()=>document.querySelector("#offline-status").dataset.cache!=="ready",null,{timeout:3500});
          await page.waitForFunction(()=>/incomplete/.test(document.querySelector("#offline-status").textContent),null,{timeout:8000});
          invalidated=true;
        }catch{}
        console.log("RECOVERY",device,scenario,"invalidated",invalidated,"badge",await page.locator("#offline-status").textContent());
        assert.equal(await page.locator("#source").inputValue(),draft);
        if(scenario!=="inventory")assert.equal(await page.locator("#archive-summary").textContent(),before);
        // Repair uses matching online build bytes, then retry the actual action.
        server=await serveBuild(port);
        await context.setOffline(false);await ready(page);
        if(scenario==="checksum"){
          await page.locator("#archive-integrity-run").click();
          await page.waitForSelector("#archive-integrity-summary:not([hidden])");
          assert.match(await page.locator("#archive-integrity-summary").textContent(),/1 matched/);
        }else if(scenario==="preview"){
          await page.locator("#archive-open-source").click();
          await page.waitForFunction(()=>/Opened in source editor/.test(document.querySelector("#archive-source-status").textContent));
          assert.equal(await page.locator("#source").inputValue(),content);
        } else await inspectArchive(page);
        console.log("RECOVERY",device,scenario,"reconnected-and-retried");
        if(!process.env.AUDIT_OBSERVE_ONLY)assert.equal(invalidated,true,"The failed offline operation must invalidate the stale Offline ready badge.");
      }finally{await context.close();await browser.close();await server?.stop();}
    });
  }
}
