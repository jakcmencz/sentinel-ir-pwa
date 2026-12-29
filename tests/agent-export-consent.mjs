import assert from "node:assert/strict";
import { makeZip } from "./archive-fixtures.mjs";

export async function checkAgentExport(page, url, desktop) {
  const press = selector => desktop ? page.click(selector) : page.tap(selector);
  // Keep the synthetic detailed report off the OS clipboard. Count export
  // attempts synchronously, including any started while closing the dialog.
  await page.addInitScript(() => {
    window.writes = [];
    window.exportsRequested = [];
    Object.defineProperty(navigator, "clipboard", {value: {
      async writeText(text) {
        window.writes.push(text);
        if (window.delayWrite) await new Promise(resolve => { window.finishWrite = resolve; });
      }
    }});
    document.addEventListener("click", event => {
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.download) return;
      event.preventDefault();
      window.exportsRequested.push(event.target.download);
    },true);
  });
  await page.goto(url);
  await page.waitForSelector('#offline-status[data-cache="ready"]', {timeout:60000});
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#result-panel[data-state="done"]');
  assert.equal(await page.evaluate(() => navigator.onLine),false);
  await page.setInputFiles("#archive-input", {name:"fixture.zip",mimeType:"application/zip",
    buffer:makeZip([{name:"private_directory/demo.js",content:"export const ok = true;"}])});
  await page.waitForSelector('#archive-panel[data-scan="finished"]');
  const status = page.locator("#archive-report-status");
  async function visibleReceipt() {
    await page.waitForFunction(()=>{
      const r=document.querySelector("#archive-report-status").getBoundingClientRect();
      const launcher=document.querySelector(".assistant-launch");
      const b=launcher.getBoundingClientRect();
      const covered=b.width && getComputedStyle(launcher).visibility==="visible"
        && b.top<r.bottom && b.bottom>r.top && b.left<r.right && b.right>r.left;
      return !covered && r.height>0 && r.top>=-1 && r.bottom<=innerHeight+1;
    },null,{timeout:5000});
  }
  async function checkReceipt(pattern) {
    await page.waitForSelector("#permission-dialog",{state:"detached"});
    assert.match(await status.innerText(),pattern);
    await visibleReceipt();
    assert.deepEqual(await page.evaluate(() => window.exportsRequested),[]);
    assert.equal(await page.evaluate(() => window.writes.length),1);
  }

  await page.evaluate(() => {window.delayWrite = true;});
  await press("#archive-copy-report");
  await page.waitForFunction(() => !!window.finishWrite);
  await press("#archive-download-agent");
  await press("#permission-decline");
  await page.evaluate(() => {window.delayWrite = false; window.finishWrite();});
  await page.waitForFunction(() => !document.querySelector("#archive-copy-agent").disabled);
  await checkReceipt(/No agent download started.*Download agent JSON again/);
  assert.match(await page.evaluate(() => window.writes[0]),/private_directory/);

  // Start from a completed detailed copy, the stale message seen in practice.
  await page.evaluate(() => {window.writes.length = 0;});
  await press("#archive-copy-report");
  await page.waitForFunction(() => document.querySelector("#archive-report-status").textContent.includes("Project report copied"));
  await press("#archive-copy-agent");
  await page.waitForSelector("#permission-dialog");
  if (desktop) await page.keyboard.press("Escape");
  else {
    const {width,height}=page.viewportSize();
    await page.setViewportSize({width:height,height:width});
    await press("#permission-decline");
    await checkReceipt(/No agent copy made.*clipboard.*private paths/);
    await page.setViewportSize({width,height});
  }
  await checkReceipt(/No agent copy made.*clipboard.*private paths/);
  assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");

  const action = desktop ? "#archive-download-agent" : "#archive-copy-agent";
  await press(action);
  await page.check("#permission-check");
  await press("#permission-accept");
  await checkReceipt(desktop ? /No agent download started/ : /No agent copy made.*again/);

  // Reproduce a tap at the bottom of the screen instead of letting the
  // automation centre the whole action group.
  await page.locator(action).evaluate(el=>{
    el.scrollIntoView({block:"end",behavior:"instant"});
    window.scrollBy(0,8);
  });
  await press(action);
  if (desktop) {
    assert.deepEqual(await page.evaluate(() => window.exportsRequested),["sentinel-ir-zip-agent-summary.json"]);
    assert.equal(await page.evaluate(() => window.writes.length),1);
    assert.match(await status.innerText(),/summary download requested/);
  } else {
    await page.waitForFunction(() => document.querySelector("#archive-report-status").textContent.includes("Path-free agent summary copied"));
    assert.equal(await page.evaluate(() => window.writes.length),2);
    assert.doesNotMatch(await page.evaluate(() => window.writes[1]),/private_directory/);
    assert.deepEqual(await page.evaluate(() => window.exportsRequested),[]);
  }
  await visibleReceipt();

  // An old copy finishing must not pull the reader back from the editor.
  await page.evaluate(()=>{window.delayWrite=true; window.finishWrite=null;});
  await press("#archive-copy-report");
  await page.waitForFunction(()=>!!window.finishWrite);
  await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
  await page.evaluate(()=>window.finishWrite());
  await page.waitForFunction(()=>document.querySelector("#archive-report-status").textContent.includes("Project report copied"));
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  page.once("dialog", dialog => dialog.accept());
  await press("#archive-clear");
  assert.ok(await status.isHidden());
}
