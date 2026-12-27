// Optional user-path smoke for an already-downloaded pinned Qwen3 file.
// This script never downloads weights or uploads data. It requires a built PWA.
import {checkReview} from "./review-check.mjs";
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {extname,resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
import {makeZip} from '../tests/archive-fixtures.mjs';
const model=resolve(process.argv[2]||'missing-qwen3.gguf');

const profile=process.argv[3],soak=Number(process.argv[4]||0);
let started;
function phase(label){console.log('STAGE',Date.now(),label)}
phase("setup");
const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return;}let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith('/'))name+='index.html';const file=resolve(root,name);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return;}const bytes=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(bytes);}catch{if(!res.headersSent)res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}${prefix}`;
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
 const c=await browser.newContext({viewport:{width:1366,height:800},isMobile:false,hasTouch:false,serviceWorkers:'allow',permissions:['clipboard-read','clipboard-write']});
 const external=[],errors=[];c.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});
 const main=await c.newPage();main.on('pageerror',e=>errors.push(String(e)));await main.goto(url);await main.waitForSelector('#offline-status[data-cache="ready"]');
 const runner=await c.newPage();runner.on('pageerror',e=>errors.push(String(e)));await runner.goto(url+'local-models/?profile='+profile+'');await runner.waitForSelector('#runtime-status[data-state="unavailable"]');await runner.click('#prepare');await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
 await c.setOffline(true);server.closeAllConnections();await new Promise(r=>server.close(r));await assert.rejects(()=>fetch(url));await runner.reload();await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});assert.equal(await runner.evaluate(()=>navigator.onLine),false);

console.log("build",await main.textContent("#app-build"),profile);
const pause=n=>new Promise(r=>setTimeout(r,n));
await pause(1500);phase("baseline");await pause(2000);
async function scan(tag){
 phase(tag);await main.bringToFront();
 const zip=makeZip(Array.from({length:1000},(_,i)=>({name:'src/file-'+i+'.js',content:i===0?'export const data = fetch("/example.json");':'export const value = '+i+';\n',deflate:true})));
 const t=Date.now();
 await main.locator('#archive-input').setInputFiles({name:'project.zip',mimeType:'application/zip',buffer:zip});
 for(let i=1;i<=10;i++){
 await main.waitForSelector('#archive-panel[data-scan="partial"],#archive-panel[data-scan="finished"]',{timeout:120000});
 if(i===1||i===10)console.log('BATCH',tag,i,Date.now()-t);
 if(i===10)break;
 await main.click('#archive-resume');
 }
 assert.match(await main.innerText('#archive-summary'),/1,?000\/1,?000 files checked/);
 await main.click('#archive-copy-agent');await main.waitForFunction(()=>document.querySelector('#archive-report-status').textContent.includes('copied'));
 return await main.evaluate(()=>navigator.clipboard.readText());
}
async function clear(){main.once('dialog',d=>d.accept());await main.bringToFront();await main.click('#archive-clear');await main.waitForSelector('#archive-panel[data-state="idle"]')}
await scan('zipOnly');await clear();await runner.bringToFront();
phase("load");
 const start=performance.now();await runner.locator('#model-file').setInputFiles(model);await runner.click('#model-load');await runner.waitForSelector('#model-status[data-state="loaded"]',{timeout:180000});console.log('PASS actual model loaded offline ms',Math.round(performance.now()-start));
 // This is just inert source text; no application code is executed.
 await main.bringToFront();await main.locator('#source').fill('async function readExample(){ return fetch("/example.json"); }');await main.locator('#language-select').selectOption('javascript');await main.click('#analyze-button');await main.waitForSelector('#result-panel[data-state="done"]');await main.locator('#local-ai > summary').click();await main.click('#local-ai-copy');await main.waitForFunction(()=>document.querySelector('#local-ai-message').textContent.includes('Prompt copied.'));
 const editor=await main.evaluate(()=>navigator.clipboard.readText());assert.ok(editor.length>50);
 async function review(label,text){
   phase(label);
   await runner.bringToFront();
   await runner.fill('#report',text);
   assert.ok(await runner.isEnabled('#review'));
   assert.ok(await runner.isHidden('#output'), "Previous output is still visible");
   const began=performance.now();
   await runner.click('#review');
   await runner.waitForSelector('#output:visible',{timeout:120000});
   const elapsed=Math.round(performance.now()-began);
   const status=await runner.textContent('#review-status');
   checkReview(status,await runner.textContent('#output'));
   console.log('PASS',label,'actual inference path',elapsed,'ms',status);
 }

await review("editor",editor);
let archive=await scan('zipLoaded');console.log("REPORT",archive.length);
await review("zipReview",archive);
for(let i=0;i<2;i++)await review("repeat"+i,editor);
phase("steady");await pause(2000);
let n=0;started=Date.now();
while(Date.now()-started<soak*1000){
  await clear();archive=await scan("longZip");
  await review(n%2 ? "longAI-editor" : "longAI-zip",n%2?editor:archive);
  phase("idle");console.log("CYCLE",++n,Date.now()-started);
  await pause(15000);
}
phase("unload");
 await runner.click('#model-unload');await runner.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log('PASS unload, zero external requests, zero page errors');

await pause(5000);phase("released");await pause(2000);await clear();phase("cleared");await pause(3000);
 await c.close();
}finally{await browser?.close();if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}

