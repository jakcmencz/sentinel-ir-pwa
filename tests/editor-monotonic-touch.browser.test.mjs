import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { chromium } from "playwright";

// Disposable mobile-sized Chromium. Synthetic touch events exercise the
// actual editor handler; they are not a physical Android IME/selection test.
test("editor long-press and short drag use elapsed time despite wall-clock changes",async()=>{
  const root=resolve(process.env.PWA_LONG_DIST_A||"dist"),prefix="/sentinel-ir-pwa/";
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
    browser=await chromium.launch({headless:true,...(process.env.PWA_AUDIT_CHROMIUM
      ?{executablePath:process.env.PWA_AUDIT_CHROMIUM,args:["--no-sandbox","--disable-dev-shm-usage"]}:{})});
    const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:"allow"});
    const page=await context.newPage();await page.goto("http://127.0.0.1:"+server.address().port+prefix);
    await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:45000});
    await page.waitForSelector('#result-panel[data-state="done"]');
    await page.locator("#source").fill(Array.from({length:300},(_,i)=>"const audit"+i+" = "+i+";").join("\n"));
    await page.locator("#source").focus();
    await page.waitForFunction(()=>document.querySelector("#source").classList.contains("is-touch-panning"));
    await context.setOffline(true);
    const gesture=(shiftDays,elapsed)=>page.evaluate(async({shiftDays,elapsed})=>{
      const target=document.querySelector("#source"),original=Date.now;
      target.scrollTop=0;target.scrollLeft=0;
      const base=Date.parse("2027-01-01T00:00:00Z"),mono=performance.now();
      Date.now=()=>base+performance.now()-mono;
      try{
        const before=Date.now(),touch=(x,y)=>new Touch({identifier:1,target,clientX:x,clientY:y,screenX:x,screenY:y});
        const send=(type,touches)=>target.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,touches,changedTouches:touches}));
        send("touchstart",[touch(100,300)]);
        await new Promise(r=>setTimeout(r,elapsed));
        if(shiftDays)Date.now=()=>before+shiftDays*86400000;
        const result=send("touchmove",[touch(100,200)]);
        send("touchend",[]);
        return {prevented:!result,scrollTop:target.scrollTop};
      }finally{Date.now=original;}
    },{shiftDays,elapsed});
    const longControl=await gesture(0,600),rollback=await gesture(-1,600);
    const shortControl=await gesture(0,100),advance=await gesture(1,100);
    assert.deepEqual(longControl,{prevented:false,scrollTop:0},"long press remains browser-owned");
    assert.equal(shortControl.prevented,true);assert.ok(shortControl.scrollTop>0,"short drag pans");
    assert.deepEqual(rollback,longControl,"wall-clock rollback must not turn a long press into a pan");
    assert.deepEqual(advance,shortControl,"wall-clock advance must not turn a short drag into a long press");
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await context.close();
  }finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
