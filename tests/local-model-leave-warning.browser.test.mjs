import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium } from "playwright";

test("returning to an offline model report: cancel reload, keep report, then clear without warning", {timeout: 180_000}, async () => {
  const root=resolve("dist"), prefix="/sentinel-ir-pwa/";
  const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".svg":"image/svg+xml",".png":"image/png",".webmanifest":"application/manifest+json",".txt":"text/plain"};
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://127.0.0.1").pathname;
      if(!path.startsWith(prefix))return res.writeHead(404).end();
      const f=resolve(root,decodeURIComponent(path.slice(prefix.length)||"index.html").replace(/\/$/,"/index.html"));
      if(relative(root,f).startsWith(".."))return res.writeHead(404).end();
      res.writeHead(200,{"Content-Type":mime[extname(f)]||"application/octet-stream","Cache-Control":"no-store"}).end(await readFile(f));
    }catch{if(!res.headersSent)res.writeHead(404);res.end()}
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  const url="http://127.0.0.1:"+server.address().port+prefix;
  let browser;
  try{
    browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"]});
    const main=await context.newPage();
    await main.goto(url); await grant(main, "ai");
    await main.waitForSelector('#offline-status[data-cache="ready"]');
    await main.waitForSelector('#result-panel[data-state="done"]');
    const source="async function example(){ return fetch('/sample.json'); }";
    await main.locator("#source").fill(source);
    await main.locator("#analyze-button").click();
    await main.waitForSelector('#result-panel[data-state="done"]');
    await main.locator("#local-ai > summary").click();
    const report=await main.locator("#local-ai-preview").textContent();
    assert.ok(report.length>100);
    const runner=await context.newPage();
    await runner.goto(url+"local-models/?profile=qwen3"); await grant(runner, "models");
    await runner.waitForSelector('#runtime-status[data-state="unavailable"]');
    await runner.locator("#prepare").click();
    await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120_000});
    await context.setOffline(true);
    server.closeAllConnections();
    await new Promise(ok=>server.close(ok));
    await assert.rejects(()=>fetch(url));
    await runner.reload(); await grant(runner, "models");
    await runner.waitForSelector('#runtime-status[data-state="ready"]');
    assert.equal(await runner.evaluate(()=>navigator.onLine),false);
    const warns=()=>runner.evaluate(()=>{const e=new Event("beforeunload",{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented});
    assert.equal(await warns(),false);
    assert.match(await runner.locator("#report-session-note").innerText(),/not saved/);
    await runner.locator("#report").click();
    await runner.locator("#report").fill(report);
    assert.match(await runner.locator("#review-status").innerText(),/normalized locally/);
    assert.equal(await warns(),true);
    // A real user switches away, changes the clipboard, then returns.
    await main.bringToFront();
    assert.equal(await main.locator("#source").inputValue(),source);
    await main.evaluate(()=>navigator.clipboard.writeText("a different clipboard value"));
    await runner.bringToFront();
    assert.equal(await runner.locator("#report").inputValue(),report);
    const pending=runner.waitForEvent("dialog",{timeout:10_000});
    const reload=runner.reload({timeout:15_000}).catch(error=>error);
    const dialog=await pending;
    assert.equal(dialog.type(),"beforeunload");
    await dialog.dismiss();
    await reload;
    assert.equal(await runner.locator("#report").inputValue(),report);
    assert.equal(await warns(),true);
    await runner.locator("#clear-report").click();
    assert.equal(await runner.locator("#report").inputValue(),"");
    assert.equal(await warns(),false);
    // Even an edited, invalid report is unsaved text, not silently discarded.
    await runner.locator("#report").fill("ordinary unfinished report");
    assert.equal(await warns(),true);
    await runner.locator("#clear-report").click();
    assert.equal(await warns(),false);
    await runner.reload(); await grant(runner, "models");
    await runner.waitForSelector('#runtime-status[data-state="ready"]');
    assert.equal(await runner.locator("#report").inputValue(),"");
    assert.equal(await runner.locator("#model-status").getAttribute("data-state"),"idle");
    assert.equal(await runner.locator("#review").isEnabled(),false);
    assert.equal(await main.locator("#source").inputValue(),source);
    await context.close();
  }finally{await browser?.close();if(server.listening){server.closeAllConnections();await new Promise(ok=>server.close(ok))}}
});
