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
