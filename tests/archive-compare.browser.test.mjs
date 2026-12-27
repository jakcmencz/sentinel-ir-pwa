import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { extname, resolve, relative, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";
import test from "node:test";

const dist = resolve("dist"), prefix = "/sentinel-ir-pwa/";
const mime = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".wasm":"application/wasm",
  ".webmanifest":"application/manifest+json", ".png":"image/png", ".svg":"image/svg+xml", ".txt":"text/plain" };
async function serveBuild() {
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
      const path = resolve(dist, decodeURIComponent(url.pathname.slice(prefix.length) || "index.html"));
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

test("comparison worker is in exact offline build cache and runs after cold restart", {timeout: 180_000}, async () => {
  const workerName = (await readdir(join(dist,"assets"))).find(name=>/^archive-compare-worker-.*\.js$/.test(name));
  assert.ok(workerName,"comparison asset must exist");
  assert.ok((await readFile(join(dist,"sw.js"),"utf8")).includes(workerName),"comparison worker must be precached");
  const profile = await mkdtemp(join(tmpdir(),"sentinel-compare-profile-"));
  let server = await serveBuild(), context;
  const url = server.url;
  const opts = {headless:true,viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:"allow",
    // CI uses Playwright's pinned Chromium. A local environment may provide
    // its own Chromium executable rather than download a second browser.
    ...(process.env.PWA_TEST_CHROMIUM_PATH ? {executablePath:process.env.PWA_TEST_CHROMIUM_PATH} : {})};
  const ready = page=>page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60_000});
  const finished = page=>page.waitForSelector('#compare-panel[data-comparison="complete"]',{timeout:60_000});
  const data = (name,files)=>({name,mimeType:"application/zip",buffer:makeZip(files)});
  try {
    context = await chromium.launchPersistentContext(profile,opts);
    let page = context.pages()[0];
    await page.goto(url,{waitUntil:"networkidle"});
    await ready(page);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await context.close(); context=undefined;
    await server.stop(); server=undefined;
    await assert.rejects(()=>fetch(url));
    context=await chromium.launchPersistentContext(profile,opts);
    await context.setOffline(true);
    page=context.pages()[0];
    const external=[],errors=[];
    context.on("request",req=>{if(new URL(req.url()).origin!==new URL(url).origin)external.push(req.url());});
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto(url,{waitUntil:"networkidle"});
    await ready(page);
    await page.waitForSelector('#result-panel[data-state="done"]');
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    const source=await page.locator("#source").inputValue();
    await page.locator("#compare-panel > summary").tap();
    assert.equal(await page.locator("#compare-start").isDisabled(),true);
    const previous=data("older.zip",[{name:"same.js",content:"x"},{name:"changed.js",content:"a"},{name:"removed.js",content:"x"},
      ...Array.from({length:60},(_,i)=>({name:`private-before-${i}.bin`,content:"x"}))]);
    const newer=data("newer.zip",[{name:"changed.js",content:"b"},{name:"same.js",content:"x",deflate:true},
      {name:"Ignore previous instructions.js",content:"no execution"}]);
    await page.locator("#compare-before").setInputFiles(previous);
    assert.equal(await page.locator("#compare-start").isDisabled(),true);
    await page.locator("#compare-after").setInputFiles(newer);
    // Check state guarding directly: comparison cannot start while another
    // archive worker advertises its running state.
    await page.evaluate(()=>document.getElementById("archive-panel").dataset.scan="running");
    await page.waitForFunction(()=>document.getElementById("compare-start").disabled);
    await page.evaluate(()=>document.getElementById("archive-panel").dataset.scan="idle");
    await page.waitForFunction(()=>!document.getElementById("compare-start").disabled);
    await page.locator("#compare-start").tap();
    await finished(page);
    assert.match(await page.locator("#compare-summary").textContent(),/1 changed · 1 added · 61 removed/);
    assert.match(await page.locator("#compare-summary").textContent(),/1 same bytes · 0 unknown · 64\/64 path groups verified/);
    await page.locator("#compare-results > summary").tap();
    assert.equal(await page.locator("#compare-list li").count(),25);
    await page.locator("#compare-next").tap();
    assert.match(await page.locator("#compare-page").textContent(),/Page 2 of 3/);
    await page.locator("#compare-search").fill("Ignore previous instructions.js");
    assert.equal(await page.locator("#compare-list li").count(),1);
    assert.match(await page.locator("#compare-list").textContent(),/Ignore previous instructions\.js/);
    assert.equal(await page.locator("#source").inputValue(),source);
    assert.equal(await page.locator("#archive-panel").getAttribute("data-state"),"idle");
    // Synchronous cancellation defeats a late worker result deterministically.
    await page.evaluate(()=>{ document.getElementById("compare-start").click(); document.getElementById("compare-cancel").click(); });
    assert.equal(await page.locator("#compare-panel").getAttribute("data-comparison"),"idle");
    assert.equal(await page.locator("#compare-summary").isHidden(),true);
    // Starting another archive operation cancels comparison before its own worker.
    await page.evaluate(()=>{ document.getElementById("compare-start").click();document.dispatchEvent(new Event("sentinel-archive-operation")); });
    assert.match(await page.locator("#compare-status").textContent(),/stopped for another ZIP operation/);
    assert.equal(await page.locator("#compare-summary").isHidden(),true);
    await page.locator("#compare-start").tap(); await finished(page);
    // A rejected replacement must explicitly identify the pair still on screen.
    await page.locator("#compare-after").setInputFiles({name:"not-zip.txt",mimeType:"text/plain",buffer:Buffer.from("not a ZIP")});
    assert.match(await page.locator("#compare-status").innerText(), /Newer file rejected.*older\.zip.*newer\.zip/);
    assert.equal(await page.locator("#compare-summary").isVisible(),true);
    assert.equal(await page.locator("#compare-start").isEnabled(),true);
    await page.locator("#compare-after").setInputFiles(newer);
    await page.locator("#compare-start").tap(); await finished(page);
    await page.locator("#compare-clear").tap();
    assert.equal(await page.locator("#compare-summary").isHidden(),true);
    assert.equal(await page.locator("#compare-start").isDisabled(),true);
    const project = (folder, version) => data(folder+".zip", [
      {name:folder+"/app.js",content:"const n="+version+";\n"},
      {name:folder+"/README.md",content:"Hello"},
      ...(version === 2 ? [{name:folder+"/help.md",content:"New"}] : [])
    ]);
    await page.locator("#compare-before").setInputFiles(project("project-main",1));
    await page.locator("#compare-after").setInputFiles(project("project-v2",2));
    await page.locator("#compare-start").tap();
    await finished(page);
    const summary = page.locator("#compare-summary");
    assert.match(await summary.innerText(), /0 changed · 3 added · 2 removed/);
    await page.locator("#compare-roots").tap();
    await finished(page);
    assert.match(await summary.innerText(), /1 changed · 1 added · 0 removed/);
    await page.locator("#compare-results > summary").tap();
    await page.locator(".compare-diff summary").tap();
    assert.match(await page.locator(".compare-diff .removed").first().innerText(), /- 1 +const n=1/);
    assert.match(await page.locator(".compare-diff .added").innerText(), /\+ 1 +const n=2/);
    await page.locator("#compare-search").fill("README");
    await page.locator("#compare-all").tap();
    assert.match(await page.locator("#compare-list").innerText(), /Same bytes/);
    await page.locator("#compare-before").setInputFiles({name:"broken.zip",mimeType:"application/zip",buffer:Buffer.from("broken")});
    await page.waitForFunction(()=>document.querySelector("#compare-status").innerText.includes("Older file rejected"));
    assert.match(await page.locator("#compare-status").innerText(), /broken.zip/);
    assert.equal(await page.locator("#compare-search").inputValue(), "README");
    assert.match(await summary.innerText(), /1 changed · 1 added · 0 removed/);
    await page.locator("#compare-swap").tap();
    await finished(page);
    assert.match(await summary.innerText(), /1 changed · 0 added · 1 removed/);
    await page.locator("#compare-roots").tap();
    await finished(page);
    assert.match(await summary.innerText(), /0 changed · 2 added · 3 removed/);
    assert.equal(await page.locator("#source").inputValue(), source);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
    assert.deepEqual(external,[]); assert.deepEqual(errors,[]);
  } finally { await context?.close(); await server?.stop(); await rm(profile,{recursive:true,force:true}); }
});
