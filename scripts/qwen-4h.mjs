import { grant } from "../tests/permissions.mjs";
// Optional user-path smoke for an already-downloaded pinned Qwen3 file.
// This script never downloads weights or uploads data. It requires a built PWA.
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,stat,mkdir,rename,writeFile} from 'node:fs/promises';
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
const out="test-results/qwen3";
await mkdir(out,{recursive:true});
const targetMs = process.argv[3]==="endurance" ? 14_400_000 : 0;
const report={profile:"qwen3",app:process.env.APP_REVISION,targetMs,step:"prepare",completed:0,loads:0,unloads:0,ranked:0,rejected:0,workMs:0,errors:0,outside:0,downloads:0};
let beganAt, lastSave=0;
const latencies=[];
async function record(status){
  if(status==="running"&&beganAt)report.workMs=Math.floor(performance.now()-beganAt);
  const values=latencies.map(x=>x.ms).sort((a,b)=>a-b);
  const summary={...report,status,elapsedMs:beganAt?Math.floor(performance.now()-beganAt):0,
    medianMs:values[Math.floor(values.length/2)],p95Ms:values[Math.ceil(.95*values.length)-1]};
  const loadValues=report.loadTimes?.slice().sort((a,b)=>a-b)??[];
  console.log("QWEN",JSON.stringify({...summary,loadTimes:undefined,medianLoadMs:loadValues[Math.floor(loadValues.length/2)]}));
  await writeFile(out+"/summary.tmp",JSON.stringify({...summary,latencies}));
  await rename(out+"/summary.tmp",out+"/summary.json");
  lastSave=performance.now();
}
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
 const c=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'allow',permissions:['clipboard-read','clipboard-write']});
 const external=[],errors=[];c.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});
 c.on("page",p=>{p.on("download",()=>report.downloads++);p.on("crash",()=>report.errors++);p.on("pageerror",()=>report.errors++);});
 c.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)report.outside++});
 const main=await c.newPage();main.on('pageerror',e=>errors.push(String(e)));await main.goto(url); await grant(main, "ai");await main.waitForSelector('#offline-status[data-cache="ready"]');
 assert.equal((await main.innerText("#app-build")).trim(),report.app.slice(0,8));
 const runner=await c.newPage();runner.on('pageerror',e=>errors.push(String(e)));await runner.goto(url+'local-models/?profile=qwen3'); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="unavailable"]');await runner.click('#prepare');await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
 await c.setOffline(true);server.closeAllConnections();await new Promise(r=>server.close(r));await assert.rejects(()=>fetch(url));await runner.reload(); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});assert.equal(await runner.evaluate(()=>navigator.onLine),false);
 async function load(){
 report.step="load";
 await runner.bringToFront();
 const start=performance.now();await runner.locator('#model-file').setInputFiles(model);await runner.click('#model-load');await runner.waitForSelector('#model-status[data-state="loaded"]',{timeout:180000});report.loadMs=Math.round(performance.now()-start);report.loads++;(report.loadTimes??=[]).push(report.loadMs);
 }
 async function unload(){
   report.step="unload";
   await runner.click('#model-unload');
   await runner.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));
   await runner.locator('#model-file:enabled').waitFor({state:'attached'});
   report.unloads++;
 }
 await load();
 // This is just inert source text; no application code is executed.
 await main.bringToFront();await main.locator('#source').fill('async function readExample(){ return fetch("/example.json"); }');await main.locator('#language-select').selectOption('javascript');await main.click('#analyze-button');await main.waitForSelector('#result-panel[data-state="done"]');await main.locator('#local-ai > summary').click();await main.click('#local-ai-copy');await main.waitForFunction(()=>document.querySelector('#local-ai-message').textContent.includes('Prompt copied.'));
 const editor=await main.evaluate(()=>navigator.clipboard.readText());assert.ok(editor.length>50);
 async function review(label,text){report.step=label;await runner.bringToFront();await runner.fill('#report',text);
 assert.ok(await runner.isHidden('#output'));assert.ok(await runner.isEnabled('#review'));const began=performance.now();await runner.click('#review');await runner.waitForSelector('#output:visible',{timeout:120000});const status=await runner.textContent('#review-status');assert.match(status,/Local model prioritized existing findings|Model output rejected/);latencies.push({label,ms:Math.round(performance.now()-began),t:Math.floor(performance.now()-beganAt)});
 if(status.startsWith("Model output rejected"))report.rejected++;else report.ranked++;assert.ok((await runner.textContent('#output')).length>10);}
 
 await main.bringToFront();await main.locator('#archive-input').setInputFiles({name:'sample.zip',mimeType:'application/zip',buffer:makeZip([{name:'example.js',content:'async function readExample(){ return fetch("/example.json"); }'},{name:'hello.py',content:'print("Hello")'}])});await main.waitForSelector('#archive-panel[data-scan="finished"]');await main.click('#archive-copy-agent');await main.waitForFunction(()=>document.querySelector('#archive-report-status').textContent.includes('copied'));const archive=await main.evaluate(()=>navigator.clipboard.readText());assert.ok(archive.length>50 && archive!==editor);
 report.startUTC=new Date().toISOString();
 console.log("OFFLINE_START",report.profile,report.app,targetMs);
 beganAt=performance.now();await record("running");
 do {
   if(report.completed && report.completed%8===0){await unload();await load();}
   await review("editor",editor);
   await review("ZIP",archive);
   report.completed++;
   assert.equal(report.errors+report.outside+report.downloads,0);
   if(report.completed===1||performance.now()-lastSave>=60000)await record("running");
 }while(performance.now()-beganAt<targetMs);
 report.workMs=Math.floor(performance.now()-beganAt);
 report.measuredCycles=report.completed;
 report.measuredRanked=report.ranked;report.measuredRejected=report.rejected;
 await record("workload-complete");
 if(targetMs>0){
 const cpu=await browser.newBrowserCDPSession();
 async function sample(){
   const {processInfo}=await cpu.send("SystemInfo.getProcessInfo");
   return processInfo.reduce((sum,p)=>sum+p.cpuTime,0);
 }
 async function waitIdle(hidden){
   const keep=[await runner.inputValue("#report"),await runner.textContent("#output")];
   assert.ok(keep[1].length>10);
   assert.equal(await runner.evaluate(()=>document.hidden),false);
   const start=performance.now();
   if(hidden)await runner.evaluate(()=>{
     Object.defineProperty(document,"hidden",{configurable:true,value:true});
     document.dispatchEvent(new Event("visibilitychange"));
   });
   const before=await sample();
   await new Promise(r=>setTimeout(r,hidden?45000:270000));
   const cpuSeconds=await sample()-before;
   const observedMs=Math.round(performance.now()-start);
   assert.equal(await runner.getAttribute("#model-status","data-state"),"loaded");
   await runner.waitForSelector('#model-status[data-state="idle"]',{timeout:50000});
   const elapsed=Math.round(performance.now()-start);
   assert.ok(elapsed>=(hidden?59000:299000));
   await runner.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'));
   assert.match(await runner.textContent("#model-status"),/inactivity/);
   assert.deepEqual([await runner.inputValue("#report"),await runner.textContent("#output")],keep);
   assert.equal(await runner.isDisabled("#review"),true);
   assert.ok(await main.evaluate(()=>navigator.locks.request("sentinel-ir-pwa:browser-review",{ifAvailable:true},l=>!!l)));
   if(hidden)await runner.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));});
   report.unloads++;
   const result={simulatedHidden:hidden,elapsed,observedMs,cpuSeconds,retained:true,lockAvailable:true};
   (report.idleChecks??=[]).push(result);
   console.log("IDLE",JSON.stringify(result));
 }
 report.step="visible idle";await waitIdle(false);
 await load();await review("editor",editor);await review("ZIP",archive);report.completed++;
 report.step="simulated hidden idle";await waitIdle(true);
 await load();await review("editor",editor);await review("ZIP",archive);report.completed++;
 }
 await unload();
 assert.equal(report.loads,report.unloads);
 assert.equal(report.ranked+report.rejected,report.completed*2);
 assert.ok(report.workMs>=targetMs && report.completed>0);
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 report.step="offline reload";
 await runner.reload();await grant(runner,"models");
 await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});
 assert.equal(await runner.evaluate(()=>navigator.onLine),false);
 assert.equal(report.errors+report.outside+report.downloads,0);
 await record("passed");await c.close();
}catch(e){await record("failed");throw e}finally{await browser?.close();if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}
