import {firefox,webkit} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
const name=process.env.MODEL_AUDIT_BROWSER,profile=process.env.MODEL_PROFILE;if(!profile)throw Error('Explicit profile required');
const type={firefox,webkit}[name];if(!type)throw Error('Explicit Firefox/WebKit required');
const model=resolve(process.argv[2]||'missing.gguf');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain','.webmanifest':'application/manifest+json'};
const root=resolve('dist'),prefix='/sentinel-ir-pwa/',requests=[];
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1').pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return;}let n=decodeURIComponent(p.slice(prefix.length));if(!n||n.endsWith('/'))n+='index.html';const file=resolve(root,n);if(relative(root,file).startsWith('..')){res.writeHead(404).end();return;}requests.push(p);res.setHeader('Content-Type',mime[extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(await readFile(file));}catch{res.writeHead(404).end();}});
await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
const url='http://127.0.0.1:'+server.address().port+prefix;
async function stop(){if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}
const fixtures=JSON.parse(await readFile('tests/fixtures/local-model-reports.json','utf8'));
let browser,context;
try{
 browser=await type.launch({headless:true});context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'allow'});const errors=[],external=[];context.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)external.push(r.url())});
 const main=await context.newPage();main.on('pageerror',e=>errors.push(String(e)));await main.goto(url);await main.waitForSelector('#offline-status[data-cache="ready"]',{timeout:90000});assert(!requests.some(p=>p.includes('/local-models/')));console.log('PASS core ready independently',name,await main.evaluate(()=>({ua:navigator.userAgent,locks:!!navigator.locks?.request,wasm:typeof WebAssembly==='object'})));
 const runner=await context.newPage();runner.on('pageerror',e=>errors.push(String(e)));await runner.goto(url+'local-models/?profile='+encodeURIComponent(profile));await runner.waitForSelector('#runtime-status[data-state="unavailable"]',{timeout:60000});
 assert(await runner.evaluate(()=>!!navigator.locks?.request),'Browser lacks safe local concurrency API; no inference claim');
 await runner.click('#prepare');await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:150000});console.log('PASS explicit runtime cached');
 await context.setOffline(true);await stop();await assert.rejects(()=>fetch(url));await runner.reload();await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:90000});assert.equal(await runner.evaluate(()=>navigator.onLine),false);await main.reload();await main.waitForSelector('#offline-status[data-cache="ready"]',{timeout:90000});console.log('PASS core and optional runner reload without origin');
 await runner.locator('#model-file').setInputFiles(model);let start=Date.now();await runner.click('#model-load');await runner.waitForFunction(()=>['loaded','error'].includes(document.querySelector('#model-status').dataset.state),null,{timeout:180000});assert.equal(await runner.locator('#model-status').getAttribute('data-state'),'loaded',await runner.textContent('#model-status'));console.log('PASS model loaded',Date.now()-start);
 for(const [kind,value] of [['editor',fixtures.editor[0].summary],['ZIP',fixtures.archive]]){start=Date.now();await runner.fill('#report',JSON.stringify(value));await runner.click('#review');await runner.waitForSelector('#output:not([hidden])',{timeout:150000});const t=await runner.textContent('#output'),s=await runner.textContent('#review-status');console.log(kind,Date.now()-start,s,t);assert.match(s,/Local model prioritized/);assert.match(t,/risk.? CRITICAL/i);assert.doesNotMatch(t,/CANARY|example\.invalid/);}
 await runner.click('#model-unload');await runner.waitForSelector('#model-status[data-state="idle"]',{timeout:60000});await runner.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name==='sentinel-ir-pwa:browser-review'),null,{timeout:60000});
 await main.click('#mcp-review-pause');await main.waitForSelector('#mcp-pause-status[data-state="paused"]');await main.click('#mcp-review-resume');await main.waitForSelector('#mcp-pause-status[data-state="idle"]');assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log('PASS actual offline model and reusable MCP lock',name,profile,'external=0 errors=0');
}catch(e){console.error('AUDIT FAILED',name,profile,e);if(context){for(const [i,p]of context.pages().entries())try{await p.screenshot({path:'evidence/'+name+'-'+i+'.png',fullPage:true});console.log('page',i,await p.locator('body').innerText({timeout:2000}));}catch{}}process.exitCode=1;}finally{await browser?.close();await stop();}
