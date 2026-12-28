import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, relative, extname } from "node:path";
import { chromium } from "playwright";
import test, { before, after } from "node:test";

const dist=resolve("dist"), prefix="/sentinel-ir-pwa/";
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain"};
let browser, server, appUrl;
before(async()=>{
  server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://localhost").pathname;
      if(!path.startsWith(prefix)){res.writeHead(404).end();return;}
      const target=resolve(dist,decodeURIComponent(path.slice(prefix.length)||"index.html"));
      if(relative(dist,target).startsWith("..")){res.writeHead(404).end();return;}
      res.setHeader("Content-Type",mime[extname(target)]||"application/octet-stream");
      res.end(await readFile(target));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  appUrl="http://127.0.0.1:"+server.address().port+prefix;
  browser=await chromium.launch({headless:true});
});
after(async()=>{
  await browser?.close();
  if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}
});

test("optional runtime detects corrupted serving metadata despite identical cached bytes",async()=>{
  const context=await browser.newContext({serviceWorkers:"allow"});
  try{
    const page=await context.newPage();
    await page.goto(appUrl+"local-models/index.html"); await grant(page, "models");
    await page.waitForSelector('#runtime-status[data-state="unavailable"]');
    await page.locator("#prepare").click();
    await page.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    for(const [header,value] of [
      ["content-disposition","attachment; filename=runner.html"],
      ["content-type","text/html; charset=utf-16"],
    ]){
      await page.evaluate(async([header,value])=>{
        const key=(await caches.keys()).find(n=>n.startsWith("sentinel-local-models-"));
        const cache=await caches.open(key);
        const request=(await cache.keys()).find(r=>r.url.endsWith("/index.html"));
        const response=await cache.match(request);
        const headers=new Headers(response.headers);
        headers.set(header,value);
        await cache.put(request,new Response(await response.arrayBuffer(),{headers}));
      },[header,value]);
      const missing=await page.evaluate(async()=>{
        const channel=new MessageChannel();
        const reply=new Promise(resolve=>channel.port1.onmessage=e=>{channel.port1.close();resolve(e.data);});
        navigator.serviceWorker.controller.postMessage({type:"MODEL_CACHE_STATUS"},[channel.port2]);
        return (await reply).missing;
      });
      assert.equal(missing,1,"bad "+header+" must invalidate readiness");
      await page.evaluate(async()=>{
        const channel=new MessageChannel();
        const reply=new Promise(resolve=>channel.port1.onmessage=e=>{channel.port1.close();resolve(e.data);});
        navigator.serviceWorker.controller.postMessage({type:"MODEL_CACHE_STATUS",repair:true},[channel.port2]);
        if((await reply).missing!==0)throw Error("Repair did not restore valid metadata.");
      });
    }
  }finally{await context.close();}
});
