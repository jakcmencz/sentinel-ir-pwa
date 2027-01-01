import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium } from "playwright";
import { makeZip } from "./archive-fixtures.mjs";

const prefix="/sentinel-ir-pwa/", root=resolve("dist");
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".svg":"image/svg+xml",".png":"image/png",".webmanifest":"application/manifest+json",".txt":"text/plain"};
async function serve(){
  const s=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://127.0.0.1").pathname;
      if(!path.startsWith(prefix))return res.writeHead(404).end();
      const tail=decodeURIComponent(path.slice(prefix.length));
      const f=resolve(root,!tail||tail.endsWith("/")?tail+"index.html":tail);
      if(relative(root,f).startsWith(".."))return res.writeHead(404).end();
      res.writeHead(200,{"Content-Type":mime[extname(f)]||"application/octet-stream","Cache-Control":"no-store"}).end(await readFile(f));
    }catch{if(!res.headersSent)res.writeHead(404);res.end()}
  });
  await new Promise((ok,fail)=>s.once("error",fail).listen(0,"127.0.0.1",ok));
  return {url:"http://127.0.0.1:"+s.address().port+prefix,stop:async()=>{if(s.listening){s.closeAllConnections();await new Promise(ok=>s.close(ok))}}};
}
let server,browser;
before(async()=>{server=await serve();browser=await chromium.launch({headless:true,...(process.env.PWA_TEST_CHROMIUM_PATH?{executablePath:process.env.PWA_TEST_CHROMIUM_PATH}:{})})});
after(async()=>{await browser?.close();await server?.stop()});
async function open(t,{width=390,height=844,locale="cs-CZ",url=server.url}={}){
  const c=await browser.newContext({locale,viewport:{width,height},isMobile:true,hasTouch:true,serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"]});
  t.after(()=>c.close());
  const page=await c.newPage(),errors=[],requests=[];
  c.on("request",r=>requests.push({url:r.url(),method:r.method()}));
  page.on("pageerror",e=>errors.push(String(e)));
  await page.goto(url);await page.waitForSelector('#offline-status[data-cache="ready"]');await page.waitForSelector('#result-panel[data-state="done"]');
  return {c,page,errors,requests};
}
const panel=p=>p.locator("#assistant-panel");
const choose=(p,label)=>panel(p).getByRole("button",{name:label,exact:true}).click();
async function ask(p,q){await p.locator("#assistant-question").fill(q);await p.locator("#assistant-question").press("Enter");assert.equal(await p.locator("#assistant-question").inputValue(),"");}
async function help(p){await p.locator(".assistant-help").click();await panel(p).waitFor({state:"visible"});}
async function czechHelp(p){
  await help(p);
  assert.equal(await panel(p).getAttribute("lang"),"en");
  await choose(p,"Česky");
}
const pause=p=>p.waitForTimeout(180);
function noUnexpected(requests,base){assert.ok(requests.every(r=>new URL(r.url).origin===new URL(base).origin&&["GET","HEAD"].includes(r.method)),JSON.stringify(requests));}

test("01 stable mobile launcher: scroll 320/390 px without jumping or covering controls", {timeout:60000},async t=>{
  const {page}=await open(t,{width:320,height:640});let visible=0;let opened=false;const actual=[];
  for(const [w,h] of [[320,640],[390,844]]){
    await page.setViewportSize({width:w,height:h});
    const end=await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight);
    for(let i=0;i<=12;i++){
      await page.evaluate(y=>scrollTo(0,y),Math.round(end*i/12));await pause(page);
      const x=await page.evaluate(()=>{
        const e=document.getElementById("assistant-open"),r=e.getBoundingClientRect(),s=getComputedStyle(e);
        const shown=r.width>0&&s.visibility==="visible"&&s.display!=="none";
        const overlap=[...document.querySelectorAll("button,a[href],label,summary,input,textarea,select")].some(n=>{
          if(n===e||n.closest("#assistant-panel"))return false;
          const b=n.getBoundingClientRect(),c=getComputedStyle(n);
          return b.width&&b.height&&c.visibility==="visible"&&b.right>r.left&&b.left<r.right&&b.bottom>r.top&&b.top<r.bottom
        });
        return {shown,overlap,y:Math.round(r.top),delta:Math.round(innerHeight-r.bottom-parseFloat(s.bottom))};
      });
      if(x.shown){
        visible++;actual.push(x);assert.equal(x.overlap,false,"visible shortcut must not cover an action");
        if(!opened){
          const y=await page.evaluate(()=>scrollY);
          await page.locator("#assistant-open").tap();await panel(page).waitFor({state:"visible"});
          await panel(page).getByRole("button",{name:"Close guide"}).click();
          await panel(page).waitFor({state:"hidden"});await pause(page);
          assert.ok(Math.abs((await page.evaluate(()=>scrollY))-y)<=2,"opening and closing shortcut must not move page");
          opened=true;
        }
      }
    }
  }
  t.diagnostic("visible positions "+JSON.stringify(actual));assert.ok(visible>0&&opened,"at least one safe anchored position with working shortcut");
  assert.ok(actual.every(x=>Math.abs(x.delta)<=1),"launcher moved away from its fixed anchor");
});

test("02 responsive modal: compact portrait, landscape, orientation and large display",async t=>{
  const {page}=await open(t);await help(page);
  for(const [width,height] of [[320,568],[393,873],[800,360],[360,800],[430,932]]){
    await page.setViewportSize({width,height});await pause(page);
    const geo=await panel(page).evaluate(n=>{const r=n.getBoundingClientRect(),input=n.querySelector("#assistant-question").getBoundingClientRect(),close=n.querySelector(".sa-close").getBoundingClientRect();return {w:n.scrollWidth,c:n.clientWidth,l:r.left,r:r.right,t:r.top,b:r.bottom,ib:input.bottom,cb:close.bottom,vw:innerWidth,vh:innerHeight}});
    assert.ok(geo.w<=geo.c+1&&geo.l>=-1&&geo.r<=geo.vw+1&&geo.t>=-1&&geo.b<=geo.vh+1&&geo.ib<=geo.vh+1&&geo.cb<=geo.vh+1,JSON.stringify(geo));
  }
});

test("03 typing in compact keyboard-sized viewport keeps composer and choices reachable",async t=>{
  const {page}=await open(t,{width:360,height:800});await czechHelp(page);
  await page.locator("#assistant-question").tap();await page.setViewportSize({width:360,height:330});
  await ask(page,"porovnat dva ZIPy");await pause(page);
  assert.match(await panel(page).innerText(),/Jak porovnat dva ZIPy/);
  const x=await panel(page).evaluate(p=>({scroll:p.querySelector(".sa-body").scrollHeight>=p.querySelector(".sa-body").clientHeight,composer:p.querySelector(".sa-form").getBoundingClientRect().bottom,vh:innerHeight}));
  assert.ok(x.scroll&&x.composer<=x.vh+1,JSON.stringify(x));
  await page.setViewportSize({width:360,height:800});await choose(page,"Všechna témata");assert.match(await panel(page).innerText(),/S čím potřebuješ pomoct/);
  // The actual Android Brave run reported only a 64 CSS px visual viewport
  // reduction while its layout viewport was unchanged. Model that geometry
  // deterministically, including the panned and unpanned cases.
  for(const [shrink,offset] of [[64,0],[64,64],[20,0],[300,0]]){
    const geometry=await page.evaluate(async({shrink,offset})=>{
      const v=visualViewport, height=innerHeight-shrink;
      Object.defineProperty(v,"height",{configurable:true,get:()=>height});
      Object.defineProperty(v,"offsetTop",{configurable:true,get:()=>offset});
      v.dispatchEvent(new Event("resize"));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      const dialog=document.querySelector("#assistant-panel"),input=dialog.querySelector("#assistant-question"),send=dialog.querySelector(".sa-form button");
      return {bottom:dialog.getBoundingClientRect().bottom,top:dialog.getBoundingClientRect().top,inputBottom:input.getBoundingClientRect().bottom,sendBottom:send.getBoundingClientRect().bottom,visibleBottom:height+offset,visibleTop:offset};
    },{shrink,offset});
    assert.ok(geometry.top>=geometry.visibleTop-1&&geometry.bottom<=geometry.visibleBottom+1&&geometry.inputBottom<=geometry.visibleBottom+1&&geometry.sendBottom<=geometry.visibleBottom+1,`visual viewport shrink ${shrink}, offset ${offset}: ${JSON.stringify(geometry)}`);
  }
  await page.evaluate(()=>{delete visualViewport.height;delete visualViewport.offsetTop;visualViewport.dispatchEvent(new Event("resize"));});
  await ask(page,"letadlo");assert.match(await panel(page).innerText(),/Můžu zapnout režim letadla/);

});

test("04 Czech and English routing, unknown query and no question history",async t=>{
  const {page}=await open(t);await czechHelp(page);assert.equal(await panel(page).getAttribute("lang"),"cs");
  for(const [q,heading] of [["letadlo","Můžu zapnout režim letadla?"],["porovnat dva zipy","Jak porovnat dva ZIPy?"],["GGUF","GGUF se nenačte"]]){
    await ask(page,q);assert.equal(await panel(page).locator("h2").innerText(),heading);
  }
  await choose(page,"English");await ask(page,"compact ir");assert.equal(await panel(page).locator("h2").innerText(),"What is Compact IR?");
  await ask(page,"benignUnmatchedQuestion2026");assert.match(await panel(page).innerText(),/couldn't match/);assert.doesNotMatch(await panel(page).innerText(),/benignUnmatchedQuestion2026/);
  await page.locator("#assistant-question").fill("ordinaryPrivateDraft2026");await panel(page).getByRole("button",{name:"Close guide"}).click();
  await panel(page).waitFor({state:"hidden"});await page.waitForFunction(()=>document.querySelector("#assistant-question").value==="");
  await help(page);assert.doesNotMatch(await panel(page).innerText(),/ordinaryPrivateDraft2026/);
  const storage=await page.evaluate(()=>JSON.stringify([...Object.entries(localStorage),...Object.entries(sessionStorage)]));assert.doesNotMatch(storage,/ordinaryPrivateDraft2026|benignUnmatchedQuestion2026/);
});

test("05 keyboard focus returns to Help; guide highlights a control without operating it",async t=>{
  const {page}=await open(t);await page.locator(".assistant-help").focus();await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");await panel(page).waitFor({state:"hidden"});assert.equal(await page.evaluate(()=>document.activeElement.classList.contains("assistant-help")),true);
  await czechHelp(page);await ask(page,"letadlo");await choose(page,"Ukaž mi jak");await panel(page).waitFor({state:"hidden"});
  assert.ok(await page.locator("#offline-check > summary").evaluate(e=>e===document.activeElement&&e.classList.contains("assistant-target")&&!e.parentElement.open));
});

test("06 consent: incomplete ZIP counts only after Allow once; no file names or auto-resume",async t=>{
  const {page}=await open(t);await page.locator("#archive-input").setInputFiles({name:"synthetic-private.zip",mimeType:"application/zip",buffer:makeZip(Array.from({length:101},(_,i)=>({name:"synthetic-private-"+i+".js",content:"export const a="+i+";"})))});
  await page.waitForSelector('#archive-panel[data-scan="partial"]');await czechHelp(page);await ask(page,"zip se zastavil");await choose(page,"Zjistit stav…");assert.doesNotMatch(await panel(page).innerText(),/100\/101/);
  await choose(page,"Zamítnout");assert.match(await panel(page).innerText(),/Stav jsem nepřečetl/);
  await ask(page,"zip status");await choose(page,"Zjistit stav…");await choose(page,"Povolit jednou");assert.match(await panel(page).innerText(),/100\/101/);
  assert.doesNotMatch(await panel(page).innerText(),/synthetic-private/);await choose(page,"Ukaž mi jak");assert.equal(await page.locator("#archive-panel").getAttribute("data-scan"),"partial");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"archive-resume");
});

test("07 no implicit clipboard access or source replacement; question not reflected",async t=>{
  const {page,requests,errors}=await open(t);const original="const auditUserDraft=42;";
  await page.locator("#source").fill(original);await page.evaluate(async()=>{
    await navigator.clipboard.writeText("synthetic clipboard value");
    window.clipboardCalls=[];
    for(const name of ["read","readText","write","writeText"]){
      if(typeof navigator.clipboard[name]!=="function") continue;
      const original=navigator.clipboard[name].bind(navigator.clipboard);
      navigator.clipboard[name]=(...args)=>{window.clipboardCalls.push(name);return original(...args)};
    }
  });
  await help(page);const before=requests.length;await ask(page,"ordinaryUnrelatedQuestion2026");assert.doesNotMatch(await panel(page).innerText(),/ordinaryUnrelatedQuestion2026/);
  await ask(page,"schránka");assert.equal(await page.locator("#source").inputValue(),original);assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[]);
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"synthetic clipboard value");
  assert.equal(requests.length,before);assert.deepEqual(errors,[]);
});

test("08 MCP status consent is read-only, browser pause never started by assistant",async t=>{
  const {page}=await open(t);await czechHelp(page);await ask(page,"mcp pause");await choose(page,"Zjistit stav…");await choose(page,"Povolit jednou");assert.match(await panel(page).innerText(),/Tady není potvrzené/);
  assert.equal(await page.locator("#mcp-pause-status").getAttribute("data-state"),"idle");await choose(page,"Ukaž mi jak");assert.equal(await page.evaluate(()=>document.activeElement.id),"enable-mcp");assert.equal(await page.locator("#mcp-pause-status").getAttribute("data-state"),"idle");
});

test("09 cold offline restart: main and prepared runner guide with zero extra requests", {timeout:120000},async t=>{
  const isolated=await serve();t.after(()=>isolated.stop());
  const {c,page,errors,requests}=await open(t,{url:isolated.url});const runner=await c.newPage();runner.on("pageerror",e=>errors.push(String(e)));await runner.goto(isolated.url+"local-models/?profile=qwen3"); await grant(runner, "models");
  await runner.waitForSelector('#runtime-status[data-state="unavailable"]');await runner.click("#prepare");await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:60000});
  await c.setOffline(true);await isolated.stop();await assert.rejects(()=>fetch(isolated.url));await page.reload();await page.waitForSelector('#offline-status[data-cache="ready"]');await runner.reload(); await grant(runner, "models");await runner.waitForSelector('#runtime-status[data-state="ready"]');
  // Returning from the runner revalidates the core. Wait for this foreground
  // check, not just the earlier ready badge observed in the background.
  const before=requests.length;
  await page.bringToFront();
  await page.waitForFunction(()=>document.visibilityState==="visible");
  await czechHelp(page);await ask(page,"letadlo");await choose(page,"Zjistit stav…");
  // The delayed startup check can invalidate readiness between Playwright
  // calls. Give consent once in the same browser task as the ready check.
  const allow = panel(page).getByRole("button",{name:"Povolit jednou",exact:true});
  await allow.waitFor({state:"visible"});
  await page.waitForFunction(button=>{
    if(document.querySelector("#offline-status").dataset.cache!=="ready") return false;
    if(!button.isConnected || button.disabled || !button.getClientRects().length) return false;
    button.click();
    return true;
  },await allow.elementHandle());
  assert.match(await panel(page).innerText(),/Jádro je připravené/);
  await runner.bringToFront();
  await runner.waitForFunction(()=>document.visibilityState==="visible" && document.querySelector("#runtime-status").dataset.state==="ready" && !document.querySelector("#prepare").disabled);
  await czechHelp(runner);await ask(runner,"engine");await choose(runner,"Zjistit stav…");await choose(runner,"Povolit jednou");assert.match(await panel(runner).innerText(),/Engine je připravený/);
  assert.equal(await runner.locator("#model-load").isEnabled(),false);assert.equal(requests.length,before);assert.deepEqual(errors,[]);noUnexpected(requests,isolated.url);
});

test("10 accessibility: modal labeling, keyboard focus containment and touch targets",async t=>{
  const {page}=await open(t,{width:320,height:568});await help(page);const d=panel(page);
  assert.equal(await d.getAttribute("aria-labelledby"),"assistant-title");assert.equal(await d.locator("#assistant-title").innerText(),"Sentinel Assistant");
  for(let i=0;i<20;i++){await page.keyboard.press("Tab");assert.ok(await d.evaluate(n=>n.contains(document.activeElement)||document.activeElement===document.body));}
  const sizes=await d.locator("button").evaluateAll(els=>els.map(e=>({label:e.textContent,h:e.getBoundingClientRect().height})));assert.ok(sizes.every(x=>x.h>=44),JSON.stringify(sizes));
  assert.equal(await page.locator("#assistant-question").getAttribute("autocomplete"),"off");assert.equal(await page.locator("#assistant-question").getAttribute("spellcheck"),"false");
});

test("floating Help reacts to new controls at the anchor without a window resize",async t=>{
  const {page}=await open(t,{width:390,height:844});
  const launch=page.locator("#assistant-open");
  const shown=()=>page.evaluate(()=>getComputedStyle(document.getElementById("assistant-open")).visibility==="visible");
  for(let i=0;i<15;i++){
    await page.evaluate(i=>scrollTo(0,i*100),i);
    await pause(page);
    if(await shown())break;
  }
  assert.ok(await shown());
  await launch.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const obstacle=document.createElement("button");
    obstacle.id="overlap-test";
    obstacle.style.cssText="position:fixed;left:"+rect.left+"px;top:"+rect.top+"px;width:40px;height:40px";
    document.body.append(obstacle);
  });
  await launch.waitFor({state:"hidden",timeout:2500});
  await page.locator("#overlap-test").evaluate(el=>el.hidden=true);
  await launch.waitFor({state:"visible",timeout:2500});
});
