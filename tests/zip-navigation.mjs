import assert from "node:assert/strict";
import { makeZip } from "./archive-fixtures.mjs";

export async function checkZipNavigation(page, url, touch) {
  const press = selector => touch ? page.tap(selector) : page.click(selector);
  const wait = scan => page.locator('#archive-panel[data-scan="'+scan+'"]').waitFor({timeout:60_000});
  const filter = page.locator("#archive-filter"), search = page.locator("#archive-search");
  const list = page.locator("#archive-list");
  const label = page.locator("#archive-page");
  const load = files => page.setInputFiles("#archive-input", {
    name:"same.zip", mimeType:"application/zip", buffer:makeZip(files)
  });
  const files = Array.from({length:101}, (_,i)=>({name:"item-"+i+".js",content:"export const ok = true;"}));

  page.on("dialog", dialog => dialog.accept());
  await page.goto(url);
  await page.locator('#offline-status[data-cache="ready"]').waitFor({timeout:60_000});
  await page.context().setOffline(true);
  await page.reload();
  await page.locator('#result-panel[data-state="done"]').waitFor();
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await page.fill("#source","const unsaved = 1;");
  await list.evaluate(el=>{
    window.createdRows = 0;
    new MutationObserver(records=>{
      for (const r of records) window.createdRows += r.addedNodes.length;
    }).observe(el,{childList:true});
  });
  await load(files);
  await wait("partial");
  assert.equal(await page.evaluate(()=>window.createdRows),0);
  assert.equal(await page.locator("#archive-progress").evaluate(el=>el.value),100);
  await press("#archive-detail-title");
  await list.locator("li").first().waitFor();
  await filter.selectOption("analyzed");
  await search.fill("item-");
  await press("#archive-next");
  assert.match(await label.innerText(), /Page 2 of 4 · 100 matching/);
  const firstName = await list.locator(".archive-name").first().innerText();
  assert.match(firstName,/Entry #26 /);
  await press("#archive-resume");
  await wait("finished");
  assert.equal(await filter.inputValue(),"analyzed");
  assert.equal(await search.inputValue(),"item-");
  assert.match(await label.innerText(),/Page 2 of 5 · 101 matching/);
  assert.equal(await list.locator(".archive-name").first().innerText(),firstName);
  assert.equal(await page.locator("#archive-progress").evaluate(el=>el.value),101);
  assert.match(await page.innerText("#archive-summary"),/101 complete .* 0 awaiting checks/);

  // The last matching file disappears on continuation. Never switch filters
  // silently or strand the user on an out-of-range page.
  await load(files);
  await wait("partial");
  assert.equal(await filter.inputValue(),"all");
  assert.equal(await search.inputValue(),"");
  await press("#archive-detail-title");
  await filter.selectOption("not-analyzed");
  await search.fill("#101");
  assert.equal(await list.locator("li").count(),1);
  await press("#archive-resume");
  await wait("finished");
  assert.equal(await filter.inputValue(),"not-analyzed");
  assert.equal(await search.inputValue(),"#101");
  assert.equal(await label.innerText(),"No matching files");
  assert.ok(await page.isDisabled("#archive-next"));
  assert.ok(await page.isDisabled("#archive-prev"));

  // The priority link can be the first entry point into a collapsed list.
  await load([{name:"incomplete.js",content:"function unfinished("}]);
  await page.locator(".archive-priority-item").first().waitFor();
  await press(".archive-priority-item");
  await press("#archive-back-to-list");
  assert.match(await list.innerText(),/Entry #1 · incomplete.js/);
  assert.equal(await page.inputValue("#source"),"const unsaved = 1;");
  await press("#archive-clear");
  assert.equal(await list.locator("li").count(),0);
}
