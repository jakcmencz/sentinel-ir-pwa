// Run from the repository root after npm run build. Only synthetic files are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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

const browser = await engine.launch();
try {
  const context = await browser.newContext({...options,serviceWorkers:"allow"});
  let outside=0,errors=0;
  context.on("request", r=>{
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==new URL(server.url).origin) outside++;
  });
  context.on("weberror",()=>errors++);
  const ready = async p=>{
    await p.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
    await p.waitForSelector('#result-panel[data-state="done"]');
  };
  const page=await context.newPage();
  await page.goto(server.url);
  await ready(page);
  await server.stop();
  await context.setOffline(true);
  const started=performance.now();
  function med(list){return Math.round(list.sort((x,y)=>x-y)[Math.floor(list.length/2)])}
  async function sample(p,phase,n) {
    const rows=[];
    await p.bringToFront();
    for(let i=0;i<n;i++) {
      const t=performance.now();
      await p.reload();
      const load=performance.now();
      await ready(p);
      const end=performance.now();
      const nav=await p.evaluate(()=>performance.getEntriesByType("navigation")[0].loadEventEnd);
      rows.push([load-t,end-load,end-t,nav]);
    }
    const names=["reloadMs","waitAfterLoadMs","readyMs","browserLoadMs"];
    console.log("MEASURE "+JSON.stringify({profile,phase,n,...Object.fromEntries(names.map((k,i)=>[k,med(rows.map(x=>x[i]))]))}));
    assert.equal(await p.evaluate(()=>navigator.onLine),false);
  }
  await sample(page,"warm",8);
  await sample(page,"initial",64);
  let repeats=0;
  while(repeats<2400 && performance.now()-started<525000){
    await sample(page,"reload-only-"+repeats,100);
    repeats+=100;
  }
  // Alternate old and fresh tabs in one browser context with the same warm cache.
  const newer=await context.newPage();
  await newer.goto(server.url);
  await ready(newer);
  await sample(newer,"fresh-warm",8);
  await sample(page,"old-A",40);
  await sample(newer,"new-A",40);
  await sample(newer,"new-B",40);
  await sample(page,"old-B",40);
  console.log("END "+JSON.stringify({profile,repeats,outside,errors}));
  assert.deepEqual({outside,errors},{outside:0,errors:0});
} finally { await browser.close(); await server.stop().catch(()=>{}); }
