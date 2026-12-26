import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, relative, extname } from "node:path";
import { chromium } from "playwright";
import test, { before, after } from "node:test";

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

test("auto language detection distinguishes TypeScript angle assertions, JavaScript comparisons and JSX", async()=>{
  const page=await browser.newPage();
  try{
    await page.goto(appUrl);
    await page.waitForSelector('#result-panel[data-state="done"]');
    for(const [language,code] of [
      ["TYPESCRIPT","const n = <number>value;"],
      ["TYPESCRIPT","const identity = <T>(value: T): T => value;"],
      ["JAVASCRIPT","const result = a<b && b>c;"],
      ["TSX","const View = () => <div>OK</div>;"],
      ["TSX","const View = () => <Button />;"],
      ["TSX","const View = () => <>hello</>;"],
    ]){
      await page.locator("#source").fill(code);
      await page.locator("#language-select").selectOption("auto");
      await page.locator("#analyze-button").click();
      await page.waitForSelector('#result-panel[data-state="done"]');
      const meta=await page.locator("#result-meta").textContent();
      assert.ok(meta.startsWith(language),code+" => "+meta);
      assert.equal(await page.locator("#incomplete-warning").isVisible(),false,code);
    }
  }finally{await page.close();}
});

test("fullscreen shortcuts show current results without moving the caret", async () => {
  const page = await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  try {
    await page.goto(appUrl);
    await page.waitForSelector('#result-panel[data-state="done"]');
    await page.waitForSelector('#offline-status[data-cache="ready"]');
    await page.context().setOffline(true);
    const source = page.locator("#source");
    const result = page.locator("#fullscreen-result");
    await page.tap("#editor-fullscreen-button");
    const draft = "const answer = 42;";
    await source.fill(draft);
    await source.press("Home");
    await source.press("Control+Enter");
    await page.waitForSelector('#result-panel[data-state="done"]', {state:"attached"});
    assert.equal(await result.isVisible(), true);
    assert.match(await result.innerText(), /low risk.*0 signals/);
    assert.deepEqual(await source.evaluate(el => [document.activeElement === el, el.selectionStart]), [true, 0]);
    page.once("dialog", dialog => dialog.accept());
    await page.setInputFiles("#file-input", {name:"next.js", mimeType:"text/javascript", buffer:Buffer.from("const next = 7;")});
    await page.waitForFunction(() => document.querySelector("#source").value === "const next = 7;");
    assert.equal(await result.isVisible(), false);
    await source.press("Control+Enter");
    await page.waitForSelector("#fullscreen-result:enabled");
    await source.fill("");
    assert.equal(await result.isVisible(), false);
    await source.press("Control+Enter");
    assert.match(await result.innerText(), /Add some code/);
    assert.equal(await result.isDisabled(), true);
    await source.fill(draft);
    await source.press("Meta+Enter");
    await page.waitForSelector("#fullscreen-result:enabled");
    await result.tap();
    assert.equal(await page.locator("#result-panel").isVisible(), true);
    assert.equal(await source.inputValue(), draft);
    await page.tap("#editor-fullscreen-button");
    assert.equal(await result.isVisible(), false);
  } finally { await page.close(); }
});
