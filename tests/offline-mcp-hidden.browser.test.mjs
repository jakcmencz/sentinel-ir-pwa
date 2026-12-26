import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('offline mobile MCP config refuses visually ambiguous paths and recovers with visible Unicode',async()=>{
  const url='http://127.0.0.1:4193/sentinel-ir-pwa/';
  const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4193','--strictPort'],{stdio:'ignore'});
  let browser;
  try {
    let ready=false;
    for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break;}}catch{}await delay(200);}
    assert.ok(ready,'preview did not start');
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const page=await context.newPage();await page.goto(url);await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
    await context.setOffline(true);server.kill();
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
  }finally{await browser?.close();server.kill();}
});
