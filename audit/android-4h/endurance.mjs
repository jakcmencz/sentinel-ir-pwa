import {execFileSync} from "node:child_process";
import fs from "node:fs";
const URL = process.env.ANDROID_AUDIT_URL; if(!URL||!URL.startsWith("http://127.0.0.1:"))throw Error("Local test origin required");
const BUILD = process.env.ANDROID_AUDIT_BUILD;
const ownOrigin = new globalThis.URL(URL).origin;
const PKG = "com.brave.browser";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const adb = (...args) => execFileSync("adb",args,{timeout:30000,maxBuffer:8*1024*1024}).toString().trim();
const screen = name => { try {fs.writeFileSync("evidence/"+name+".png",execFileSync("adb",["exec-out","screencap","-p"],{timeout:10000,maxBuffer:8*1024*1024}));} catch(e){console.log("Screenshot failed",e.message)} };
const dump = () => {try{adb("shell","uiautomator","dump","/sdcard/window.xml");return adb("shell","cat","/sdcard/window.xml");}catch{return "";}};
const nodes = xml=>[...xml.matchAll(/<node\b[^>]+>/g)].map(m=>{let a=Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(x=>[x[1],x[2]])); return {label:a.text||a["content-desc"],bounds:a.bounds,id:a["resource-id"],cls:a.class};});
function nativeTap(node){const v=node.bounds.match(/\d+/g).map(Number);adb("shell","input","tap",String(Math.round((v[0]+v[2])/2)),String(Math.round((v[1]+v[3])/2)));}
function launch(){adb("shell","am","start","-a","android.intent.action.VIEW","-d",URL,"-p",PKG);}
let ws, rid=0, pending=new Map(), failures=[];
async function cdp(method,params={}){return new Promise((resolve,reject)=>{let id=++rid;let t=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method));},30000);pending.set(id,{resolve:x=>{clearTimeout(t);resolve(x)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method,params}));});}
async function evalJS(expression){const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
async function connect(){
  const raw=adb("shell","cat","/proc/net/unix");
  let sockets=[...raw.matchAll(/@([^\s]*devtools_remote[^\s]*)/g)].map(m=>m[1]).filter(x=>!x.includes("webview"));
  for (const sock of [...new Set(sockets)]) {
    try {
      adb("forward","tcp:9222","localabstract:"+sock);
      const list=await (await fetch("http://127.0.0.1:9222/json/list",{signal:AbortSignal.timeout(2000)})).json();
      const p=list.find(x=>x.type==="page"&&x.url.startsWith(URL));
      if(!p) continue;
      ws?.close(); ws=new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((resolve,reject)=>{let t=setTimeout(()=>reject(Error("WS timeout")),4000);ws.addEventListener("open",()=>{clearTimeout(t);resolve()},{once:true});ws.addEventListener("error",()=>{clearTimeout(t);reject(Error("WS error"))},{once:true});});
      ws.addEventListener("message",e=>{let m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){let p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}
      if(m.method==="Page.javascriptDialogOpening"){dialogs.push(m.params.message);cdp("Page.handleJavaScriptDialog",{accept:/Discard the current ZIP analysis/.test(m.params.message)}).catch(e=>console.log("dialog",e.message));}
      if(offline&&m.method==="Network.requestWillBeSent"&&/^https?:/.test(m.params.request.url))requests.push(m.params.request.url);
      if(offline&&m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.text);
    });
    await cdp("Page.enable"); await cdp("Network.enable");await cdp("Runtime.enable");
      return true;
    } catch(e) {console.log("connect",sock,e.message);}
  }
  return false;
}
async function waitFor(fn,ms=20000){let end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e.message;}await sleep(600);}throw Error("Timed out. Last: "+String(last));}
function must(x,msg){if(!x)throw Error(msg);}
async function step(name,fn){try{await fn(); console.log("PASS:",name);screen(name.replace(/\W+/g,"-"));}catch(e){console.log("FAIL:",name,e.message);failures.push(name+": "+e.message);screen("FAIL-"+name.replace(/\W+/g,"-"));}}
async function tap(sel,label){
  await evalJS(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({block:"center",inline:"center"}); true`);
  await sleep(900);
  let xml=nodes(dump());
  let n=xml.find(n=>n.label===label&&n.bounds&&n.bounds!=="[0,0][0,0]");
  if(n){nativeTap(n);console.log("Native ADB tap:",label);}
  else {
    let a=await evalJS(`(()=>{let r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[a]}); await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    console.log("Android CDP touch:",label);
  }
  await sleep(900);
}
async function openReady(){
  launch();
  let launcherRecoveries=0;
  for(let i=0;i<30;i++){
    await sleep(1500);
    if(await connect()){await sleep(900);const promo=nodes(dump()).find(n=>n.id==="com.brave.browser:id/tvNotNow"&&n.label==="Not now");if(promo){nativeTap(promo);await sleep(1300);continue}return}
    let ui=nodes(dump());
    console.log("Brave UI:",ui.filter(x=>x.label).map(x=>x.label).join(" | ").slice(0,2000));
    // Only the disposable emulator home launcher (not Brave or PWA) may
    // have an ANR overlay after boot. Dismiss its observed Close app control.
    // Retry at most twice; this is infrastructure recovery, not an app PASS.
    if(ui.some(x=>/^Pixel Launcher (?:isn't responding|is not responding)$/i.test(x.label||""))){
      const close=ui.find(x=>x.label==="Close app"&&x.bounds);
      if(!close||launcherRecoveries>=2)throw Error("Pixel Launcher ANR persisted after bounded recovery");
      screen("launcher-anr-"+launcherRecoveries);
      nativeTap(close);launcherRecoveries++;console.log("Closed unresponsive emulator Pixel Launcher",launcherRecoveries);
      await sleep(2500);launch();continue;
    }
    // First-run UI of the disposable emulator; decline optional sharing.
    if(ui.some(x=>x.label==="Set Brave as your default browser app?")) {
      let brave=ui.find(x=>x.label==="Brave"); if(brave){console.log("Select Brave:",brave.bounds);nativeTap(brave);}
      await sleep(500);
      let set=nodes(dump()).find(x=>x.label==="Set as default"); if(set){console.log("Confirm default:",set.bounds);nativeTap(set);}
      await sleep(1500);continue;
    }
    let n=ui.find(x=>/^(Not now|No thanks|Skip|Maybe later|Continue|Get started|Start browsing|Done|Accept and continue|No, thanks|Dismiss|Cancel)$/i.test(x.label||""));
    if(n){console.log("Onboarding tap:",n.label,n.bounds);nativeTap(n);await sleep(1200);continue;}
    if(i%4===3)launch();
  }
  throw Error("Could not reach Brave page via Android DevTools. See screenshots.");
}
import {join,resolve} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {createHash} from "node:crypto";
const fixtureDir=resolve(process.argv[2]||"fixtures"), shard=Number(process.argv[3]||0), shardCount=Number(process.argv[4]||1);
const {cases}=JSON.parse(fs.readFileSync(join(fixtureDir,"manifest.json"),"utf8"));
const mine=cases.filter((_,i)=>i%shardCount===shard);
const results=[],requests=[],errors=[],dialogs=[];
let offline=false, build="", version="";
const pageInfo=()=>evalJS("({build:document.querySelector('#app-build')?.textContent,online:navigator.onLine,brave:!!navigator.brave,cache:document.querySelector('#offline-status')?.dataset.cache,ua:navigator.userAgent})");
const click=id=>evalJS("(()=>{const e=document.getElementById("+JSON.stringify(id)+");if(!e||e.disabled||e.hidden)return false;e.click();return true})()");
const visible=id=>evalJS("(()=>{const e=document.getElementById("+JSON.stringify(id)+");return !!e&&!e.hidden&&!e.disabled&&e.getClientRects().length>0})()");
const terminal=()=>waitFor(()=>evalJS("(()=>{const d=document.querySelector('#archive-panel').dataset;return d.state==='error'||d.state==='done'&&d.scan!=='running'})()"),150000);
async function installDownloadObserver(){
  // Instrument app-generated Blob exports in the audit browser only. This
  // is not a native Downloads UI test; those are run separately.
  await evalJS("(()=>{if(window.__zipAuditHook)return true;window.__zipAuditHook=true;window.__zipAuditReports=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=function(b){const u=create(b);if(b.type==='application/json')b.text().then(text=>window.__zipAuditReports.push({u,text}));return u};const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download&&this.href.startsWith('blob:')&&/^sentinel-ir-zip-/.test(this.download))return;return click.call(this)};return true})()");
}
async function report(id){
  if(!(await visible(id)))return null;
  await evalJS("window.__zipAuditReports=[];true");
  must(await click(id),"Export button unavailable "+id);
  await waitFor(()=>evalJS("window.__zipAuditReports.length>0"),8000);
  const raw=await evalJS("window.__zipAuditReports[0].text");
  return JSON.parse(raw);
}
async function snapshot(){
 const s=await evalJS("(()=>{let p=document.querySelector('#archive-panel');return {state:p.dataset.state,scan:p.dataset.scan,status:document.querySelector('#archive-status').textContent,summary:document.querySelector('#archive-summary').innerText}})()");
 s.report=await report("archive-download-report");return s;
}
async function injectFile(c, inputId="archive-input"){
 const bytes=fs.readFileSync(join(fixtureDir,c.file));
 must(bytes.length===c.bytes&&createHash("sha256").update(bytes).digest("hex")===c.sha256,"Fixture integrity mismatch "+c.id);
 must(bytes.length<=17*1024*1024,"Unexpectedly large synthetic fixture");
 await evalJS("window.__zipAuditChunks=[];true");
 for(let i=0;i<bytes.length;i+=65536){
   const b64=bytes.subarray(i,i+65536).toString("base64");
   await evalJS("window.__zipAuditChunks.push(Uint8Array.from(atob("+JSON.stringify(b64)+"),c=>c.charCodeAt(0)));true");
 }
 await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File(window.__zipAuditChunks,"+JSON.stringify(c.file.split("/").pop())+",{type:'application/zip'}));window.__zipAuditChunks=[];const e=document.getElementById("+JSON.stringify(inputId)+");e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
 if(inputId==="archive-input")await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.state!=='idle'"),12000);
}
function save(){
 fs.mkdirSync("evidence",{recursive:true});
 fs.writeFileSync("evidence/zip-results.json",JSON.stringify({platform:"Android API 33 actual Brave (emulator)",build,version,offline,shard,shardCount,fixtureCount:mine.length,fixtureInjection:"synthetic File through actual app ZIP input via Android browser CDP",exports:"actual app-generated Blob JSON, native download separately tested",results,requests,errors,dialogs},null,2));
}
async function prepareOffline(){
 console.log("Android SDK",adb("shell","getprop","ro.build.version.sdk"),"ABI",adb("shell","getprop","ro.product.cpu.abilist"));
 version=adb("shell","dumpsys","package",PKG).match(/versionName=[^\n]+/)?.[0]||"unknown";
 await openReady();
 await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
 let info=await pageInfo();must(info.build===BUILD&&info.online&&info.brave,"Wrong online build or no Brave");build=info.build;
 console.log("ONLINE",JSON.stringify(info));
 if(process.env.AUDIT_SERVER_PID){
   // Positive warm-cache load succeeded. Stop the local patched-build
   // server and remove Android's reverse TCP mapping before offline restart.
   process.kill(Number(process.env.AUDIT_SERVER_PID),"SIGTERM");
   await waitFor(async()=>{try{await fetch(URL,{signal:AbortSignal.timeout(1000)});return false}catch{return true;}},10000);
   adb("reverse","--remove","tcp:"+new globalThis.URL(URL).port);
   console.log("Patched origin server stopped and reverse mapping removed");
 }
 adb("shell","cmd","connectivity","airplane-mode","enable");
 adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");
 await waitFor(()=>evalJS("!navigator.onLine"),30000);
 let radio={airplane:adb("shell","settings","get","global","airplane_mode_on"),wifi:adb("shell","settings","get","global","wifi_on"),mobileDataPreference:adb("shell","settings","get","global","mobile_data")};
 must(radio.airplane==="1"&&radio.wifi==="0","Android OS radio state not offline");offline=true;
 ws.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();
 await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
 info=await pageInfo();must(info.build===BUILD&&!info.online&&info.brave,"Cold start not actually offline");offline=true;
 console.log("OFFLINE",JSON.stringify({radio,info}));screen("offline-start");
 await installDownloadObserver();
}
const fixture=id=>cases.find(c=>c.id===id);
const getText=id=>evalJS("document.getElementById("+JSON.stringify(id)+").textContent");
async function clearArchive(){
  for(let i=0;i<3&&await visible("archive-clear");i++){await click("archive-clear");await sleep(100);}
  await waitFor(()=>evalJS("['idle','error'].includes(document.querySelector('#archive-panel').dataset.state)"));
}
async function autoCheck(yes){await evalJS("(()=>{const e=document.getElementById('archive-auto');e.checked="+yes+";e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");}
async function openZip(id,auto=true){
  await clearArchive();await autoCheck(auto);await injectFile(fixture(id));await terminal();
  must(await evalJS("document.querySelector('#archive-panel').dataset.state==='done'"),"ZIP inventory failed "+id);
}
async function waitIntegrity(){
  await waitFor(()=>evalJS("!document.getElementById('archive-integrity-summary').hidden"),100000);
}
async function verify(id,counts,auto=false){
  await openZip(id,auto);
  const old=await report("archive-download-agent");
  must(await click("archive-integrity-run"),"Verify disabled");await waitIntegrity();
  const safe=await report("archive-download-agent"),full=await report("archive-download-report");
  must(safe&&full,"Integrity report missing");
  must(safe.analysisId===full.analysisId&&safe.revision===full.revision,"Report identity differs");
  if(old){must(old.analysisId===safe.analysisId&&safe.revision>old.revision,"Checksum revision stale");}
  must(full.integrity.archiveSha256===fixture(id).sha256,"Whole ZIP hash wrong");
  must(!safe.integrity.publisherVerified,"False publisher trust");
  for(const [k,v] of Object.entries(counts))must(full.integrity.counts[k]===v&&safe.integrity.counts[k]===v,k+" expected "+v+" actual "+JSON.stringify(full.integrity.counts));
  must(!/[0-9a-f]{64}|SYNTHETIC_CANARY|private-SYNTHETIC_CANARY/.test(JSON.stringify(safe)),"Agent export privacy leak");
  return {counts:full.integrity.counts,analysisId:safe.analysisId,revision:safe.revision};
}
async function chooseComparison(a,b){
  await evalJS("document.getElementById('compare-panel').open=true;true");
  await injectFile(fixture(a),"compare-before");await injectFile(fixture(b),"compare-after");
}
async function compare(a,b,expect){
  await chooseComparison(a,b);
  must(await click("compare-start"),"compare disabled");
  await waitFor(()=>evalJS("document.getElementById('compare-panel').dataset.comparison==='complete'"),120000);
  const summary=await getText("compare-summary");
  for(const wanted of expect)must(summary.includes(wanted),"Missing "+wanted+" in "+summary);
  return summary;
}
const metrics=[];
async function memory(label){
  let heap=null,pssKiB=null,raw="";
  try{const h=await cdp("Runtime.getHeapUsage");heap={used:h.usedSize,total:h.totalSize};}catch{}
  try{
    raw=adb("shell","dumpsys","meminfo",PKG);
    const values=[...raw.matchAll(/TOTAL PSS:\s*([\d,]+)/g)].map(m=>Number(m[1].replace(/,/g,"")));
    if(values.length)pssKiB=values.reduce((a,b)=>a+b,0);
    fs.writeFileSync("evidence/mem-"+label.replace(/\W+/g,"-")+".txt",raw);
  }catch(e){console.log("Memory sample unavailable:",e.message);}
  const row={label,heap,bravePackagePssKiB:pssKiB};metrics.push(row);console.log("MEM",JSON.stringify(row));return row;
}
async function freshEditor(){
  await evalJS("(()=>{const e=document.getElementById('source');e.value='const STRESS_DRAFT_CANARY = 123;';e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
  return await evalJS("document.getElementById('source').value");
}


async function tapSelector(selector){
  const pt=await evalJS("(()=>{const e=document.querySelector("+JSON.stringify(selector)+");if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
  must(pt,"Missing control "+selector);
  await sleep(350);
  const visualPt=await evalJS("(()=>{const e=document.querySelector("+JSON.stringify(selector)+"),r=e.getBoundingClientRect(),v=visualViewport;return {x:(r.left+r.width/2-v.offsetLeft)*v.scale,y:(r.top+r.height/2-v.offsetTop)*v.scale}})()");
  await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[visualPt]});
  await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}
async function tapLabel(label){
  // Wait for the consent screen and keyboard animation before one real tap.
  // Never synthesize a click or retry consent automatically.
  let previous, found;
  try {
    await waitFor(async()=>{
      const pt=await evalJS(`(()=>{
        const btn=[...document.querySelectorAll('#assistant-panel[open] .sa-choices button')].find(e=>e.textContent.trim()===${JSON.stringify(label)});
        if(!btn||btn.disabled)return null;
        btn.scrollIntoView({block:'nearest'});
        const r=btn.getBoundingClientRect(),v=visualViewport,x=r.left+r.width/2,y=r.top+r.height/2;
        if(!btn.contains(document.elementFromPoint(x,y)))return null;
        return {x:(x-v.offsetLeft)*v.scale,y:(y-v.offsetTop)*v.scale};
      })()`);
      const stable=pt&&previous&&Math.abs(pt.x-previous.x)<1&&Math.abs(pt.y-previous.y)<1;
      previous=pt;
      if(stable)found=pt;
      return stable;
    },12000);
  }catch(error){
    console.log("Choice unavailable",label,await evalJS("JSON.stringify([...document.querySelectorAll('#assistant-panel .sa-choices button')].map(b=>b.textContent))"));
    throw error;
  }
  await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[found]});await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}

const DURATION=4*60*60*1000;
let started=0, cycles=0;
const draftFor=n=>"const ordinaryAuditDraft"+n+" = "+n+";";
const state=()=>evalJS("document.querySelector('#result-panel').dataset.state");
async function editorCycle(n){
 const draft=draftFor(n);
 await evalJS("(()=>{const e=document.getElementById('source');e.value="+JSON.stringify(draft)+";e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
 await tapSelector("#analyze-button");
 await waitFor(async()=>await state()==="done",30000);
 must(await evalJS("document.getElementById('source').value")===draft,"Editor draft changed");
 return draft;
}
async function assistantCycle(n){
 await evalJS("scrollTo(0,0);true");await sleep(250);
 await tapSelector(".assistant-help");await waitFor(()=>evalJS("document.querySelector('#assistant-panel').open"));
 const before=await evalJS("visualViewport.height");
 await tapSelector("#assistant-question");await sleep(1200);
 let keyboard=await evalJS("(()=>{const r=document.querySelector('#assistant-question').getBoundingClientRect(),b=document.querySelector('#assistant-panel .sa-form button').getBoundingClientRect(),v=visualViewport;return {height:v.height,top:v.offsetTop,input:r.bottom,send:b.bottom,focused:document.activeElement.id}})()");
 if(keyboard.input>keyboard.top+keyboard.height+2||keyboard.send>keyboard.top+keyboard.height+2){
   console.log("IME_INITIAL_CLIP",n,JSON.stringify(keyboard));
   keyboard=await waitFor(async()=>{const k=await evalJS("(()=>{const v=visualViewport;return {height:v.height,top:v.offsetTop,input:document.querySelector('#assistant-question').getBoundingClientRect().bottom,send:document.querySelector('#assistant-panel .sa-form button').getBoundingClientRect().bottom,focused:document.activeElement.id}})()");return Math.max(k.input,k.send)<=k.height+k.top+2?k:null},4000);
 }
 const ime=adb("shell","dumpsys","input_method").match(/mInputShown=\w+/g)||[];
 must(keyboard.focused==="assistant-question","Composer not focused");
 must(keyboard.height<before-40||ime.includes("mInputShown=true"),"Native keyboard not shown");
 must(keyboard.input<=keyboard.top+keyboard.height+2&&keyboard.send<=keyboard.top+keyboard.height+2,"Composer obstructed by keyboard "+JSON.stringify(keyboard));
 const query=n%2?"airplane":"zip";
 adb("shell","input","text",query);
 await waitFor(()=>evalJS("document.querySelector('#assistant-question').value==="+JSON.stringify(query)));
 adb("shell","input","keyevent","66");
 const heading=await waitFor(()=>evalJS("(()=>{const h=document.querySelector('#assistant-panel h2').textContent;return /airplane mode|Open a ZIP project|režim letadla|Jak otevřít ZIP/.test(h)?h:null})()"),12000);
 if((adb("shell","dumpsys","input_method").match(/mInputShown=\w+/g)||[]).includes("mInputShown=true")) { adb("shell","input","keyevent","4"); await sleep(350); }
 if(await evalJS("document.querySelector('#assistant-panel').open")){
   await tapSelector("#assistant-panel .sa-close");await waitFor(()=>evalJS("!document.querySelector('#assistant-panel').open"));
 }
 must(await evalJS("document.querySelector('#assistant-question').value===''"),"Question retained");
 return {heading,keyboard};
}
async function permissionCycle(n){
 must(await evalJS("document.querySelector('#local-ai-status').dataset.state==='locked'"),"AI unexpectedly unlocked");
 await tapSelector("#enable-ai");await waitFor(()=>evalJS("document.querySelector('#permission-dialog').open"));
 must(await evalJS("document.querySelector('#permission-accept').disabled&&!document.querySelector('#permission-check').checked"),"Permission preselected");
 await tapSelector("#permission-decline");await waitFor(()=>evalJS("!document.querySelector('#permission-dialog')?.open"));
 must(await evalJS("document.querySelector('#local-ai-status').dataset.state==='locked'"),"AI unlocked after refusal");
 return "AI declined; core remains available";
}
async function consentRestartCheck(){
 // The native swipe can still be coasting. Measure a stationary visual viewport
 // before scrolling, and verify a single trusted tap actually hit the MCP control.
 const viewport="JSON.stringify([scrollX,scrollY,visualViewport.pageTop,visualViewport.height,innerHeight])";
 let last="",stable=0;
 await waitFor(async()=>{const v=await evalJS(viewport);stable=v===last?stable+1:0;last=v;return stable>=2},12000);
 await evalJS(`(()=>{
   const el=document.querySelector('#enable-mcp');
   el.scrollIntoView({block:'center',behavior:'instant'});
   window.__mcpTap=[];
   for(const name of ['touchstart','click'])document.addEventListener(name,e=>window.__mcpTap.push({name,id:e.target.id,hit:el.contains(e.target),trusted:e.isTrusted}),{capture:true,once:true});
   return true;
 })()`);
 const measure=`(()=>{const e=document.querySelector('#enable-mcp'),v=visualViewport,r=e.getBoundingClientRect();
 const x=r.left+r.width/2,y=r.top+r.height/2;
 if(e.disabled||!e.contains(document.elementFromPoint(x,y))||x<v.offsetLeft||y<v.offsetTop||x>v.offsetLeft+v.width||y>v.offsetTop+v.height)return null;
 return {x:(x-v.offsetLeft)*v.scale,y:(y-v.offsetTop)*v.scale}})()`;
 let prev;
 const point=await waitFor(async()=>{const p=await evalJS(measure);const fixed=p&&prev&&Math.abs(p.x-prev.x)<0.5&&Math.abs(p.y-prev.y)<0.5;prev=p;return fixed?p:null},12000);
 await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
 await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
 try{
   await waitFor(()=>evalJS("!!document.querySelector('#permission-dialog')?.open"),8000);
   must(await evalJS("window.__mcpTap.some(e=>e.name==='click'&&e.hit&&e.trusted)"),"No trusted MCP click");
 }catch(e){
   console.log("MCP_TAP_DIAGNOSTIC",JSON.stringify({point,after:await evalJS(measure),events:await evalJS("window.__mcpTap")}));
   screen("MCP-tap-"+cycles);throw e;
 }
 await tapSelector("#permission-check");await waitFor(()=>evalJS("!document.querySelector('#permission-accept').disabled"));
 await tapSelector("#permission-accept");await waitFor(()=>evalJS("!document.querySelector('#permission-dialog')?.open"));
 const visible=await evalJS("document.querySelector('#copy-mcp-command').getClientRects().length>0");
 must(visible,"MCP setup not unlocked");
 const info=await restart();
 must(await evalJS("document.querySelector('.mcp-integration').getClientRects().length===0"),"MCP permission survived offline cold restart");
 return info;
}
async function auditRotation(n){
 adb("shell","settings","put","system","accelerometer_rotation","0");
 adb("shell","settings","put","system","user_rotation","1");
 try{
  await waitFor(()=>evalJS("innerWidth>innerHeight"),12000);
  await tapSelector(".assistant-help");await waitFor(()=>evalJS("document.querySelector('#assistant-panel').open"));
  const geo=await evalJS("(()=>{const r=document.querySelector('#assistant-panel').getBoundingClientRect(),v=visualViewport;return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:v.width,height:v.height,x:v.offsetLeft,y:v.offsetTop}})()");
  must(geo.left>=geo.x-2&&geo.right<=geo.x+geo.width+2&&geo.top>=geo.y-2&&geo.bottom<=geo.y+geo.height+2,"Landscape assistant clipped "+JSON.stringify(geo));
  await tapSelector("#assistant-panel .sa-close");await waitFor(()=>evalJS("!document.querySelector('#assistant-panel').open"));
  return geo;
 }finally{adb("shell","settings","put","system","user_rotation","0");await waitFor(()=>evalJS("innerHeight>innerWidth"),12000);}
}
async function restart(){
 await clearArchive();
 ws.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();
 await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
 const info=await pageInfo();must(info.build===BUILD&&!info.online&&info.brave,"Offline cold restart failed "+JSON.stringify(info));
 await installDownloadObserver();return info;
}
function persist(){
 fs.writeFileSync("evidence/android-four-hour.json",JSON.stringify({platform:"Android API33 Brave emulator",build,version,offline,startedAt:started?new Date(started).toISOString():null,elapsedMs:started?Date.now()-started:0,durationTargetMs:DURATION,cycles,results,metrics,requests,errors,dialogs},null,2));
}
try{
 await prepareOffline();
 await memory("baseline");
 started=Date.now();console.log("SOAK_START",new Date(started).toISOString(),"durationMs",DURATION);
 while(Date.now()-started<DURATION){
  cycles++;const n=cycles,t=Date.now();let details={};
  try{
   details.permission=await permissionCycle(n);
   const draft=await editorCycle(n);
   details.assistant=await assistantCycle(n);
   if(n%4===0)details.rotation=await auditRotation(n);
   const count=n%3===0?1000:n%3===1?101:2;
   await openZip("benign-"+count);
   let batches=1;
   while(await visible("archive-resume")&&batches<12){must(await click("archive-resume"),"Continue unavailable");await terminal();batches++;}
   // The refusal must suppress the agent export, not the detailed report.
   await evalJS("window.__zipAuditReports=[];true");
   must(await click("archive-download-agent"),"Agent export unavailable");
   await waitFor(()=>evalJS("!!document.querySelector('#permission-dialog')?.open"),5000);
   must(await evalJS("!window.__zipAuditReports.length && document.querySelector('#permission-accept').disabled"),"Export before permission");
   if(n%6===0){
    await tapSelector("#permission-check");
    await waitFor(()=>evalJS("!document.querySelector('#permission-accept').disabled"));
    await tapSelector("#permission-accept");
   }else await tapSelector("#permission-decline");
   await waitFor(()=>evalJS("!document.querySelector('#permission-dialog')?.open"));
   must(await evalJS("!window.__zipAuditReports.length"),"Implicit export on permission decision");
   const ar=await report("archive-download-report");
   must(!JSON.stringify(ar).includes("export const item"),"Raw source in report");
   if(n%6===0){
    const safe=await report("archive-download-agent");
    must(safe.analysisId===ar.analysisId && safe.revision===ar.revision && safe.coverage.complete===count,"Stale agent report");
    must(!/code\/\d+\.js|export const item/.test(JSON.stringify(safe)),"Private path or source in agent summary");
    details.agent="confirmed and explicitly exported";
   }else must(await evalJS("document.querySelector('#local-ai-status').dataset.state==='locked'"),"AI unexpectedly enabled");
   must(ar?.coverage?.complete===count,"Unexpected complete ZIP coverage "+JSON.stringify(ar?.coverage));
   details.zip={count,batches,coverage:ar.coverage};
   must(await evalJS("document.getElementById('source').value")===draft,"ZIP changed editor");
   if(n%3===0){
    must(await click("archive-integrity-run"),"Verify unavailable");await waitIntegrity();
    const full=await report("archive-download-report");must(full.integrity.archiveSha256===fixture("benign-1000").sha256,"ZIP SHA mismatch");
    details.compare=await compare("benign-1000","benign-changed",["1 changed","999 same bytes"]);await click("compare-clear");
   }
   await clearArchive();details.offline=await pageInfo();must(!details.offline.online&&details.offline.cache==="ready","Offline cache not ready");
   // Background/foreground app and native scroll periodically.
   adb("shell","input","keyevent","3");await sleep(800);adb("shell","am","start","-a","android.intent.action.MAIN","-c","android.intent.category.LAUNCHER","-p",PKG);await sleep(1200);must(await connect(),"Brave foreground reconnect failed");
   adb("shell","input","swipe","540","1700","540","700","450");await sleep(350);
   adb("shell","input","swipe","540","700","540","1700","450");await sleep(350);
   if(n%6===0)details.restart=await consentRestartCheck();
   details.memory=await memory("cycle-"+n);
   results.push({cycle:n,status:"PASS",ms:Date.now()-t,details});
   console.log("CYCLE_PASS",n,JSON.stringify({ms:Date.now()-t,count,elapsedMs:Date.now()-started,memory:details.memory}));
  }catch(e){
   results.push({cycle:n,status:"FAIL",ms:Date.now()-t,error:String(e),details});
   console.log("CYCLE_FAIL",n,e.stack);persist();if(n<=12||n%20===0)screen("FAIL-cycle-"+n);if(results.slice(-3).filter(r=>r.status==="FAIL").length===3)throw Error("Three consecutive failures; stop and diagnose");
   try{adb("shell","settings","put","system","user_rotation","0");ws?.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);await installDownloadObserver();}catch(re){console.log("RECOVERY_FAIL",String(re));results.push({cycle:n,status:"RECOVERY_FAIL",error:String(re)});await sleep(10000);}
  }
  persist();
  if(n%10===1)screen("cycle-"+n);
 }
 console.log("SOAK_END",new Date().toISOString());
}catch(e){console.log(e.stack);results.push({status:"SETUP_FAIL",error:String(e)});screen("setup-failed");}
finally{
 persist();ws?.close();
 const elapsedMs=started?Date.now()-started:0;
 const pass=results.filter(x=>x.status==="PASS").length,fail=results.filter(x=>x.status!=="PASS").length;
 const external=requests.filter(u=>new globalThis.URL(u).origin!==ownOrigin).length;
 console.log("ANDROID_4H_SUMMARY",JSON.stringify({elapsedMs,cycles,pass,fail,external,errors:errors.length,build,version}));
 process.exit(elapsedMs<DURATION||pass===0||fail||errors.length||external?1:0);
}
