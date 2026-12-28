import { grant } from "../tests/permissions.mjs";
// Optional user-path smoke for an already-downloaded pinned Qwen3 file.
// This script never downloads weights or uploads data. It requires a built PWA.
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {extname,resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
import {makeZip} from '../tests/archive-fixtures.mjs';
const model=resolve(process.argv[2]||'missing-qwen3.gguf');
assert.equal((await stat(model)).size,396704416);
const hash=createHash('sha256');for await(const chunk of createReadStream(model))hash.update(chunk);
assert.equal(hash.digest('hex'),'b0638f08417a2d3c8652760462eb5407c6e30173cf9608ad0820757a281eea0e');
const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return;}let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith('/'))name+='index.html';const file=resolve(root,name);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return;}const bytes=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(bytes);}catch{if(!res.headersSent)res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}${prefix}`;
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
 const c=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'allow',permissions:['clipboard-read','clipboard-write']});
 const external=[],errors=[];c.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});
 const main=await c.newPage();main.on('pageerror',e=>errors.push(String(e)));await main.goto(url); await grant(main, "ai");await main.waitForSelector('#offline-status[data-cache="ready"]');
 const runner=await c.newPage();runner.on('pageerror',e=>errors.push(String(e)));await runner.goto(url+'local-models/?profile=qwen3'); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="unavailable"]');await runner.click('#prepare');await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
 await c.setOffline(true);server.closeAllConnections();await new Promise(r=>server.close(r));await assert.rejects(()=>fetch(url));await runner.reload(); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});assert.equal(await runner.evaluate(()=>navigator.onLine),false);
 const start=performance.now();await runner.locator('#model-file').setInputFiles(model);await runner.click('#model-load');await runner.waitForSelector('#model-status[data-state="loaded"]',{timeout:180000});console.log('PASS actual Qwen3 loaded offline ms',Math.round(performance.now()-start));
 // This is just inert source text; no application code is executed.
 await main.bringToFront();await main.locator('#source').fill('async function readExample(){ return fetch("/example.json"); }');await main.locator('#language-select').selectOption('javascript');await main.click('#analyze-button');await main.waitForSelector('#result-panel[data-state="done"]');await main.locator('#local-ai > summary').click();await main.click('#local-ai-copy');await main.waitForFunction(()=>document.querySelector('#local-ai-message').textContent.includes('Prompt copied.'));
 const editor=await main.evaluate(()=>navigator.clipboard.readText());assert.ok(editor.length>50);
 async function review(label,text){await runner.bringToFront();await runner.fill('#report',text);assert.ok(await runner.isEnabled('#review'));const began=performance.now();await runner.click('#review');await runner.waitForSelector('#output:visible',{timeout:120000});const status=await runner.textContent('#review-status');assert.match(status,/Local model prioritized existing findings|Model output rejected/);console.log('PASS',label,'actual inference path',Math.round(performance.now()-began),'ms',status);assert.ok((await runner.textContent('#output')).length>10);}
 await review('editor',editor);
 await main.bringToFront();await main.locator('#archive-input').setInputFiles({name:'sample.zip',mimeType:'application/zip',buffer:makeZip([{name:'example.js',content:'async function readExample(){ return fetch("/example.json"); }'},{name:'hello.py',content:'print("Hello")'}])});await main.waitForSelector('#archive-panel[data-scan="finished"]');await main.click('#archive-copy-agent');await main.waitForFunction(()=>document.querySelector('#archive-report-status').textContent.includes('copied'));const archive=await main.evaluate(()=>navigator.clipboard.readText());await review('ZIP',archive);
 await runner.click('#model-unload');await runner.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log('PASS unload, zero external requests, zero page errors');
 await c.close();
}finally{await browser?.close();if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}
