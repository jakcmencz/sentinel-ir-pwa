import { grant } from "./permissions.mjs";
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname,resolve,relative } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};

test('visible optional runtime rechecks exact cached assets before a model load', {timeout:180000}, async t=>{
  const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
  const server=createServer(async(req,res)=>{
    try{
      const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return}
      let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith('/'))name+='index.html';
      const file=resolve(root,name);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return}
      res.setHeader('Content-Type',mime[extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(await readFile(file));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const origin='http://127.0.0.1:'+server.address().port,runnerUrl=origin+prefix+'local-models/?profile=qwen3';
  const browser=await chromium.launch({headless:true,...(process.env.PW_EXECUTABLE_PATH?{executablePath:process.env.PW_EXECUTABLE_PATH,args:['--no-sandbox','--disable-gpu']}: {})});
  try {
    await t.test("the main tab suspends its fallback timer and checks connectivity immediately on return",async()=>{
      const main=await browser.newPage({serviceWorkers:"allow"});
      try {
        await main.addInitScript(()=>{
          const ids=window.connectivityTimers=new Set();
          const schedule=window.setInterval.bind(window);
          const clear=window.clearInterval.bind(window);
          window.setInterval=(callback,delay,...args)=>{
            const id=schedule(callback,delay,...args);
            if(delay===1500)ids.add(id);
            return id;
          };
          window.clearInterval=id=>{ids.delete(id);clear(id)};
        });
        await main.goto(origin+prefix);
        await main.waitForSelector('#offline-status[data-cache="ready"]');
        const counts=await main.evaluate(()=>{
          const values=[window.connectivityTimers.size];
          for(const hidden of [true,true,false,false]){
            Object.defineProperty(document,"hidden",{value:hidden,configurable:true});
            Object.defineProperty(document,"visibilityState",{value:hidden?"hidden":"visible",configurable:true});
            if(hidden)Object.defineProperty(navigator,"onLine",{value:false,configurable:true});
            document.dispatchEvent(new Event("visibilitychange"));
            values.push(window.connectivityTimers.size);
          }
          return values;
        });
        assert.deepEqual(counts,[1,0,0,1,1]);
        assert.equal(await main.getAttribute("#network-status","data-state"),"offline");
      } finally {await main.close()}
    });
    for(const viewport of [{width:1280,height:800},{width:360,height:800}]){
      const ctx=await browser.newContext({viewport,isMobile:viewport.width===360,hasTouch:viewport.width===360,serviceWorkers:'allow'});
      try {
        const page=await ctx.newPage();await page.goto(runnerUrl); await grant(page, "models");
        const saver=page.locator("#battery-saver");
        assert.equal(await saver.isChecked(),false);
        await saver.check();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
        assert.equal(await page.isDisabled("#cancel-review"),true);
        assert.equal(await page.isHidden("#show-result"),true);
        await saver.uncheck();
        const ready=()=>page.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});
        await page.waitForSelector('#runtime-status[data-state="unavailable"]');await page.click('#prepare');await ready();
        await ctx.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);
        // Preparing again is a useful offline verification when the last
        // cache check is old. It must not turn a verified engine unavailable.
        await page.click('#prepare');await ready();await page.waitForFunction(()=>!document.querySelector('#prepare').disabled);
        assert.equal(await page.locator('#runtime-status').getAttribute('data-state'),'ready');
        // Equal-length corruption while still visible. No offline/visibility
        // event after the change: the actual load action must reverify.
        const mutated=await page.evaluate(async()=>{
          for(const name of await caches.keys())if(name.startsWith('sentinel-local-models-')){
            const cache=await caches.open(name),key=(await cache.keys()).find(r=>r.url.endsWith('/wllama.wasm'));
            if(key){const old=await cache.match(key),bytes=new Uint8Array(await old.arrayBuffer());bytes[0]^=1;await cache.put(key,new Response(bytes,{status:200,headers:old.headers}));return true}
          }
          return false;
        });
        assert.ok(mutated);
        // Tiny synthetic invalid model suffices: damaged runtime should be
        // detected *before* any model-file validation/reading or inference.
        await page.locator('#model-file').setInputFiles({name:'invalid.gguf',mimeType:'application/octet-stream',buffer:Buffer.from('GGUF')});
        await page.click('#model-load');await page.waitForSelector('#model-status[data-state="error"]');
        assert.equal(await page.locator('#runtime-status').getAttribute('data-state'),'unavailable');
        assert.match(await page.textContent('#model-status'),/cache could not be verified/i);
        assert.ok(await page.isDisabled('#model-load'));
        await page.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));
        // A later explicit online prepare restores only pinned bytes; the
        // independent wrong-file-size guard remains active after recovery.
        await ctx.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
        await page.waitForFunction(()=>!document.querySelector('#prepare').disabled);await page.click('#prepare');await ready();
        // Browser storage loss while idle followed by a network transition
        // must independently invalidate the optional badge, even without Load.
        assert.ok(await page.evaluate(async()=>{
          for(const name of await caches.keys())if(name.startsWith('sentinel-local-models-')){
            const cache=await caches.open(name),key=(await cache.keys()).find(r=>r.url.endsWith('/wllama.wasm'));
            if(key)return cache.delete(key);
          }
          return false;
        }));
        await ctx.setOffline(true);
        await page.waitForSelector('#runtime-status[data-state="unavailable"]',{timeout:60000});
        await ctx.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
        await page.waitForFunction(()=>!document.querySelector('#prepare').disabled);
        assert.equal(await page.locator('#runtime-status').getAttribute('data-state'),'unavailable');
        await page.click('#prepare');await ready();
        await page.waitForFunction(()=>!document.querySelector('#model-load').disabled);await page.click('#model-load');
        await page.waitForFunction(()=>document.querySelector('#model-status').textContent.includes('file size does not match'));
        await page.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));
      }finally{await ctx.close();}
    }
  }finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
