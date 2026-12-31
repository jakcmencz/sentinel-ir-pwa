import assert from "node:assert/strict";
import {chromium, firefox, webkit, devices} from "playwright";
import {checkZipNavigation} from "../tests/zip-navigation.mjs";

const url = "https://jakcmencz.github.io/sentinel-ir-pwa/";
const expected = "480d2c60";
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
    p.on("pageerror", e=>errors.push(e.message));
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
