import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { chromium } from "playwright";
test("fullscreen returns to phone width after landscape without shrinking the text",async()=>{
  const root=resolve("dist"),prefix="/sentinel-ir-pwa/";
  const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",
    ".png":"image/png",".svg":"image/svg+xml",".txt":"text/plain",".webmanifest":"application/manifest+json"};
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://127.0.0.1").pathname;
      if(!path.startsWith(prefix)){res.writeHead(404).end();return;}
      let file=decodeURIComponent(path.slice(prefix.length));
      if(!file||file.endsWith("/"))file+="index.html";
      const full=resolve(root,file);if(relative(root,full).startsWith("..")){res.writeHead(404).end();return;}
      res.writeHead(200,{"Content-Type":mime[extname(full)]||"application/octet-stream","Cache-Control":"no-store"}).end(await readFile(full));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:"allow"});
    const page=await context.newPage();await page.goto("http://127.0.0.1:"+server.address().port+prefix);
    await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:45000});
    await page.waitForSelector('#result-panel[data-state="done"]');
    await page.locator("#source").fill(Array.from({length:300},(_,i)=>"const audit"+i+" = "+i+";").join("\n"));
    await page.locator("#source").focus();
    await page.waitForFunction(()=>document.querySelector("#source").classList.contains("is-touch-panning"));
    await context.setOffline(true);
    const original = await page.inputValue("#source");
    await page.tap("#editor-fullscreen-button");
    for (const [width, height] of [[800,360], [360,800], [800,360], [320,568]]) {
      await page.setViewportSize({width,height});
      await page.waitForFunction(w => document.documentElement.clientWidth === w, width);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const size = await page.evaluate(() => ({
        width: document.querySelector("#editor-wrap").getBoundingClientRect().width,
        scale: visualViewport.scale,
        right: document.querySelector("#source-fullscreen-close").getBoundingClientRect().right
      }));
      assert.ok(Math.abs(size.width - width) < 1, JSON.stringify(size));
      assert.ok(Math.abs(size.scale - 1) < 0.01);
      assert.ok(size.right <= width);
    }
    await page.tap("#source-fullscreen-close");
    assert.equal(await page.inputValue("#source"), original);
    await context.close();
  }finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
