import assert from "node:assert/strict";
import {makeZip} from "../tests/archive-fixtures.mjs";
import {chromium, firefox, webkit, devices} from "playwright";
import {checkZipNavigation} from "../tests/zip-navigation.mjs";

const url = "https://jakcmencz.github.io/sentinel-ir-pwa/";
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
    p.on("pageerror", e=>{console.log("JS_ERROR",profile,stage,e.message);errors.push(e.message)});
    p.on("crash", ()=>errors.push("page crash"));
    p.on("download", ()=>downloads.push(true));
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
  stage = "published model controls";
  const controls=await ctx.newPage();
  const responseModels=await controls.goto(url+"local-models/?profile=qwen3");
  assert.equal(responseModels.status(),200);
  assert.equal(await controls.locator("#battery-saver").count(),1);
  assert.equal(await controls.isChecked("#battery-saver"),false);
  assert.equal(await controls.locator("#show-result").count(),1);
  assert.equal(await controls.textContent("#cancel-review"),"Stop review");
  await controls.close();
  await page.bringToFront();
  console.log("Published battery controls present, opt-in by default");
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
  await other.fill("#source","export const secondTab = true;");
  await other.locator('#result-panel[data-state="stale"]').waitFor();
  await other.click("#analyze-button");
  await other.locator('#result-panel[data-state="done"]').waitFor();
  assert.equal(await other.textContent("#archive-report-identity"),"");
  await other.close();
  await page.bringToFront();
  assert.equal(await page.inputValue("#source"),"const unsaved = 1;");
  stage = "preview a deflated offline source";
  const code="export const preview = 'Příliš žluťoučký 🐎';";
  await page.setInputFiles("#archive-input",{name:"preview.zip",mimeType:"application/zip",
    buffer:makeZip([{name:"preview.js",content:code,deflate:true}])});
  await page.locator('#archive-panel[data-scan="finished"]').waitFor();
  if(!await page.locator("#archive-detail").evaluate(el=>el.open))await page.click("#archive-detail-title");
  await page.locator("#archive-list .archive-view-ir").first().click();
  await page.click("#archive-open-source");
  await page.waitForFunction(text=>document.querySelector("#source").value===text,code);
  await page.locator('#result-panel[data-state="done"]').waitFor();
  await page.click("#archive-clear");
  assert.equal(await page.inputValue("#source"),code);
  stage = "final offline reload";
  const start = performance.now();
  await page.reload({timeout:30000});
  await ready(page);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.equal(await page.textContent("#archive-report-identity"),"");
  assert.deepEqual({outside,errors,downloads},{outside:[],errors:[],downloads:[]});
  console.log("PASS",JSON.stringify({profile,expected,offline:true,readyMs:Math.round(performance.now()-start),outside,errors,downloads}));
} catch(e) {
  console.error("FAILED",stage);
  throw e;
} finally {
  await browser.close();
}
