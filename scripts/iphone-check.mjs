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
    const recent=[];
    window.ResizeObserver=class extends ResizeObserver {
      constructor(fn){
        super((items, observer)=>{
          recent.push([Math.round(performance.now()),items.map(i=>[i.target.id||i.target.tagName,i.contentRect.height])]);
          if(recent.length>5) recent.shift();
          fn(items,observer);
        });
      }
    };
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
  stage = "offline ZIP navigation and draft";
  await checkZipNavigation(page,url,!!options.hasTouch);
  assert.equal(await version(page),expected);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  console.log("ZIP continuation 100 -> 101 twice, filters, page, priority, draft OK");
  stage = "second offline tab";
  const other = await ctx.newPage();
  await other.goto(url);
  await ready(other);
  assert.equal(await other.evaluate(()=>navigator.onLine),false);
  assert.notEqual(await other.inputValue("#source"),"const unsaved = 1;");
  stage="second editor"; await other.fill("#source","export const secondTab = true;");
  await other.locator('#result-panel[data-state="stale"]').waitFor();
  await other.click("#analyze-button");
  await other.locator('#result-panel[data-state="done"]').waitFor();
  assert.equal(await other.textContent("#archive-report-identity"),"");
  stage="closing second tab"; await other.close();
  await page.bringToFront();
  assert.equal(await page.inputValue("#source"),"const unsaved = 1;");
  stage = "preview a deflated offline source";
  const code="export const preview = 'Příliš žluťoučký 🐎';";
  await page.setInputFiles("#archive-input",{name:"preview.zip",mimeType:"application/zip",
    buffer:makeZip([{name:"preview.js",content:code,deflate:true}])});
  await page.locator('#archive-panel[data-scan="finished"]').waitFor();
  if(!await page.locator("#archive-detail").evaluate(el=>el.open))await page.click("#archive-detail-title");
  await page.locator("#archive-list .archive-view-ir").first().click();
  stage="open source"; await page.click("#archive-open-source");
  await page.waitForFunction(text=>document.querySelector("#source").value===text,code);
  await page.locator('#result-panel[data-state="done"]').waitFor();
  stage="clear preview"; await page.click("#archive-clear");
  assert.equal(await page.inputValue("#source"),code);
  stage = "final offline reload";
  const start = performance.now();
  await page.reload({timeout:30000});
  await ready(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.equal(await page.textContent("#archive-report-identity"),"");
  console.log("FUNCTIONAL",JSON.stringify({offline:true,outside,errors,downloads,readyMs:Math.round(performance.now()-start)}));
  assert.deepEqual({outside,errors,downloads},{outside:[],errors:[],downloads:[]});
  console.log("PASS",JSON.stringify({profile,expected,offline:true,readyMs:Math.round(performance.now()-start),outside,errors,downloads}));
} catch(e) {
  console.error("FAILED",stage);
  throw e;
} finally {
  await browser.close();await server?.stop();
}
