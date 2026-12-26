import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, relative, extname } from "node:path";
import { chromium } from "playwright";
import test, { before, after } from "node:test";
import { makeZip } from "./archive-fixtures.mjs";

const dist=resolve("dist"), prefix="/sentinel-ir-pwa/";
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain"};
let browser, server, appUrl;
before(async()=>{
  server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://localhost").pathname;
      if(!path.startsWith(prefix)){res.writeHead(404).end();return;}
      const target=resolve(dist,decodeURIComponent(path.slice(prefix.length)||"index.html"));
      if(relative(dist,target).startsWith("..")){res.writeHead(404).end();return;}
      res.setHeader("Content-Type",mime[extname(target)]||"application/octet-stream");
      res.end(await readFile(target));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  appUrl="http://127.0.0.1:"+server.address().port+prefix;
  browser=await chromium.launch({headless:true});
});
after(async()=>{
  await browser?.close();
  if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}
});

test("ZIP comparison selections and results warn before being lost on reload", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(appUrl);
    await page.waitForSelector('#result-panel[data-state="done"]');
    const warns = () => page.evaluate(() => {
      const event = new Event("beforeunload", {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(await warns(), false);
    await page.locator("#compare-panel > summary").click();
    await page.locator("#compare-before").setInputFiles({name:"old.zip",mimeType:"application/zip",buffer:makeZip([{name:"a.js",content:"const a=1;"}])});
    assert.equal(await warns(), true, "selecting a comparison input is unsaved work");
    await page.locator("#compare-after").setInputFiles({name:"new.zip",mimeType:"application/zip",buffer:makeZip([{name:"a.js",content:"const a=2;"}])});
    await page.locator("#compare-start").click();
    await page.waitForSelector('#compare-panel[data-comparison="complete"]');
    assert.equal(await warns(), true, "finished comparison is unsaved work");
    await page.locator("#compare-clear").click();
    assert.equal(await warns(), false, "clearing both comparison inputs removes the warning");
  } finally { await page.close(); }
});

test("rejecting an invalid ZIP replacement preserves the previous pair and comparison", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(appUrl);
    await page.locator("#compare-panel > summary").click();
    const choose = (side, name, buffer) => page.locator("#compare-" + side).setInputFiles({
      name, mimeType: "application/zip", buffer
    });
    const archive = n => makeZip([{name:"a.js", content:"const a=" + n + ";"}]);
    await choose("before", "one.zip", archive(1));
    await choose("after", "two.zip", archive(2));
    const compare = page.locator("#compare-start");
    const complete = () => page.waitForSelector('#compare-panel[data-comparison="complete"]');
    await compare.click();
    await complete();
    const summary = page.locator("#compare-summary");
    const original = await summary.innerText();
    assert.match(original, /1 changed/);
    await page.locator("#compare-results > summary").click();
    for (const [side, name, buffer, reason] of [
      ["after", "large.zip", Buffer.alloc(16 * 1024 * 1024 + 1), /16 MiB/],
      ["before", "wrong.rar", Buffer.from("wrong type"), /ZIP archive/]
    ]) {
      await choose(side, name, buffer);
      assert.match(await page.locator("#compare-status").innerText(), reason);
      assert.equal(await page.locator("#compare-before-name").textContent(), "one.zip");
      assert.equal(await page.locator("#compare-after-name").textContent(), "two.zip");
      assert.equal(await summary.innerText(), original);
      assert.equal(await page.locator("#compare-results[open]").isVisible(), true);
      assert.equal(await compare.isEnabled(), true);
    }
    await compare.click();
    await complete();
    assert.equal(await summary.innerText(), original);
    await choose("after", "fixed.zip", archive(1));
    assert.equal(await summary.isVisible(), false);
    await compare.click();
    await complete();
    assert.match(await summary.innerText(), /1 same bytes/);
  } finally { await page.close(); }
});
