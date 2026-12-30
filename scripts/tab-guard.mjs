import assert from "node:assert/strict";
import {writeFile,rename} from "node:fs/promises";

export async function atomicJSON(path, value) {
  await writeFile(path + ".tmp", JSON.stringify(value, null, 2));
  await rename(path + ".tmp", path);
}

export async function bounded(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error(label+" exceeded "+ms+" ms")),ms);
    })]);
  } finally {clearTimeout(timer);}
}

// Retry a single slow secondary tab only after verifying the original edit.
// A new tab never shares the previous tab's failed or partially loaded DOM.
export async function tabProbe({context,page,setup,ready,round,record,recordRecovery,simulate=false}) {
  const draft="// keep across tabs "+round;
  const code="export const other = "+round+";";
  await page.bringToFront();
  await page.fill("#source",draft);
  await page.locator("#source").press("End");
  await page.keyboard.type("!");
  async function checkDraft() {
    await page.bringToFront();
    assert.equal(await page.inputValue("#source"),draft+"!","primary edit changed");
    assert.equal(await page.getAttribute("#result-panel","data-state"),"stale");
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
  }
  await checkDraft();
  for(let attempt=1;attempt<=2;attempt++){
    let stage="open",other,issue;
    try {
      other=await context.newPage();
      stage="load";
      await setup(other);
      await other.bringToFront();
      assert.equal(await other.evaluate(()=>navigator.onLine),false);
      assert.notEqual(await other.inputValue("#source"),draft+"!");
      stage="edit";
      await other.fill("#source",code);
      assert.equal(await other.inputValue("#source"),code);
      assert.equal(await other.getAttribute("#result-panel","data-state"),"stale");
      stage="click";
      const analyze=other.locator("#analyze-button");
      if(simulate && attempt===1) {
        // Harness check only, never executed during the measured run.
        await analyze.evaluate(b=>{b.disabled=true;});
        await analyze.click({timeout:400});
        throw Error("Expected a disabled-button timeout");
      }
      await analyze.click({timeout:30000});
      stage="result";
      await ready(other);
      assert.equal(await other.inputValue("#source"),code);
      assert.equal(await other.textContent("#archive-report-identity"),"");
    } catch(e) {
      issue=e;
      await record({round,attempt,stage,error:String(e).slice(0,2000)},other);
    } finally {
      if(other && !other.isClosed()) await bounded(other.close(),5000,"secondary tab close");
    }
    await checkDraft();
    if(!issue) {
      if(attempt===2) await recordRecovery(round);
      return;
    }
    if(attempt!==1 || stage!=="click" || issue.name!=="TimeoutError") throw issue;
  }
}

export async function evidence(tab,path) {
  if(!tab || tab.isClosed()) return {closed:true};
  const get=async p=>bounded(p,3000,"diagnostic").catch(e=>({unavailable:String(e).slice(0,150)}));
  const [dom,screen]=await Promise.all([
    get(tab.evaluate(()=>{
      const button=document.querySelector("#analyze-button");
      const r=button?.getBoundingClientRect();
      const style=button && getComputedStyle(button);
      return {
        online:navigator.onLine,visibility:document.visibilityState,focus:document.hasFocus(),
        state:document.querySelector("#result-panel")?.dataset.state,
        cache:document.querySelector("#offline-status")?.dataset.cache,
        disabled:button?.disabled,busy:button?.classList.contains("is-busy"),
        rect:r && [r.x,r.y,r.width,r.height],display:style?.display,visibilityCSS:style?.visibility,
        centerHit:r && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.tagName,
        viewport:[innerWidth,innerHeight],worker:window.workerStats
      };
    })),
    get(tab.screenshot({path,timeout:2500}).then(()=>true))
  ]);
  return {dom,screen};
}
