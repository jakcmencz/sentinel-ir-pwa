import { grant } from "./permissions.mjs";
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

test('offline mobile MCP config refuses visually ambiguous paths and recovers with visible Unicode',async()=>{
  const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
  const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};
  // Use an OS-assigned port and no child process: the full CI runs many
  // browser suites concurrently, so a separate preview can race port usage.
  const server=createServer(async(req,res)=>{
    try{const pathname=new URL(req.url,'http://127.0.0.1').pathname;
      if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
      const file=resolve(root,decodeURIComponent(pathname.slice(prefix.length)||'index.html'));
      if(relative(root,file).startsWith('..')){res.writeHead(404).end();return;}
      res.setHeader('Content-Type',mime[extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(await readFile(file));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const url='http://127.0.0.1:'+server.address().port+prefix;
  const stop=async()=>{if(server.listening){server.closeAllConnections();await new Promise(ok=>server.close(ok));}};
  let browser;
  try {
    assert.ok((await fetch(url)).ok,'static test origin did not start');
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const page=await context.newPage();await page.goto(url); await grant(page, "mcp");await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
    await context.setOffline(true);await stop();await assert.rejects(()=>fetch(url));
    await page.evaluate(()=>{for(const panel of document.querySelectorAll('details'))if(panel.querySelector('#mcp-offline-config'))panel.open=true;});
    const fields={node:'#mcp-offline-node',tools:'#mcp-offline-tools',project:'#mcp-offline-project',excludes:'#mcp-offline-excludes'};
    const defaultValues={node:'node',tools:'/tools/sentinel-ir-local',project:'/work/žlutý مشروع',excludes:'private'};
    for(const [field,value] of Object.entries(defaultValues))await page.fill(fields[field],value);
    const copy=page.locator('#copy-mcp-offline-config'),download=page.locator('#download-mcp-offline-config');
    assert.ok(await copy.isEnabled());assert.ok(await download.isEnabled());
    const widths=await page.evaluate(()=>{const canvas=document.createElement('canvas').getContext('2d');canvas.font='16px monospace';return ['private','private\u200b'].map(value=>canvas.measureText(value).width)});
    assert.equal(widths[0],widths[1]);
    for(const [field,value] of Object.entries({node:'/usr/bin/no\u200bde',tools:'/tools/sentinel-ir\u202e-local',project:'/work/project\u2060',excludes:'private\u200b'})){
      await page.fill(fields[field],value);
      assert.ok(await copy.isDisabled(),field);assert.ok(await download.isDisabled(),field);
      assert.equal(await page.textContent('#mcp-offline-config'),'No configuration yet.');
      assert.match(await page.textContent('#mcp-offline-config-status'),/invisible or control/);
      await page.fill(fields[field],defaultValues[field]);assert.ok(await copy.isEnabled());assert.ok(await download.isEnabled());
    }
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    await context.close();
  }finally{await browser?.close();await stop();}
});
