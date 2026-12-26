import {execFileSync} from "node:child_process";
import fs from "node:fs";
import {gunzipSync} from "node:zlib";
const URL = process.env.ANDROID_AUDIT_URL || "https://jakcmencz.github.io/sentinel-ir-pwa/";
const BUILD = process.env.ANDROID_AUDIT_BUILD || "706bdcc7";
const UPDATE_BUILD = process.env.ANDROID_UPDATE_BUILD;
const requests=[],errors=[],dialogs=[]; let offline=false;
const ownOrigin = new globalThis.URL(URL).origin;
const PKG = "com.brave.browser";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const adb = (...args) => execFileSync("adb",args,{timeout:30000,maxBuffer:8*1024*1024}).toString().trim();
const screen = name => { try {fs.writeFileSync("evidence/"+name+".png",execFileSync("adb",["exec-out","screencap","-p"],{timeout:10000,maxBuffer:8*1024*1024}));} catch(e){console.log("Screenshot failed",e.message)} };
const dump = () => {try{adb("shell","uiautomator","dump","/sdcard/window.xml");return adb("shell","cat","/sdcard/window.xml");}catch{return "";}};
const nodes = xml=>[...xml.matchAll(/<node\b[^>]+>/g)].map(m=>{let a=Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(x=>[x[1],x[2]])); return {label:a.text||a["content-desc"],bounds:a.bounds,id:a["resource-id"],cls:a.class};});
function nativeTap(node){const v=node.bounds.match(/\d+/g).map(Number);adb("shell","input","tap",String(Math.round((v[0]+v[2])/2)),String(Math.round((v[1]+v[3])/2)));}
function launch(){adb("shell","am","start","-a","android.intent.action.VIEW","-d",URL,"-p",PKG);}
let ws, rid=0, pending=new Map(), failures=[],allowDiscard=false;
async function cdp(method,params={}){return new Promise((resolve,reject)=>{let id=++rid;let t=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method));},15000);pending.set(id,{resolve:x=>{clearTimeout(t);resolve(x)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method,params}));});}
async function evalJS(expression){const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
async function connect(target=URL){
  const raw=adb("shell","cat","/proc/net/unix");
  let sockets=[...raw.matchAll(/@([^\s]*devtools_remote[^\s]*)/g)].map(m=>m[1]).filter(x=>!x.includes("webview"));
  for (const sock of [...new Set(sockets)]) {
    try {
      adb("forward","tcp:9222","localabstract:"+sock);
      const list=await (await fetch("http://127.0.0.1:9222/json/list",{signal:AbortSignal.timeout(2000)})).json();
      const p=list.find(x=>x.type==="page"&&x.url===target);
      if(!p) continue;
      ws?.close(); ws=new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((resolve,reject)=>{let t=setTimeout(()=>reject(Error("WS timeout")),4000);ws.addEventListener("open",()=>{clearTimeout(t);resolve()},{once:true});ws.addEventListener("error",()=>{clearTimeout(t);reject(Error("WS error"))},{once:true});});
      ws.addEventListener("message",e=>{let m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){let p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}
      if(m.method==="Page.javascriptDialogOpening"){dialogs.push({type:m.params.type,message:m.params.message,accepted:allowDiscard});console.log("AUDIT DIALOG",m.params.type,m.params.message,allowDiscard);cdp("Page.handleJavaScriptDialog",{accept:allowDiscard&&(m.params.type==="beforeunload"||/ZIP|archive|source|code/i.test(m.params.message))}).catch(e=>console.log("dialog",e.message));}
      if(m.method==="Network.requestWillBeSent"&&/^https?:/.test(m.params.request.url))requests.push({phase:offline?"offline":"online",url:m.params.request.url,postData:m.params.request.postData||""});
      if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.text);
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
    let a=await evalJS(`(()=>{let r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();const v=window.visualViewport;return {x:r.x+r.width/2-(v?.offsetLeft||0),y:r.y+r.height/2-(v?.offsetTop||0)};})()`);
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



const PROFILE=process.env.MODEL_PROFILE,FILENAME=process.env.MODEL_FILENAME,BYTES=Number(process.env.MODEL_BYTES);
if(!PROFILE||!FILENAME||!BYTES)throw Error("Missing pinned model profile");
const runner=URL+"local-models/?profile="+encodeURIComponent(PROFILE);
const radio=()=>({airplane:adb("shell","settings","get","global","airplane_mode_on"),wifi:adb("shell","settings","get","global","wifi_on"),mobileData:adb("shell","settings","get","global","mobile_data")});
const info=()=>evalJS("({model:document.querySelector('#model-status')?.textContent,runtime:document.querySelector('#runtime-status')?.dataset.state,online:navigator.onLine})");
const state=(id,value)=>evalJS("document.getElementById("+JSON.stringify(id)+")?.dataset.state==="+JSON.stringify(value));
async function go(url){await cdp("Page.navigate",{url});await sleep(1000);}

async function chooseNativeFile(selector="#model-file",label="Choose the saved .gguf file",filename=FILENAME,bytes=BYTES){
  await tap(selector==="#archive-input"?"label[for=\"archive-input\"]":selector,label);
  let rootOpened=false,downloadsTries=0;
  for(let i=0;i<24;i++){
    await sleep(900);
    let ui=nodes(dump());
    console.log("Picker UI",ui.filter(n=>n.label||n.id).map(n=>[n.label,n.id,n.cls].filter(Boolean).join(" / ")).join(" | ").slice(0,3500));
    let f=ui.find(n=>n.label===filename&&n.bounds);
    if(f){nativeTap(f);await sleep(1300);if(await evalJS(selector==="#model-file"?"document.getElementById('model-file').files?.[0]?.size==="+bytes:"document.querySelector('#archive-panel').dataset.state!=='idle'").catch(()=>false))return;continue;}
    let d=ui.find(n=>/^(Downloads|Download)$/i.test(n.label||"")&&n.bounds);
    if(d&&downloadsTries<2){nativeTap(d);downloadsTries++;await sleep(1000);continue;}
    let roots=ui.find(n=>/^(Show roots|Open navigation drawer|Show navigation drawer|Browse files)$/i.test(n.label||"")&&n.bounds);
    if(roots&&!rootOpened){nativeTap(roots);rootOpened=true;await sleep(900);continue;}
    let files=ui.find(n=>/^(Files|File manager|Documents|Browse)$/i.test(n.label||"")&&n.bounds);
    if(files){nativeTap(files);await sleep(1000);continue;}
    let android=ui.find(n=>/^(Pixel 6|Android SDK built for x86_64|Internal storage|Internal shared storage)$/i.test(n.label||"")&&n.bounds);
    if(android){nativeTap(android);await sleep(1000);continue;}
    if(await evalJS(selector==="#model-file"?"document.getElementById('model-file').files?.[0]?.size==="+bytes:"document.querySelector('#archive-panel').dataset.state!=='idle'").catch(()=>false))return;
  }
  throw Error("Native Android picker could not select "+filename);
}
const memorySamples=[];
function memory(label){
 try{
   const mem=adb("shell","dumpsys","meminfo","--package",PKG),guest=adb("shell","cat","/proc/meminfo");
   try{fs.writeFileSync("evidence/cpu-"+label+".txt",adb("shell","dumpsys","cpuinfo"));}catch{}
   fs.writeFileSync("evidence/mem-"+label+".txt",mem+"\n\n"+guest);
   const pss=mem.split("\n").filter(x=>/TOTAL PSS|TOTAL RSS|TOTAL SWAP PSS|Total PSS by process|Total RSS by process/.test(x)).slice(0,30);
   const free=guest.split("\n").filter(x=>/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/.test(x));
   memorySamples.push({label,pss,free});console.log("MEMORY",label,JSON.stringify({pss,free}));
 }catch(e){console.log("Memory snapshot unavailable",label,e.message);}
}
async function outcome(){await waitFor(()=>evalJS("!document.querySelector('#output').hidden"),140000);return evalJS("({status:document.querySelector('#review-status').textContent,output:document.querySelector('#output').textContent})");}
const focus=async target=>{
  await waitFor(()=>connect(target),30000);try{await cdp("Page.bringToFront");}catch(e){console.log("BringToFront",e.message)}await sleep(800);
  if(await evalJS("document.visibilityState==='visible'"))return;
  // Native browser UI fallback when Android's CDP bring-to-front does not select a tab.
  adb("shell","input","swipe","520","400","520","1500","250");await sleep(500);
  let ui=nodes(dump());console.log("Tab UI",ui.filter(x=>x.label).map(x=>x.label).join(" | ").slice(0,2000));
  const switcher=ui.find(n=>/tab_switcher_button|tab_switcher/.test(n.id||"")&&n.bounds)||ui.find(n=>/^(Switch tabs|Tabs|Open tabs|Tab switcher)/i.test(n.label||"")&&n.bounds);
  if(!switcher)throw Error("Cannot switch to target tab natively");nativeTap(switcher);await sleep(700);ui=nodes(dump());console.log("Tab cards",ui.filter(x=>x.label).map(x=>x.label).join(" | ").slice(0,3000));const marker=target===URL?/Local code analysis/i:/Offline local models/i;const card=ui.find(n=>marker.test(n.label||"")&&n.bounds);if(!card)throw Error("Could not find exact page in tab switcher");nativeTap(card);await waitFor(()=>evalJS("document.visibilityState==='visible'"),15000);
};

async function reloadConfirmed(){
  const token="test-reload-"+Math.random();
  await evalJS("window.__sixReloadToken="+JSON.stringify(token));
  allowDiscard=true;
  try{await cdp("Page.reload");await waitFor(()=>evalJS("window.__sixReloadToken!=="+JSON.stringify(token)+"&&document.readyState==='complete'"),90000);}finally{allowDiscard=false;}
}
const canary="SIXAUDIT_PRIVATE_26D0AF5B";
const source='const privateValue = "'+canary+'";\nfetch("https://example.invalid/"+privateValue);';
const badSource="function test(";
const snapshots={}; let corruptedKey, clockScript;
const ready=()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'");
const sourceUI=()=>evalJS("({risk:document.querySelector('#risk-pill').textContent.trim(),signals:document.querySelector('#signal-count').textContent.trim(),warning:document.querySelector('#incomplete-warning').hidden?null:document.querySelector('#incomplete-warning').textContent,ir:document.querySelector('#ir-output').textContent})");
async function analyze(text){
  await evalJS("(()=>{const e=document.querySelector('#source');e.value="+JSON.stringify(text)+";e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
  await tap("#analyze-button","Analyze locally");
  await waitFor(()=>evalJS("document.querySelector('#cancel-analysis').hidden && document.querySelector('#risk-pill').textContent.trim()!=='Out of date' && !document.querySelector('#analyze-button').disabled"),60000);
  const a=await sourceUI();console.log("SOURCE",JSON.stringify({risk:a.risk,signals:a.signals,warning:a.warning,irLength:a.ir.length}));return a;
}
async function scanPrivate(label){
 const found=await evalJS(`(async()=>{const marker="SIXAUDIT_PRIVATE_26D0AF5B";let out={local:[],session:[],cache:[],idb:[],databases:[],opfs:[]};if(navigator.storage?.getDirectory){const root=await navigator.storage.getDirectory();async function list(dir,prefix=""){for await(const [name,handle]of dir.entries()){if(handle.kind==="directory")await list(handle,prefix+name+"/");else out.opfs.push(prefix+name)}}await list(root)}for(const [name,st] of [["local",localStorage],["session",sessionStorage]])for(let i=0;i<st.length;i++){let k=st.key(i);if((k+" "+st.getItem(k)).includes(marker))out[name].push(k)}for(const n of await caches.keys()){let c=await caches.open(n);for(const q of await c.keys()){let r=await c.match(q);if(q.url.includes(marker)||((r.headers.get("content-type")||"").match(/text|javascript|json|xml/)&& (await r.text()).includes(marker)))out.cache.push(q.url)}}if(indexedDB.databases){for(const dbinfo of await indexedDB.databases()){if(!dbinfo.name)continue;out.databases.push(dbinfo.name);let db=await new Promise((ok,no)=>{const a=indexedDB.open(dbinfo.name);a.onsuccess=()=>ok(a.result);a.onerror=()=>no(a.error)});for(const name of db.objectStoreNames){let items=await new Promise((ok,no)=>{const a=db.transaction(name).objectStore(name).getAll();a.onsuccess=()=>ok(a.result);a.onerror=()=>no(a.error)});if(JSON.stringify(items).includes(marker))out.idb.push(dbinfo.name+":"+name)}db.close()}}return out})()`);
 console.log("PRIVACY",label,JSON.stringify(found));must(!found.local.length&&!found.session.length&&!found.cache.length&&!found.idb.length&&!found.opfs.length,"Synthetic private marker persisted in app storage");
 const leak=requests.filter(r=>(r.url+" "+r.postData).includes(canary));must(!leak.length,"Synthetic private marker in observed request");
}
async function safeStep(name,fn){await step(name,fn);}
try {
 await safeStep("01 online install and version verification",async()=>{await openReady();await waitFor(ready,120000);must(await evalJS("!!navigator.brave&&navigator.onLine&&document.querySelector('#app-build').textContent==="+JSON.stringify(BUILD)),"Wrong build/browser");});
 if(failures.length)throw Error(failures.join("; "));
 await safeStep("02 online static analysis and privacy storage",async()=>{snapshots.online=await analyze(source);must(Number(snapshots.online.signals)>0&&!snapshots.online.warning,"Expected parsed risk");await scanPrivate("online");});
 await safeStep("03 prepare optional engine and refuse wrong model file",async()=>{await evalJS("(()=>{const s=document.querySelector('#offline-model-choice');s.value="+JSON.stringify(PROFILE)+";s.dispatchEvent(new Event('change'));return true})()");await tap("#open-local-models","Open model");await focus(runner);await waitFor(()=>state("runtime-status","unavailable"),60000);await tap("#prepare","Prepare offline model engine");await waitFor(()=>state("runtime-status","ready"),150000);await chooseNativeFile("#model-file","Choose the saved .gguf file","corrupt-qwen3.gguf",BYTES);await tap("#model-load","Verify and load model");await waitFor(()=>state("model-status","error"),180000);const m=await info();console.log("CORRUPT MODEL",JSON.stringify(m));must(/checksum does not match/i.test(m.model),"Corrupt same-size GGUF not rejected on checksum");await focus(URL);});
 await safeStep("04 airplane mode and offline parity",async()=>{await focus(URL);adb("reverse","--remove","tcp:4180");adb("shell","cmd","connectivity","airplane-mode","enable");adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");await sleep(2500);offline=true;must(JSON.stringify(radio())===JSON.stringify({airplane:"1",wifi:"0",mobileData:"0"}),"Radios not off");await waitFor(()=>evalJS("!navigator.onLine"),30000);await reloadConfirmed();await waitFor(ready,90000);must(!await evalJS("document.querySelector('#source').value.includes('"+canary+"')"),"Prior private code restored on reload");snapshots.offline=await analyze(source);must(JSON.stringify(snapshots.online)===JSON.stringify(snapshots.offline),"Online vs offline deterministic source output changed");await scanPrivate("offline");});
 await safeStep("05 offline incomplete parse stays incomplete",async()=>{const a=await analyze(badSource);must(!!a.warning&&/incomplete/i.test(a.risk+" "+a.warning),"Incomplete source marked complete or low");});
 await safeStep("06 native ZIP coverage and checksum truth",async()=>{await chooseNativeFile("#archive-input","Open ZIP","short-handoff.zip",0);await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.scan==='finished'"),120000);await tap("#archive-integrity-run","Verify SHA-256");await waitFor(()=>evalJS("!document.querySelector('#archive-integrity-summary').hidden"),120000);const summary=await evalJS("document.querySelector('#archive-summary').textContent"),integrity=await evalJS("document.querySelector('#archive-integrity-summary').textContent");console.log("ZIP",summary,"INTEGRITY",integrity);must(/2\/3 files fully parsed/.test(summary)&&/3\/3 files checked/.test(summary),"Coverage misleading");must(/1 mismatch/i.test(integrity)&&/1 (?:targets missing|missing)/i.test(integrity),"Wrong integrity counts");});
 await safeStep("07 real offline process stop and cold relaunch",async()=>{adb("shell","am","force-stop",PKG);await sleep(800);await openReady();await focus(URL);await waitFor(ready,90000);must(!await evalJS("navigator.onLine"),"Relaunch online");must(await evalJS("!document.querySelector('#source').value.includes('"+canary+"')&&document.querySelector('#archive-panel').dataset.state==='idle'"),"Private source or ZIP state unexpectedly persisted");await scanPrivate("cold-relaunch");snapshots.cold=await analyze(source);must(JSON.stringify(snapshots.online)===JSON.stringify(snapshots.cold),"Cold result differs");});
 await safeStep("08 simulated 90-day UI clock jump while disconnected",async()=>{const r=await cdp("Page.addScriptToEvaluateOnNewDocument",{source:"{const RealDate=Date;const shift=90*86400000;class ShiftedDate extends RealDate{constructor(...a){super(...(a.length?a:[RealDate.now()+shift]))}static now(){return RealDate.now()+shift}}globalThis.Date=ShiftedDate;}"});clockScript=r.identifier;await reloadConfirmed();await waitFor(ready,90000);const simulated=await evalJS("Date.now()");console.log("CLOCK_SIM",new Date(simulated).toISOString());must(simulated-Date.now()>89*86400000&&simulated-Date.now()<91*86400000,"Renderer +90-day clock shift did not activate");snapshots.future=await analyze(source);must(JSON.stringify(snapshots.online)===JSON.stringify(snapshots.future),"Page-level future-date result differs");await cdp("Page.removeScriptToEvaluateOnNewDocument",{identifier:clockScript});clockScript=null;});
 await safeStep("09 corrupt one cached grammar and observe fail-closed",async()=>{corruptedKey=await evalJS(`(async()=>{for(const n of await caches.keys()){let c=await caches.open(n);let q=(await c.keys()).find(x=>/tree-sitter-javascript\.wasm/.test(x.url));if(q){await c.put(q,new Response("SYNTHETIC_CORRUPTION",{headers:{"Content-Type":"application/wasm"}}));return q.url}}return null})()`);must(corruptedKey,"No grammar cache entry located");console.log("CORRUPTED",corruptedKey);await reloadConfirmed();await waitFor(()=>evalJS("document.querySelector('#offline-status').textContent.includes('Offline cache incomplete')||document.querySelector('#offline-status').textContent.includes('Offline cache not verified')"),90000);must(!await ready(),"Corrupt cache shown ready");});
 await safeStep("10 reconnect online repairs verified assets without private upload",async()=>{adb("reverse","tcp:4180","tcp:4180");adb("shell","cmd","connectivity","airplane-mode","disable");adb("shell","svc","wifi","enable");await sleep(4000);offline=false;await waitFor(()=>evalJS("navigator.onLine"),60000);await waitFor(ready,120000);snapshots.repaired=await analyze(source);must(JSON.stringify(snapshots.online)===JSON.stringify(snapshots.repaired),"Repaired result differs");await scanPrivate("reconnect");});
 await safeStep("11 zero private/external requests and JS exceptions",async()=>{const external=requests.filter(r=>new globalThis.URL(r.url).origin!==ownOrigin);const leaks=requests.filter(r=>(r.url+" "+r.postData).includes(canary));console.log("NETWORK",JSON.stringify({total:requests.length,external,leaks,errors}));must(!external.length&&!leaks.length&&!errors.length,"Unexpected page HTTP or JavaScript exception");});
}catch(e){console.log("AUDIT STOPPED",e.message);failures.push(e.message);}finally{screen("final");fs.writeFileSync("evidence/summary.json",JSON.stringify({platform:"Android 13 actual Brave emulator",build:BUILD,failures,requests,errors,dialogs,radio:radio(),snapshots:Object.fromEntries(Object.entries(snapshots).map(([k,v])=>[k,{risk:v.risk,signals:v.signals,warning:v.warning,irLength:v.ir.length}]))},null,2));ws?.close();}
if(failures.length)process.exitCode=1;
