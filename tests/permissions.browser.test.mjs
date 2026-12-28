import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { chromium } from "playwright";
import test from "node:test";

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

async function setup(t) {
  const server = await serveBuild();
  t.after(() => server.stop());
  const browser = await chromium.launch({headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:320,height:570},hasTouch:true,isMobile:true});
  const unexpected = [];
  context.on("request", r => {
    if (new URL(r.url()).origin !== new URL(server.url).origin || r.url().endsWith("wllama.wasm")) unexpected.push(r.url());
  });
  const page = await context.newPage();
  page.on("pageerror", e => unexpected.push(e.message));
  return {page, url:server.url, unexpected};
}

test("refusal, Escape, language change and independent offline permissions", {timeout:120000}, async t => {
  const {page,url,unexpected} = await setup(t);
  await page.addInitScript(() => {
    window.probes = 0;
    Object.defineProperty(window, "LanguageModel", {configurable:true, value:{
      availability: async () => { window.probes++; return "available"; },
      create: async () => { throw Error("Unexpected model creation"); }
    }});
  });
  await page.goto(url);
  await page.waitForSelector('#offline-status[data-cache="ready"]');
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#result-panel[data-state="done"]');
  assert.equal(await page.textContent("#local-ai-preview"), "");
  await page.evaluate(() => {
    for (const id of ["local-ai-check","copy-mcp-command","mcp-review-pause"]) document.getElementById(id).click();
  });
  assert.equal(await page.getAttribute("#mcp-pause-status","data-state"),"idle");
  assert.equal(await page.evaluate(() => window.probes),0);
  await page.tap("#enable-ai");
  assert.equal(await page.inputValue("#permission-language"), "en");
  assert.ok(await page.isDisabled("#permission-accept"));
  await page.evaluate(() => document.getElementById("permission-check").click());
  assert.ok(await page.isDisabled("#permission-accept"));
  await page.uncheck("#permission-check");
  await page.check("#permission-check");
  await page.evaluate(() => document.getElementById("permission-accept").click());
  assert.ok(await page.isVisible("#permission-dialog"));
  await page.selectOption("#permission-language","cs");
  assert.ok(await page.isDisabled("#permission-accept"));
  assert.equal(await page.textContent("#permission-decline"),"Odmítnout");
  for (const code of await page.locator("#permission-language option").evaluateAll(opts => opts.map(o => o.value))) {
    await page.selectOption("#permission-language",code);
    assert.ok(await page.locator("#permission-dialog").evaluate(d=>d.scrollWidth<=d.clientWidth+1),code);
  }
  await page.tap("#permission-decline");
  await page.tap("#enable-mcp");
  await page.keyboard.press("Escape");
  assert.ok(await page.isHidden(".mcp-integration"));
  await page.fill("#source","const test = 42;");
  await page.click("#analyze-button");
  await page.waitForSelector('#result-panel[data-state="done"]');
  assert.equal(await page.evaluate(() => window.probes),0);
  await grant(page,"mcp");
  assert.ok(await page.isVisible("#copy-mcp-command"));
  assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
  await page.reload();
  await grant(page,"ai");
  await page.waitForSelector('#local-ai-status[data-state="available"]');
  assert.ok(await page.isHidden(".mcp-integration"));
  assert.deepEqual(unexpected,[]);
});

test("each direct model URL requires fresh permission before links or saved files work", {timeout:120000}, async t => {
  const {page,url,unexpected} = await setup(t);
  for (const profile of ["qwen3","qwen-coder","deepseek-r1-distill"]) {
    await page.goto(url+"local-models/?profile="+profile);
    await page.waitForSelector("#permission-dialog");
    assert.equal(await page.getAttribute("#model-download","href"),null);
    await page.click("#permission-decline");
    assert.ok(await page.isHidden("#model-controls"));
    await page.evaluate(()=>{ for(const id of ["prepare","model-load"]) document.getElementById(id).click(); });
    assert.equal(await page.getAttribute("#model-download","href"),null);
    await page.click("#enable-models");
    await grant(page,"models");
    assert.equal(await page.inputValue("#model-select"),profile);
    const file = new URL(await page.getAttribute("#model-download","href"));
    assert.equal(file.hostname,"huggingface.co");
    const card = new URL(await page.getAttribute("#model-card","href"));
    assert.equal(card.origin,file.origin);
    assert.equal(card.pathname,file.pathname.slice(0,file.pathname.lastIndexOf("/")).replace("/resolve/","/tree/"));
    await page.reload();
    await page.waitForSelector("#permission-dialog");
    assert.ok(await page.isHidden("#model-controls"));
    assert.equal(await page.getAttribute("#model-download","href"),null);
  }
  assert.deepEqual(unexpected,[]);
});
