import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";

// A normal-user workflow with benign synthetic source files. No third-party
// traffic, no code execution, no model downloads; the server is stopped before
// stress testing to make an offline fallback impossible.
const prefix = "/sentinel-ir-pwa/";
const root = resolve("dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };
async function serve() {
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (!path.startsWith(prefix)) return res.writeHead(404).end();
      const file = resolve(root, decodeURIComponent(path.slice(prefix.length) || "index.html"));
      if (relative(root, file).startsWith("..")) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }).end(await readFile(file));
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise((ok, err) => server.once("error", err).listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${server.address().port}${prefix}`, async stop() { server.closeAllConnections(); await new Promise(ok => server.close(ok)); } };
}
const launchOptions = { headless: true, serviceWorkers: "allow", ...(process.env.PWA_TEST_CHROMIUM_PATH ? { executablePath: process.env.PWA_TEST_CHROMIUM_PATH } : {}) };
const ready = page => page.waitForSelector('#offline-status[data-cache="ready"]', { timeout: 60_000 });
const done = page => page.waitForSelector('#result-panel[data-state="done"]', {timeout: 30_000});
const file = (name, files) => ({name, mimeType:"application/zip", buffer:makeZip(files)});
const comparisonDone = page => page.waitForSelector('#compare-panel[data-comparison="complete"]', {timeout: 120_000});
const clean = Array.from({length:1000}, (_,i) => ({name:`src/file-${String(i).padStart(4,"0")}.js`,content:`export const value = ${i};\n`,deflate:i%2===0}));
const draft = "const unsavedMorningDraft = 42;\n";

test("morning stress: offline cold restart, five languages, maximum ZIP scan and comparison", {timeout: 300_000}, async t => {
  let server = await serve(), context;
  const url = server.url, origin = new URL(url).origin;
  const profile = await mkdtemp(join(tmpdir(), "sentinel-morning-"));
  const opts = {...launchOptions, viewport:{width:360,height:800}, isMobile:true, hasTouch:true, acceptDownloads:true};
  try {
    context = await chromium.launchPersistentContext(profile, opts);
    let page = context.pages()[0];
    await page.goto(url); await ready(page); await done(page);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.close(); context = undefined;
    await server.stop(); server = undefined;
    await assert.rejects(() => fetch(url));
    context = await chromium.launchPersistentContext(profile, opts);
    await context.setOffline(true);
    page = context.pages()[0];
    const external = [], errors = [];
    context.on("request", req => { if (!req.url().startsWith(origin + "/")) external.push(req.url()); });
    page.on("pageerror", err => errors.push(String(err)));
    await page.goto(url); await grant(page, "mcp"); await ready(page); await done(page);
    assert.equal(await page.evaluate(() => navigator.onLine),false);
    await page.locator('#offline-check > summary').tap();
    await page.locator('#check-again').tap();
    await page.waitForFunction(() => /core files verified/.test(document.querySelector('#core-check').textContent));
    assert.match(await page.locator('#engine-check').innerText(),/Optional AI|model engine/i);
    const examples = [["javascript", "const value = 42;"], ["typescript", "const value: number = 42;"], ["tsx", "export const View = () => <div>Hello</div>;"], ["python", "def greet():\n    return 'Hello'\n"], ["rust", "fn main() { let n = 42; }"]];
    let iterations=0;
    for (let cycle=0;cycle<4;cycle++) for (const [language, code] of examples) {
      await page.locator('#language-select').selectOption(language);
      await page.locator('#source').fill(code + (language==="python"?`# ${cycle}\n`:`\n// ${cycle}`));
      await page.locator('#analyze-button').tap(); await done(page);
      assert.equal(JSON.parse(await page.locator('#ir-output').textContent()).analysisStatus,"complete");
      assert.match(await page.locator('#result-meta').innerText(),new RegExp(language,"i"));
      iterations++;
    }
    t.diagnostic(`Offline editor iterations: ${iterations}`);
    await page.locator('#language-select').selectOption('javascript');
    await page.locator('#source').fill(draft);
    await page.locator('#editor-fullscreen-button').tap();
    for (const [width,height] of [[800,360],[360,800],[320,640],[390,844]]) {
      await page.setViewportSize({width,height});
      await page.waitForFunction(w=>document.documentElement.clientWidth===w,width);
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      assert.ok(await page.locator('#source-fullscreen-close').evaluate((el)=>el.getBoundingClientRect().right<=innerWidth+1));
    }
    await page.locator('#source-fullscreen-close').tap();
    assert.equal(await page.locator('#source').inputValue(),draft);
    const zip = file('project.zip', clean);
    let start = performance.now();
    await page.locator('#archive-input').setInputFiles(zip);
    let batches=1;
    while (true) {
      await page.waitForSelector('#archive-panel[data-scan="partial"],#archive-panel[data-scan="finished"]',{timeout:120_000});
      if (await page.locator('#archive-panel').getAttribute('data-scan')==='finished') break;
      assert.ok(batches<11,'batch limit progress stalled');
      await page.locator('#archive-resume').tap();
      batches++;
      await page.waitForFunction(()=>document.querySelector('#archive-panel').dataset.scan!=="partial",null,{timeout:10_000}).catch(()=>{});
    }
    assert.match(await page.locator('#archive-summary').innerText(),/1,?000\/1,?000 files checked/);
    assert.equal(batches,10);
    assert.equal(await page.locator('#source').inputValue(),draft);
    t.diagnostic(`ZIP: 1000 checked in ${batches} batches, ${Math.round(performance.now()-start)} ms`);
    // JSON download is a real UI operation, not a read of internal variables.
    const downloadPromise=page.waitForEvent('download');
    await page.locator('#archive-download-report').tap();
    const download=await downloadPromise;
    const report=JSON.parse(await readFile(await download.path(),"utf8"));
    assert.equal(report.files.length,1000);
    assert.equal(report.coverage.failed,0);
    assert.equal(report.coverage.skippedByBudget,0);
    assert.equal(new Set(report.files.map(item=>item.path)).size,1000);
    await page.locator('#compare-panel > summary').tap();
    const after=clean.slice(0,950).map((entry,i)=>i<125 ? {...entry,content:`export const value = ${i+1000};\n`} : {...entry,deflate:!entry.deflate});
    after.push(...Array.from({length:50},(_,i)=>({name:`src/new-${String(i).padStart(4,"0")}.js`,content:`export const added = ${i};\n`})));
    await page.locator('#compare-before').setInputFiles(zip);
    await page.locator('#compare-after').setInputFiles(file('new.zip',after.reverse()));
    start=performance.now();
    await page.locator('#compare-start').tap(); await comparisonDone(page);
    const summary=await page.locator('#compare-summary').innerText();
    assert.match(summary,/125 changed · 50 added · 50 removed/);
    assert.match(summary,/825 same bytes · 0 unknown/);
    t.diagnostic(`ZIP comparison: ${summary.replace(/\s+/g,' ')} (${Math.round(performance.now()-start)} ms)`);
    await page.locator('#compare-results > summary').tap();
    await page.locator('#compare-next').tap();
    assert.match(await page.locator('#compare-page').innerText(),/Page 2 of 9/);
    await page.locator('#compare-search').fill('new-0049.js');
    assert.equal(await page.locator('#compare-list li').count(),1);
    assert.match(await page.locator('#compare-list').innerText(),/new-0049\.js/);
    await page.locator('#compare-after').setInputFiles({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('ordinary text')});
    assert.match(await page.locator('#compare-status').innerText(),/Newer file rejected/);
    assert.equal(await page.locator('#compare-summary').innerText(),summary);
    assert.equal(await page.locator('#source').inputValue(),draft);
    await page.locator('#compare-swap').tap(); await comparisonDone(page);
    assert.match(await page.locator('#compare-summary').innerText(),/125 changed · 50 added · 50 removed/);
    assert.equal(await page.locator('#archive-panel').getAttribute('data-scan'),'finished');
    await page.locator('#mcp-review-pause').tap();
    await page.waitForSelector('#mcp-pause-status[data-state="paused"]');
    await page.locator('#mcp-review-resume').tap();
    assert.match(await page.locator('#mcp-pause-status').innerText(),/Pause ended/);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
  } finally { await context?.close(); await server?.stop(); await rm(profile,{recursive:true,force:true}); }
});

test("morning stress: desktop offline keyboard, copy, filter and repeated ZIP workflow", {timeout: 180_000}, async t => {
  let server = await serve(), browser;
  const url = server.url;
  try {
    browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
    const context=await browser.newContext({viewport:{width:1366,height:768},serviceWorkers:'allow',permissions:['clipboard-read','clipboard-write']});
    const page=await context.newPage(), origin=new URL(url).origin, external=[],errors=[];
    context.on('request',req=>{if(/^https?:/.test(req.url())&&new URL(req.url()).origin!==origin)external.push(req.url());});
    page.on('pageerror',err=>errors.push(String(err)));
    await page.goto(url);await ready(page);await done(page);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await context.setOffline(true);await server.stop();server=undefined;
    await page.reload();await ready(page);await done(page);
    const code='const desktopAudit = 42;\n';
    await page.evaluate(value=>navigator.clipboard.writeText(value),code);
    await page.locator('#paste-code').click();
    await page.waitForFunction(value=>document.querySelector('#source').value===value,code);
    await page.locator('#source').press('Control+Enter');await done(page);
    const ir=JSON.parse(await page.locator('#ir-output').textContent());assert.equal(ir.analysisStatus,'complete');
    await page.locator('#tab-button-ir').click();await page.locator('#copy-ir').click();
    // The clipboard write is asynchronous; wait for its user-visible success.
    await page.waitForFunction(()=>document.querySelector('#copy-ir').textContent==='Copied');
    assert.deepEqual(JSON.parse(await page.evaluate(()=>navigator.clipboard.readText())),ir);
    await page.locator('#compare-panel > summary').click();
    for(let i=0;i<3;i++){
      const entries=Array.from({length:60},(_,n)=>({name:`project-main/src/f-${String(n).padStart(2,'0')}.js`,content:`const n=${n};`}));
      const newer=entries.map((e,n)=>({name:e.name.replace('project-main','project-next'),content:`const n=${n+i+1};`}));
      await page.locator('#compare-before').setInputFiles(file('before.zip',entries));
      await page.locator('#compare-after').setInputFiles(file('after.zip',newer));
      await page.locator('#compare-start').click();await comparisonDone(page);
      assert.match(await page.locator('#compare-summary').innerText(),/0 changed · 60 added · 60 removed/);
      await page.locator('#compare-roots').click();await comparisonDone(page);
      assert.match(await page.locator('#compare-summary').innerText(),/60 changed · 0 added · 0 removed/);
      await page.locator('#compare-results > summary').click();
      await page.locator('#compare-next').click();assert.match(await page.locator('#compare-page').innerText(),/Page 2 of 3/);
      await page.locator('#compare-search').fill('f-59.js');assert.equal(await page.locator('#compare-list li').count(),1);
      await page.locator('#compare-clear').click();assert.ok(await page.locator('#compare-summary').isHidden());
      assert.equal(await page.locator('#source').inputValue(),code);
      assert.deepEqual(JSON.parse(await page.locator('#ir-output').textContent()),ir);
    }
    for(const width of [320,360,768,1024,1366]){
      await page.setViewportSize({width,height:768});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= document.documentElement.clientWidth+1),`width ${width}`);
    }
    assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>navigator.onLine),false);
    t.diagnostic('3 ZIP comparison cycles, 5 viewport widths, real clipboard, no requests off-origin or page errors');
    await context.close();
  }finally{await browser?.close();await server?.stop();}
});
