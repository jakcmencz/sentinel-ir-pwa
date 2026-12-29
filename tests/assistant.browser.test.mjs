import { checkQuestions, checkCoverage, checkArchiveTransitions } from "./guide-decisions.mjs";
import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";

const prefix = "/sentinel-ir-pwa/";
const root = resolve("dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };
async function serve() {
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (!path.startsWith(prefix)) return res.writeHead(404).end();
      const name = decodeURIComponent(path.slice(prefix.length));
      const file = resolve(root, !name || name.endsWith("/") ? name + "index.html" : name);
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

test("Offline assistant guides a partial ZIP only after consent and works on the prepared model page", async t => {
  const server = await serve();
  let stopped = false;
  t.after(async () => { if (!stopped) await server.stop(); });
  const browser = await chromium.launch(launchOptions);
  t.after(() => browser.close());
  const ctx = await browser.newContext({locale:"cs-CZ", viewport:{width:360,height:800}, isMobile:true, hasTouch:true});
  const page = await ctx.newPage();
  const errors = [];
  ctx.on("page", p => p.on("pageerror", e => errors.push(e.message)));
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(server.url);
  await ready(page);
  await page.selectOption("#offline-model-choice","qwen3");
  const popup = page.waitForEvent("popup");
  await page.click("#open-local-models");
  const runner = await popup; await grant(runner, "models");
  await runner.waitForSelector('#runtime-status[data-state="unavailable"]');
  await runner.click("#prepare");
  await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120_000});
  await server.stop();
  stopped = true;
  await ctx.setOffline(true);
  await page.reload();
  await done(page);
  await runner.reload(); await grant(runner, "models");
  await runner.waitForSelector('#runtime-status[data-state="ready"]');
  ctx.setDefaultTimeout(5000);
  const traffic = [];
  ctx.on("request", r => traffic.push(r.url()));
  const panel = page.locator("#assistant-panel");
  const choose = name => panel.getByRole("button",{name,exact:true}).click();
  async function ask(question) {
    await page.fill("#assistant-question", question);
    await page.press("#assistant-question","Enter");
    assert.equal(await page.inputValue("#assistant-question"),"");
  }
  for(const [width,height] of [[320,568],[393,873],[360,800]]) {
    await page.setViewportSize({width,height});
    await page.waitForFunction(()=>{
      const launcher=document.getElementById("assistant-open");
      const a=launcher.getBoundingClientRect();
      if(!a.width || a.top<0 || a.bottom>innerHeight) return false;
      if(Math.abs(innerHeight-a.bottom-parseFloat(getComputedStyle(launcher).bottom))>1) return false;
      if(getComputedStyle(launcher).visibility!=="visible") return true;
      return [...document.querySelectorAll("button,a[href],label,summary,input,textarea,select")].every(node=>{
        if(node===launcher) return true;
        const b=node.getBoundingClientRect();
        return !b.width || !b.height || b.right<=a.left || b.left>=a.right || b.top>=a.bottom || b.bottom<=a.top;
      });
    });
  }
  assert.equal(await page.evaluate(()=>navigator.language),"cs-CZ");
  assert.equal(await page.innerText(".assistant-help"),"Help");
  await page.tap(".assistant-help");
  assert.equal(await panel.getAttribute("lang"),"en");
  assert.match(await panel.innerText(),/What do you need help with/);
  await choose("Česky");
  assert.equal(await panel.getAttribute("lang"),"cs");
  for (const [width,height] of [[320,568],[390,844],[800,360],[1366,768],[360,800]]) {
    await page.setViewportSize({width,height});
    assert.ok(await panel.evaluate(n=> n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1));
  }
  await ask("porovnat dva zipy");
  assert.match(await panel.innerText(),/Jak porovnat dva ZIPy/);
  await ask("qwen3");
  assert.match(await panel.innerText(),/DeepSeek/);
  await ask("letadlo");
  await choose("Zjistit stav…");
  await choose("Pouze vysvětlit");
  assert.equal(await panel.locator(".sa-choices .sa-primary").count(),0);
  await ask("xyz123");
  assert.match(await panel.innerText(),/nerozumím/);
  await page.fill("#assistant-question","never retain this draft");
  await page.keyboard.press("Escape");
  await panel.waitFor({state:"hidden"});
  await page.waitForFunction(()=>document.querySelector("#assistant-question").value==="");
  assert.equal(await page.evaluate(()=>document.activeElement.classList.contains("assistant-help")),true);
  assert.deepEqual(traffic,[]);
  await page.locator("#archive-input").setInputFiles(file("private.zip",Array.from({length:101},(_,i)=>({
    name:"private/file-"+i+".js",content:"export const i="+i+";"
  }))));
  await page.waitForSelector('#archive-panel[data-scan="partial"]',{timeout:60_000});
  assert.ok(traffic.every(url => url.startsWith(server.url)));
  traffic.length = 0;
  await page.click(".assistant-help");
  await ask("zip se zastavil");
  await choose("Zjistit stav…");
  assert.doesNotMatch(await panel.innerText(),/100\/101/);
  await choose("Zamítnout");
  assert.match(await panel.innerText(),/Stav jsem nepřečetl/);
  await ask("zip status");
  await choose("Zjistit stav…");
  await choose("Povolit jednou");
  assert.match(await panel.innerText(),/100\/101/);
  assert.doesNotMatch(await panel.innerText(),/private/);
  await choose("Ukaž mi jak");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"archive-resume");
  assert.equal(await page.getAttribute("#archive-panel","data-scan"),"partial");
  assert.deepEqual(traffic,[]);
  await page.tap("#archive-resume");
  await page.waitForSelector('#archive-panel[data-scan="finished"]');
  assert.ok(traffic.every(url => url.startsWith(server.url)));
  traffic.length = 0;
  await runner.tap(".assistant-help");
  const model = runner.locator("#assistant-panel");
  assert.equal(await runner.innerText(".assistant-help"),"Help");
  assert.equal(await model.getAttribute("lang"),"en");
  await model.getByText("Česky",{exact:true}).click();
  assert.equal(await model.getAttribute("lang"),"cs");
  await model.getByText("English",{exact:true}).click();
  await runner.fill("#assistant-question","engine");
  await runner.press("#assistant-question","Enter");
  await model.getByText("Check status…",{exact:true}).click();
  await model.getByText("Allow once",{exact:true}).click();
  assert.match(await model.innerText(),/Engine ready/);
  await model.getByText("Show me where",{exact:true}).click();
  assert.equal(await runner.evaluate(()=>document.activeElement.id),"model-select");
  assert.equal(await runner.inputValue("#model-select"),"qwen3");
  assert.ok(await runner.isDisabled("#model-load"));
  assert.deepEqual(errors,[]);
  assert.deepEqual(traffic,[]);
});

test("Desktop guide works without the model engine and never opens a control on behalf of the user", async t => {
  const server = await serve();
  t.after(() => server.stop());
  const browser = await chromium.launch(launchOptions);
  t.after(() => browser.close());
  const page = await browser.newPage({locale:"en-US", viewport:{width:1366,height:768}});
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.goto(server.url);
  await done(page);
  await ready(page);
  await page.context().setOffline(true);
  await page.reload();
  await done(page);
  await ready(page);
  page.setDefaultTimeout(5000);
  const panel = page.locator("#assistant-panel");
  const source = await page.inputValue("#source");
  assert.equal(await page.locator(".cache-status-row .assistant-help").count(),0);
  await page.click(".assistant-help");
  assert.equal(await panel.getAttribute("lang"),"en");
  for (const [query,heading] of [
    ["Sentinel IR code", "Analyze code on a phone"],
    ["incomplete", "Read signals and risk"],
    ["compact ir", "What is Compact IR?"],
    ["mcp offline", "Set up MCP offline"],
    ["qwen coder", "Which model fits my device?"],
    ["GGUF", "GGUF will not load"],
    ["zip checksum", "Verify a checksum"],
    ["porovnat dva ZIPy", "Compare two ZIPs"],
    ["airplane mode", "Can I use airplane mode?"]
  ]) {
    await page.fill("#assistant-question",query);
    await page.press("#assistant-question","Enter");
    assert.equal(await panel.locator("h2").innerText(),heading);
  }
  await panel.getByText("Check status…",{exact:true}).click();
  // Returning to a visible tab starts a fresh asynchronous cache check.
  // Read once in the same task so the worker cannot have replied yet.
  await panel.getByText("Allow once",{exact:true}).evaluate(button=>{
    document.dispatchEvent(new Event("visibilitychange"));
    button.click();
  });
  assert.match(await panel.innerText(),/Core readiness unconfirmed/);
  assert.doesNotMatch(await panel.innerText(),/Core ready/);
  await page.fill("#assistant-question","airplane mode");
  await page.press("#assistant-question","Enter");
  await panel.getByText("Check status…",{exact:true}).click();
  // The delayed startup check can invalidate readiness between Playwright
  // calls. Give consent once in the same browser task as the ready check.
  const allow = panel.getByRole("button",{name:"Allow once",exact:true});
  await allow.waitFor({state:"visible"});
  await page.waitForFunction(button=>{
    if(document.querySelector("#offline-status").dataset.cache!=="ready") return false;
    if(!button.isConnected || button.disabled || !button.getClientRects().length) return false;
    button.click();
    return true;
  },await allow.elementHandle());
  assert.match(await panel.innerText(),/Core ready/);
  await panel.getByText("Show me where",{exact:true}).click();
  assert.ok(await page.locator("#offline-check > summary").evaluate(n=>n===document.activeElement && !n.parentElement.open));
  assert.equal(await page.inputValue("#source"),source);
  assert.ok(requests.every(url => url.startsWith(server.url) && !url.includes("/local-models/")));
});

test("Help shares the logo row and the AI controls start at the left edge", async t => {
  const server = await serve();
  t.after(() => server.stop());
  const browser = await chromium.launch(launchOptions);
  t.after(() => browser.close());
  for (const mobile of [true,false]) {
    const page = await browser.newPage({locale:mobile?"cs-CZ":"en-US",isMobile:mobile,hasTouch:mobile});
    await page.goto(server.url);
    await ready(page);
    assert.equal(await page.innerText(".assistant-help"),"Help");
    if (mobile) {
      await page.tap(".assistant-help");
      await page.getByRole("button",{name:"Česky",exact:true}).click();
      await page.keyboard.press("Escape");
      assert.equal(await page.innerText(".assistant-help"),"Nápověda");
    }
    for (const width of mobile ? [320,390,768,980] : [981,1366]) {
      await page.setViewportSize({width,height:800});
      const layout = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const header = box(".masthead"), brand = box(".brand"), help = box(".assistant-help");
        return {
          aligned: Math.abs(brand.top+brand.height/2-help.top-help.height/2)<1 && brand.right<=help.left,
          right: Math.abs(header.right-help.right),
          left: ["#offline-status","#offline-model-choice"].map(id=>Math.abs(box(id).left-header.left)),
          fits: document.documentElement.scrollWidth<=innerWidth+1
        };
      });
      assert.ok(layout.aligned && layout.right<1 && layout.left.every(x=>x<1) && layout.fits,
        width+"px "+JSON.stringify(layout));
    }
    await page.close();
  }
});

test("offline bilingual questions and consent-only ZIP coverage after the server stops", {timeout:150000},async t=>{
  const server=await serve();
  const browser=await chromium.launch(launchOptions);
  t.after(()=>browser.close());
  const ctx=await browser.newContext({viewport:{width:360,height:740},isMobile:true,hasTouch:true});
  const page=await ctx.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  try {
    await page.goto(server.url);
    await ready(page);
  } finally { await server.stop(); }
  await ctx.setOffline(true);
  await page.reload();
  await done(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  const traffic=[];
  ctx.on("request",r=>traffic.push(r.url()));
  const count=await checkQuestions(page);
  assert.deepEqual(traffic,[]);
  t.diagnostic(count+" questions with no network requests");
  await checkCoverage(page);
  t.diagnostic(await checkArchiveTransitions(page)+" archive transitions");
  assert.deepEqual(traffic.filter(url=>!url.startsWith(server.url)),[]);
  assert.deepEqual(errors,[]);
});
