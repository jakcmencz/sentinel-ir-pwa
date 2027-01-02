import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile, mkdir, writeFile, appendFile, rename} from 'node:fs/promises';
import {extname, resolve, join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {withEngine} from './stage.mjs';
import {cases, matrix} from './inputs.mjs';

const require = createRequire(resolve('package.json'));
const {chromium,devices} = require('playwright');
const [model,profile,weights,mode] = process.argv.slice(2);
assert(matrix.some(m=>m.model===model && m.profile===profile));
assert(['measure','smoke'].includes(mode));
const targetMs = mode==='measure' ? 14_400_000 : 0;
const out = 'test-results/'+mode;
await mkdir(out,{recursive:true});
const r = {model,profile,mode,revision:process.env.APP_REVISION,targetMs,workMs:0,
  accepted:0,rejected:0,reasons:{},cycles:0,expected:0,loads:0,idle:0,lockChecks:0,
  errors:0,outside:0,downloads:0,websockets:0,extraPages:0,phase:'stage',reload:false};
let lastSave=0, start, browser, server, page;
const times = [];
const now = () => Math.floor(performance.now());
async function save(state) {
  const values = times.slice().sort((a,b)=>a-b);
  const row = {...r,state,median:values[Math.floor(values.length*.5)],p95:values[Math.ceil(values.length*.95)-1]};
  console.log('IR_AUDIT', JSON.stringify(row));
  await writeFile(out+'/summary.tmp',JSON.stringify(row,null,2));
  await rename(out+'/summary.tmp',out+'/summary.json');
  lastSave=now();
}
const log = record => appendFile(out+'/events.jsonl', JSON.stringify({t:now()-start,...record})+'\n');
function clean() {
  assert.equal(r.errors+r.outside+r.downloads+r.websockets+r.extraPages,0,'Browser event');
}
async function check() {
  clean();
  const m=r.meter=await page.evaluate(()=>window.__observeIR());
  assert.equal(m.starts,r.expected,'Unrequested or missing inference');
  assert.equal(m.active+m.hidden+m.invalidPrompt+m.marker+m.errors,0,'Runtime anomaly');
  assert(m.peak<=1);
  assert.equal(m.loads,r.loads);
  assert.equal(m.replies+m.aborted,m.starts);
  return m;
}
async function closeServer() {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
async function scenario(root) {
  const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.txt':'text/plain'};
  const prefix='/sentinel-ir-pwa/local-models/';
  server=createServer(async(req,res)=>{
    try {
      const path=new URL(req.url,'http://127.0.0.1').pathname;
      const name=path.slice(prefix.length)||'index.html';
      if(!path.startsWith(prefix)||!/^[a-zA-Z0-9._-]+$/.test(name)||!types[extname(name)]) throw Error();
      const body=await readFile(join(root,name));
      res.writeHead(200,{'Content-Type':types[extname(name)],'Cache-Control':'no-store'}).end(body);
    } catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+prefix+'?profile='+model;
  browser=await chromium.launch({headless:true,executablePath:process.env.PWA_TEST_CHROMIUM_PATH||undefined});
  const context=await browser.newContext(profile==='desktop'?{viewport:{width:1440,height:900}}:devices['Pixel 7']);
  context.on('request',req=>{
    if(/^https?:/.test(req.url()) && new URL(req.url()).origin!==origin) r.outside++;
  });
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
  await context.routeWebSocket('**/*',ws=>{r.websockets++;ws.close();});
  let pages=0;
  context.on('page',p=>{
    if(++pages>1)r.extraPages++;
    p.on('download',()=>r.downloads++);
    p.on('crash',()=>r.errors++);
    p.on('pageerror',()=>r.errors++);
  });
  page=await context.newPage();
  const cdp=await browser.newBrowserCDPSession();
  const cpu=async()=>new Map((await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p=>[p.id,p.cpuTime]));
  const button = id => page.locator('#'+id);
  async function grant() {
    await button('permission-check').check();
    await button('permission-accept').click();
    await page.locator('#permission-dialog').waitFor({state:'detached'});
    assert.equal(await button('model-select').inputValue(),model);
  }
  async function reboot() {
    await page.reload();
    await grant();
    await page.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
    assert.equal(await button('report').inputValue(),'');
    assert(await button('review').isDisabled());
    assert.equal(await page.evaluate(()=>window.__observeIR().starts),0);
    clean();
  }
  r.phase='prepare';
  await page.goto(url);
  await grant();
  await page.waitForSelector('#runtime-status[data-state="unavailable"]');
  await button('prepare').click();
  await page.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
  await context.setOffline(true);
  await closeServer();
  await assert.rejects(()=>fetch(url));
  await reboot();
  async function lockFree() {
    return page.evaluate(()=>navigator.locks.request('sentinel-ir-pwa:browser-review',{ifAvailable:true},l=>!!l));
  }
  async function load() {
    r.phase='load';
    assert(await lockFree());
    const t=now();
    await button('model-file').setInputFiles(resolve(weights));
    await button('model-load').click();
    await page.waitForSelector('#model-status[data-state="loaded"], #model-status[data-state="error"]',{timeout:200000});
    assert.equal(await button('model-status').getAttribute('data-state'),'loaded');
    assert.equal(await lockFree(),false);
    r.loads++;r.lockChecks++;
    await check();
    await log({type:'load',ms:now()-t});
  }
  async function controls() {
    r.phase='input-controls';
    await button('report').fill(cases.incomplete);
    assert(await button('review').isDisabled());
    await button('report').fill(cases.empty);
    await button('review').click();
    assert.match(await button('review-status').textContent(),/No eligible findings/);
    await check();
  }
  async function review(label) {
    r.phase=label;
    await button('report').fill(cases[label]);
    assert(await button('review').isEnabled());
    assert(await button('output').isHidden());
    const t=now();
    r.expected++;
    await button('review').click();
    await page.waitForSelector('#output:visible',{timeout:145000});
    const ms=now()-t;
    const m=await check();
    const status=await button('review-status').textContent();
    const display=await button('output').textContent();
    assert(display.length>10 && !display.includes('ORCHID_7429'));
    if(m.last==='valid'){
      assert.match(status,/^Local model prioritized existing findings/);
      r.accepted++;
      await button('report').dispatchEvent('input');
      assert.match(await button('review-status').textContent(),/^Same report and model/);
      await check();
    } else {
      assert.match(status,/^Model output rejected/);
      r.rejected++;
      r.reasons[m.last]=(r.reasons[m.last]||0)+1;
    }
    times.push(ms);
    await log({type:label,ms,reply:m.last});
  }
  async function cancel() {
    r.phase='cancel';
    await button('report').fill(cases.editor);
    r.expected++;
    // One UI turn to avoid racing a very fast model.
    await page.evaluate(()=>{
      document.querySelector('#review').click();
      document.querySelector('#cancel-review').click();
    });
    await page.waitForSelector('#cancel-review:disabled',{state:'attached',timeout:15000});
    assert.match(await button('review-status').textContent(),/cancel|timed out/i);
    await check();
    r.cancelChecked=true;
  }
  async function idle() {
    r.phase='simulated-hidden';
    const keep=await button('output').textContent();
    await button('battery-saver').check();
    const before=await cpu();
    const t=now();
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      document.querySelector('#review').click();
    });
    assert(await button('review').isDisabled());
    await wait(45000);
    assert.equal(await button('model-status').getAttribute('data-state'),'loaded');
    await check();
    const after=await cpu();
    const cpuSeconds=[...after].reduce((v,[id,s])=>v+(before.has(id)?Math.max(0,s-before.get(id)):0),0);
    const sampledMs=now()-t;
    await page.waitForSelector('#model-status[data-state="idle"]',{timeout:55000});
    const ms=now()-t;
    assert(ms>=59000 && ms<101000);
    assert.match(await button('model-status').textContent(),/inactivity/);
    assert(await lockFree());
    assert.equal(await button('output').textContent(),keep);
    assert.equal((await check()).exits,r.loads);
    await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
    await button('battery-saver').uncheck();
    await wait(1200);
    assert(await button('review').isDisabled());
    await check();
    r.idle++;
    await log({type:'idle',ms,sampledMs,cpuSeconds});
  }
  start=now();r.startUTC=new Date().toISOString();
  await save('running');
  await load();
  await controls();
  do {
    for(const label of ['editor','archive','marked']) await review(label);
    r.cycles++;
    r.workMs=now()-start;
    if(r.cycles===1||now()-lastSave>=60000)await save('running');
    if(!targetMs)break;
    if(r.cycles%10===1 && now()-start+70000<targetMs) {
      await idle();
      await load();
      await controls();
    }
  } while(now()-start<targetMs);
  r.workMs=now()-start;
  assert(r.workMs>=targetMs && r.cycles>0 && r.accepted+r.rejected===3*r.cycles);
  if(targetMs)assert(r.idle>0);
  await save('workload-complete');
  await cancel();
  r.phase='unload';
  if(await button('model-unload').isEnabled())await button('model-unload').click();
  await page.waitForSelector('#model-status[data-state="idle"]');
  await wait(1000);
  assert(await lockFree());
  assert.equal((await check()).exits,r.loads);
  r.phase='offline-reload';
  await reboot();
  r.reload=true;
  await context.close();
  clean();
  await save('confirmed');
}
try {await withEngine(scenario);}
catch(error) {
  if(page && !page.isClosed())r.lastReading=await page.evaluate(()=>window.__observeIR?.()).catch(()=>null);
  await save('failed');
  throw error;
} finally {await browser?.close();await closeServer();}
