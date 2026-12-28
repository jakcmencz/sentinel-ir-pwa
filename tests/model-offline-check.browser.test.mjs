import { grant } from "./permissions.mjs";
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname,resolve,relative } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};

test('offline check separates core and model cache, handles unreachable setup and repairs a missing runner', {timeout:180000}, async()=>{
  const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
  let unreachable=true;
  const server=createServer(async(req,res)=>{
    try{
      const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return}
      if(unreachable && p.startsWith(prefix+'local-models/')) {req.socket.destroy();return;}
      let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith('/'))name+='index.html';
      const file=resolve(root,name);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return}
      res.setHeader('Content-Type',mime[extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(await readFile(file));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const origin='http://127.0.0.1:'+server.address().port,runnerUrl=origin+prefix+'local-models/?profile=qwen3';
  const browser=await chromium.launch({headless:true,...(process.env.PW_EXECUTABLE_PATH?{executablePath:process.env.PW_EXECUTABLE_PATH,args:['--no-sandbox','--disable-gpu']}: {})});
  try {
    const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const main=await context.newPage();
    await main.goto(origin+prefix); await grant(main, "ai", "mcp");
    await main.waitForSelector('#offline-status[data-cache="ready"]');
    await main.click('#offline-check > summary');
    const status = text => main.waitForFunction(t=>document.querySelector('#engine-check').textContent.includes(t),text);
    await status('not prepared');
    await main.waitForFunction(()=>document.querySelector('#core-check').textContent.includes('verified'));
    assert.equal(await main.evaluate(()=>navigator.onLine),true);
    const [fallback]=await Promise.all([context.waitForEvent('page'), main.click('#open-local-models')]);
    await fallback.waitForLoadState();
    assert.match(await fallback.innerText('body'), /Model setup unavailable/);
    await fallback.close();

    unreachable=false;
    const runner=await context.newPage();
    await runner.goto(runnerUrl); await grant(runner, "models");
    await runner.waitForSelector('#runtime-status[data-state="unavailable"]');
    await runner.click('#prepare');
    await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});
    await runner.close();
    unreachable=true;
    await context.setOffline(true);
    await main.click('#check-again');
    await status('engine files verified');
    assert.ok(await main.evaluate(async()=>{
      for(const key of await caches.keys()) if(key.startsWith('sentinel-local-models-')){
        const cache=await caches.open(key);
        for(const req of await cache.keys()) if(req.url.endsWith('/runner.js')) return cache.delete(req);
      }
    }));
    await main.click('#check-again');
    await status('cache incomplete');
    await main.click('#open-local-models');
    assert.equal(context.pages().length,1);
    assert.ok(await main.isVisible('#local-models-note'));
    assert.equal(await main.getAttribute('#offline-status','data-cache'),'ready');
    const direct=await context.newPage();
    await direct.goto(runnerUrl);
    assert.ok(await direct.isVisible('#runtime-help'));
    assert.ok(await direct.isHidden('#prepare'));
    await direct.close();

    unreachable=false;
    await context.setOffline(false);
    await main.click('#mcp-review-pause');
    await main.waitForSelector('#mcp-pause-status[data-state="paused"]');
    await main.click('#repair-engine');
    await status('MCP pause');
    await main.click('#mcp-review-resume');
    await main.waitForFunction(async()=>!(await navigator.locks.query()).held.some(lock=>lock.name==='sentinel-ir-pwa:browser-review'));
    await main.click('#repair-engine');
    await status('engine files verified');
    await context.setOffline(true);
    unreachable=true;
    const [restored]=await Promise.all([context.waitForEvent('page'),main.click('#open-local-models')]);
    await grant(restored, "models");
    await restored.waitForSelector('#runtime-status[data-state="ready"]');
    assert.ok(await restored.isHidden('#runtime-help'));
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});
