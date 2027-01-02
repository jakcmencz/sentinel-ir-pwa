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
const root=resolve('dist'),prefix='/sentinel-ir-pwa/';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return;}let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith('/'))name+='index.html';const file=resolve(root,name);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return;}const bytes=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(bytes);}catch{if(!res.headersSent)res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}${prefix}`;
const report={app:process.env.APP_REVISION,errors:0,downloads:0,outside:0};
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})});
 const c=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'allow',permissions:['clipboard-read','clipboard-write']});
 const external=[],errors=[];c.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});
 c.on("page",p=>{p.on("download",()=>report.downloads++);p.on("crash",()=>report.errors++);p.on("pageerror",()=>report.errors++);});
 c.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)report.outside++});
 await c.addInitScript(()=>{
   const counts=window.alarmCounts={fast:0,slow:0};
   for(const name of ["setTimeout","setInterval"]){
     const original=window[name].bind(window);
     window[name]=(fn,delay,...args)=>{
       if(typeof fn!=="function" || ![1500,30000].includes(delay))return original(fn,delay,...args);
       return original((...values)=>{counts[delay===1500?"fast":"slow"]++;return fn(...values)},delay,...args);
     };
   }
 });
 const main=await c.newPage();main.on('pageerror',e=>errors.push(String(e)));await main.goto(url); await grant(main, "ai");await main.waitForSelector('#offline-status[data-cache="ready"]');
 assert.equal((await main.innerText("#app-build")).trim(),report.app.slice(0,8));
 const runner=await c.newPage();
runner.on('pageerror',e=>errors.push(String(e)));await runner.goto(url+'local-models/?profile=qwen3'); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="unavailable"]');await runner.click('#prepare');await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
 await c.setOffline(true);server.closeAllConnections();await new Promise(r=>server.close(r));await assert.rejects(()=>fetch(url));await runner.reload(); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});assert.equal(await runner.evaluate(()=>navigator.onLine),false);
 const candidate=process.env.VARIANT==="candidate";
 const cdp=await browser.newBrowserCDPSession();
 async function snapshot(){
   const {processInfo}=await cdp.send("SystemInfo.getProcessInfo");
   return new Map(processInfo.map(p=>[p.id,p.cpuTime]));
 }
 async function observe(label,fn){
   const before=await snapshot(),start=performance.now();
   await fn();
   const ms=Math.round(performance.now()-start),after=await snapshot();
   let cpu=0,tracked=0;
   for(const [id,value] of after)if(before.has(id)){cpu+=Math.max(0,value-before.get(id));tracked++;}
   console.log("OBSERVE",JSON.stringify({app:report.app,label,ms,cpuMs:Math.round(cpu*1000),tracked}));
 }
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const counts=()=>runner.evaluate(()=>({...window.alarmCounts}));
 const mask=async (page,hidden)=>page.evaluate(h=>{
   for(const [key,data] of [["hidden",true],["visibilityState","hidden"]]){
     if(h)Object.defineProperty(document,key,{value:data,configurable:true});
     else delete document[key];
   }
   document.dispatchEvent(new Event("visibilitychange"));
 },hidden);
 await runner.bringToFront();
 await mask(main,true);
 for(const hidden of [false,true]){
   await mask(runner,hidden);
   await sleep(2000);
   const start=await counts(),m1=await main.evaluate(()=>window.alarmCounts.fast);
   for(let i=0;i<3;i++)await observe((hidden?"hidden":"visible")+"-"+i,()=>sleep(11000));
   const end=await counts(),m2=await main.evaluate(()=>window.alarmCounts.fast);
   console.log("DELTA",JSON.stringify({app:report.app,hidden,mainHiddenFast:m2-m1,fast:end.fast-start.fast,slow:end.slow-start.slow}));
   if(candidate){
     assert.equal(m2-m1,0);assert.equal(end.fast-start.fast,0);
     if(hidden)assert.equal(end.slow-start.slow,0);else assert.ok(end.slow>start.slow);
   }
 }
 await mask(main,false);await mask(runner,false);
 await main.waitForSelector('#offline-status[data-cache="ready"]');
 await runner.waitForSelector('#runtime-status[data-state="ready"]');
 assert.equal(report.errors+report.outside+report.downloads,0);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log("RECOVERED",report.app);
 await c.close();
}finally{await browser?.close();if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}
