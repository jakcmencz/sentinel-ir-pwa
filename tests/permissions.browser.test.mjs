import { grant } from "./permissions.mjs";
import { checkAgentExport } from "./agent-export-consent.mjs";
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

async function setup(t, {desktop=false}={}) {
  const server = await serveBuild();
  t.after(() => server.stop());
  const browser = await chromium.launch({headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:desktop?{width:1280,height:800}:{width:320,height:570},hasTouch:!desktop,isMobile:!desktop});
  const unexpected = [];
  context.on("request", r => {
    if (new URL(r.url()).origin !== new URL(server.url).origin || r.url().endsWith("wllama.wasm")) unexpected.push(r.url());
  });
  const page = await context.newPage();
  page.on("pageerror", e => unexpected.push(e.message));
  return {page, url:server.url, unexpected};
}

for (const desktop of [false,true]) {
  test("agent export feedback after consent on "+(desktop?"desktop":"mobile"), {timeout:120000}, async t=>{
    const {page,url,unexpected} = await setup(t,{desktop});
    await checkAgentExport(page,url,desktop);
    assert.deepEqual(unexpected,[]);
  });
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


// Rendering and interaction checks, not a certification of legal translation.
const localeKeys=["en","cs","sk","de","fr","es","pt","it","pl","uk","ar","zh","ja","hi","sw","ru","tr","ko","zh-Hant","id","vi","nl","ro","he","af"];
async function readNoticeRows(){
  const source=await readFile(new URL("../src/permissionText.ts",import.meta.url),"utf8");
  const rows=new Map();
  for(const line of source.split("\n")){
    const match=line.match(/^("?[\w-]+"?):(\[.*\]),$/u);
    if(!match)continue;
    const key=match[1].replaceAll('"',''),row=JSON.parse(match[2]);
    assert.ok(!rows.has(key),"duplicate language "+key);
    assert.ok(row.length===8 && row.every(v=>typeof v==="string"&&v.trim()),key);
    rows.set(key,row);
  }
  assert.deepEqual([...rows.keys()],localeKeys);
  assert.match(rows.get("en")[4],/GitHub Pages version online/);
  assert.match(rows.get("en")[4],/rights or remedies, or exclude or limit liability/);
  assert.match(rows.get("en")[5],/I understand these risks/);
  assert.match(rows.get("en")[5],/employer approval if required/);
  assert.match(rows.get("en")[5],/ends when this page reloads/);
  for(const [key,row] of rows){
    assert.ok(row[4].includes("GitHub Pages"),key);
    assert.notEqual(row[2],row[3],key+" distinct AI/MCP descriptions");
  }
  return rows;
}
for(const desktop of [false,true]){
  test("all 25 translated notices in all 3 scopes, "+(desktop?"desktop":"compact mobile"),{timeout:180000},async t=>{
    const rows=await readNoticeRows();
    const {page,url,unexpected}=await setup(t,{desktop});
    await page.goto(url);
    await page.waitForSelector('#offline-status[data-cache="ready"]');
    assert.match(await page.locator("#hosting-privacy").innerText(),/GitHub logs your IP address/);
    let count=0;
    for(const scope of ["ai","mcp","models"]){
      if(scope==="models"){
        await page.goto(url+"local-models/?profile=qwen3");
        assert.match(await page.locator("#hosting-privacy").innerText(),/GitHub logs your IP address/);
      }else await page.click(scope==="ai"?"#enable-ai":"#enable-mcp");
      const d=page.locator("#permission-dialog");
      await d.waitFor({state:"visible"});
      assert.deepEqual(await d.locator("select option").evaluateAll(opts=>opts.map(o=>o.value)),localeKeys);
      for(const [code,row] of rows){
        await d.locator("#permission-language").selectOption(code);
        assert.equal(await d.getAttribute("lang"),code);
        assert.equal(await d.getAttribute("dir"),["ar","he"].includes(code)?"rtl":"ltr");
        assert.equal(await d.locator("#permission-description").textContent(),row[scope==="mcp"?3:2],code);
        assert.equal(await d.locator("#permission-risk").textContent(),row[4],code);
        assert.equal(await d.locator("#permission-label span").textContent(),row[5],code);
        assert.equal(await d.locator("#permission-decline").textContent(),row[6],code);
        assert.equal(await d.locator("#permission-accept").textContent(),row[7],code);
        assert.ok(await d.locator("#permission-accept").isDisabled(),code);
        assert.equal(await d.locator("#permission-check").isChecked(),false,code);
        assert.ok(await d.evaluate(n=>n.scrollWidth<=n.clientWidth+1),code+" horizontal overflow");
        await d.locator("#permission-risk").scrollIntoViewIfNeeded();
        assert.ok(await d.locator("#permission-risk").evaluate(n=>parseFloat(getComputedStyle(n).fontSize)>=16),code+" risk font");
        await d.locator("#permission-check").check();
        assert.ok(await d.locator("#permission-accept").isEnabled(),code);
        for(const id of ["#permission-decline","#permission-accept"]){
          const button=d.locator(id);
          await button.scrollIntoViewIfNeeded();
          const rect=await button.boundingBox();
          const vh=await page.evaluate(()=>innerHeight);
          assert.ok(rect && rect.height>=44 && rect.y>=-1 && rect.y+rect.height<=vh+1,code+" reachable "+id);
        }
        count++;
      }
      // Declining after reading remains available even with the box checked.
      await d.locator("#permission-decline").click();
      await d.waitFor({state:"hidden"});
      if(scope==="ai") assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
      if(scope==="mcp") assert.ok(await page.isHidden(".mcp-integration"));
      if(scope==="models") assert.ok(await page.isHidden("#model-controls"));
    }
    assert.equal(count,75);
    assert.deepEqual(unexpected,[]);
    t.diagnostic(count+" localized scope displays checked; no unexpected network/errors");
  });
}
