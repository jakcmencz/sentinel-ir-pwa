import assert from "node:assert/strict";
import {makeZip} from "../tests/archive-fixtures.mjs";
import {chromium, firefox, webkit, devices} from "playwright";
import {checkZipNavigation} from "../tests/zip-navigation.mjs";

import { createServer } from "node:http";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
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

const server = process.argv[3]==="local" ? await serveBuild() : null;
assert.ok(server); const url = server.url;
const expected = process.env.APP_REVISION.slice(0,8);
const profile = process.argv[2];
const desktop = {viewport:{width:1280,height:800}};
const [engine, options] = {
  desktop: [chromium, desktop], firefox:[firefox, desktop],
  android: [chromium, devices["Pixel 7"]], iphone: [webkit, devices["iPhone 13"]]
}[profile];
const browser = await engine.launch();
let stage = "load published build";
try {
  const ctx = await browser.newContext({...options,serviceWorkers:"allow",acceptDownloads:false});
  const outside = [], errors = [], downloads = [];
  ctx.on("request", r=>{
    const u = new URL(r.url());
    if (/^https?:$/.test(u.protocol) && u.origin !== new URL(url).origin) outside.push(u.origin);
  });
  ctx.on("page", p=>{
    p.on("pageerror", e=>{console.log("OBSERVED",p===ctx.pages()[0]?"primary":"other",stage,e.message); errors.push(e.message);});
    p.on("console",m=>{if(m.text().startsWith("EVENT "))console.log(m.text())});
    p.on("crash", ()=>errors.push("page crash"));
    p.on("download", ()=>downloads.push(true));
  });
  await ctx.addInitScript(()=>{
    const recent=[];const a=window.trace={recent,deliveries:0,changes:0};
    window.ResizeObserver=class extends ResizeObserver {
      constructor(fn){
        super((items, observer)=>{
          a.deliveries++;
          recent.push([Math.round(performance.now()),items.map(i=>[i.target.id||i.target.tagName,i.contentRect.height])]);
          if(recent.length>5) recent.shift();
          fn(items,observer);
        });
      }
    };
    document.addEventListener("DOMContentLoaded",()=>{
      const el=document.querySelector("#assistant-open");
      if(el)new MutationObserver(events=>a.changes+=events.length).observe(el,{attributes:true,attributeFilter:["style"]});
    });
    window.addEventListener("error",e=>console.log("EVENT "+JSON.stringify({recent,error:e.message,active:document.activeElement?.id,age:Math.round(performance.now()),scan:document.querySelector("#archive-panel")?.dataset.scan,width:innerWidth,height:innerHeight})));
  });
  const page = await ctx.newPage();
  const version = async p => (await p.locator("#app-build").innerText()).trim();
  const ready = async p => {
    await p.locator('#result-panel[data-state="done"]').waitFor();
    await p.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60000});
    assert.equal(await version(p), expected);
    assert.ok(await p.evaluate(()=>!!navigator.serviceWorker.controller));
    assert.equal(await p.getAttribute("#local-ai-status","data-state"),"locked");
  };
  const response = await page.goto(url);
  assert.equal(response.status(),200);
  console.log("Published", profile, browser.version(), await version(page));
  await ready(page);
  await ctx.setOffline(true);
  await page.reload();await ready(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await page.fill("#source","// draft");
  page.on("dialog", dialog=>dialog.accept());
  const zip=makeZip(Array.from({length:101},(_,i)=>({name:"sample"+i+".js",content:"export const id="+i+";"})));
  const widths=[[390,844],[844,390],[320,568],[390,420]];
  const durations=[];
  for(let i=0;i<24;i++){
    stage="inventory "+i;
    await page.setInputFiles("#archive-input",{name:"same.zip",mimeType:"application/zip",buffer:zip});
    await page.locator('#archive-panel[data-scan="partial"]').waitFor({timeout:45000});
    await page.locator("#archive-detail-title").tap();
    await page.locator("#archive-next").tap();
    stage="ZIP resize "+i;
    for(const [width,height] of widths){
      const t=performance.now();
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      durations.push(Math.round(performance.now()-t));
    }
    await page.locator("#archive-resume").tap();
    await page.locator('#archive-panel[data-scan="finished"]').waitFor();
    stage="keyboard and help "+i;
    await page.locator(".assistant-help").tap();
    await page.locator("#assistant-question").fill("ZIP");
    await page.setViewportSize({width:390,height:330});
    await page.locator(".sa-close").tap();
    await page.setViewportSize({width:390,height:844});
    await page.locator("#archive-clear").tap();
    assert.equal(await page.inputValue("#source"),"// draft");
  }
  durations.sort((a,b)=>a-b);
  console.log("RESIZE",JSON.stringify({expected,cycles:24,viewportPairs:durations.length,median:durations[48],p95:durations[91],outside,errors,downloads,trace:await page.evaluate(()=>window.trace)}));
  await page.reload();await ready(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.deepEqual({outside,errors,downloads},{outside:[],errors:[],downloads:[]});
} catch(e) {
  console.error("FAILED",stage);
  throw e;
} finally {
  await browser.close();await server?.stop();
}
