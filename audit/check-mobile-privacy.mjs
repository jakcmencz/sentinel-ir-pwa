import {execFileSync} from "node:child_process";
import fs from "node:fs";
const URL = process.env.ANDROID_AUDIT_URL || "https://jakcmencz.github.io/sentinel-ir-pwa/";
const BUILD = process.env.ANDROID_AUDIT_BUILD || "e2cf82de";
const UPDATE_BUILD = process.env.ANDROID_UPDATE_BUILD;
let updateEvidence;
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
async function cdp(method,params={}){return new Promise((resolve,reject)=>{let id=++rid;let t=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method));},15000);pending.set(id,{resolve:x=>{clearTimeout(t);resolve(x)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method,params}));});}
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
      if(m.method==="Page.javascriptDialogOpening"){dialogs.push(m.params.message);cdp("Page.handleJavaScriptDialog",{accept:/Discard the current ZIP analysis|Replace the source currently in the editor/.test(m.params.message)}).catch(e=>console.log("dialog",e.message));}
      if(offline&&m.method==="Network.requestWillBeSent"&&/^https?:/.test(m.params.request.url)){requests.push(m.params.request.url);if(m.params.request.method!=="GET"&&m.params.request.method!=="HEAD")nonReadRequests.push(m.params.request.method);}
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
const results=[],requests=[],errors=[],dialogs=[],nonReadRequests=[];
let offline=false, build="", version="";
const pageInfo=()=>evalJS("({build:document.querySelector('#app-build')?.textContent,online:navigator.onLine,brave:!!navigator.brave,cache:document.querySelector('#offline-status')?.dataset.cache,ua:navigator.userAgent})");
const click=id=>evalJS("(()=>{const e=document.getElementById("+JSON.stringify(id)+");if(!e||e.disabled||e.hidden)return false;e.click();return true})()");
const visible=id=>evalJS("(()=>{const e=document.getElementById("+JSON.stringify(id)+");return !!e&&!e.hidden&&!e.disabled&&e.getClientRects().length>0})()");
async function injectFile(c, inputId="archive-input"){
 const bytes=fs.readFileSync(c.file);
 must(bytes.length<=17*1024*1024,"Unexpectedly large synthetic fixture");
 await evalJS("window.__zipAuditChunks=[];true");
 for(let i=0;i<bytes.length;i+=65536){
   const b64=bytes.subarray(i,i+65536).toString("base64");
   await evalJS("window.__zipAuditChunks.push(Uint8Array.from(atob("+JSON.stringify(b64)+"),c=>c.charCodeAt(0)));true");
 }
 await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File(window.__zipAuditChunks,"+JSON.stringify(c.file.split("/").pop())+",{type:'application/zip'}));window.__zipAuditChunks=[];const e=document.getElementById("+JSON.stringify(inputId)+");e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
 if(inputId==="archive-input")await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.state!=='idle'"),12000);
}
async function prepareOffline(){
 console.log("Android SDK",adb("shell","getprop","ro.build.version.sdk"),"ABI",adb("shell","getprop","ro.product.cpu.abilist"));
 version=adb("shell","dumpsys","package",PKG).match(/versionName=[^\n]+/)?.[0]||"unknown";
 await openReady();
 await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
 let info=await pageInfo();must(info.build===BUILD&&info.online&&info.brave,"Wrong online build or no Brave");build=info.build;
 console.log("ONLINE",JSON.stringify(info));
 adb("shell","cmd","connectivity","airplane-mode","enable");
 adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");
 await waitFor(()=>evalJS("!navigator.onLine"),30000);
 let radio={airplane:adb("shell","settings","get","global","airplane_mode_on"),wifi:adb("shell","settings","get","global","wifi_on"),mobileDataPreference:adb("shell","settings","get","global","mobile_data")};
 must(radio.airplane==="1"&&radio.wifi==="0","Android OS radio state not offline");offline=true;
 ws.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();
 await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
 info=await pageInfo();must(info.build===(UPDATE_BUILD||BUILD)&&!info.online&&info.brave,"Cold start not actually offline");build=info.build;offline=true;
 console.log("OFFLINE",JSON.stringify({radio,info}));screen("offline-start");
}

const marker="mobileAuditMarker", fileMarker="mobile_audit_fixture";
async function sensitiveStorage(){
  return evalJS(`(async()=>{const marks=["mobileAuditMarker","mobile_audit_fixture"];const hit=s=>marks.some(m=>String(s).includes(m));const ls=Object.entries(localStorage),ss=Object.entries(sessionStorage),cacheNames=await caches.keys();let cacheHits=0,entries=0;for(const name of cacheNames){const cache=await caches.open(name);for(const request of await cache.keys()){entries++;if(hit(request.url))cacheHits++;const response=await cache.match(request);if(response&&/text|javascript|json|xml/.test(response.headers.get("content-type")||"")&&hit(await response.text()))cacheHits++;}}return {localEntries:ls.length,sessionEntries:ss.length,localMarkers:ls.filter(e=>hit(e.join(" "))).length,sessionMarkers:ss.filter(e=>hit(e.join(" "))).length,cacheEntries:entries,cacheMarkers:cacheHits,cookies:document.cookie.length,dbCount:typeof indexedDB.databases==="function"?(await indexedDB.databases()).length:null}})()`);
}
const noMarkers=s=>!s.localMarkers&&!s.sessionMarkers&&!s.cacheMarkers;
async function permissionStates(){
  return evalJS(`(async()=>{const result={};for(const name of ["camera","microphone","geolocation","notifications","clipboard-read","clipboard-write"]){try{result[name]=(await navigator.permissions.query({name})).state}catch{result[name]="unsupported"}}return result})()`);
}
async function record(name,fn){await fn();results.push(name);console.log("PASS",name);}
try{
 await prepareOffline();
 const baseline=await permissionStates();console.log("PERMISSIONS BEFORE",JSON.stringify(baseline));
 await record("offline and explicit permission baseline",async()=>{
   must(!Object.entries(baseline).some(([k,v])=>["camera","microphone","geolocation","notifications"].includes(k)&&v==="granted"),"Unexpected unrelated granted permission in clean emulator");
   must(await evalJS("document.querySelector('meta[name=referrer]')?.content==='no-referrer'"),"Main referrer policy");
   must(await evalJS("[...document.querySelectorAll('a[target=_blank]')].every(a=>a.relList.contains('noopener')&&a.relList.contains('noreferrer'))"),"External link privacy");
 });
 await record("synthetic editor and path-free prompt",async()=>{
   await evalJS("(()=>{const e=document.querySelector('#source');e.value='const value=process.env.mobileAuditMarker;';e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#language-select').value='javascript';document.querySelector('#language-select').dispatchEvent(new Event('change',{bubbles:true}));return true})()");
   await click("analyze-button");await waitFor(()=>evalJS("document.querySelector('#result-panel')?.dataset.state==='done'"),60000);
   const p=await evalJS("({raw:document.querySelector('#ir-output').textContent,prompt:document.querySelector('#local-ai-preview').textContent,source:document.querySelector('#source').value})");
   must(p.source.includes(marker)&&p.raw.includes(marker),"Synthetic marker missing from intentional raw IR");
   must(p.prompt.length>50&&!p.prompt.includes(marker),"Path-free prompt leaked marker");
   must(await evalJS("['autocomplete','autocorrect','autocapitalize'].every(k=>document.querySelector('#source').getAttribute(k)==='off')&&document.querySelector('#source').spellcheck===false"),"Keyboard privacy hints");
 });
 await record("synthetic ZIP inventory and no automatic storage",async()=>{
   await injectFile({file:"mobile-audit.zip"},"archive-input");await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.scan==='finished'"),60000);
   must((await evalJS("document.querySelector('#archive-summary').textContent")).includes("1/1 files checked"),"ZIP coverage");
   const s=await sensitiveStorage();console.log("STORAGE after edit and ZIP",JSON.stringify(s));must(noMarkers(s),"Marker in application browser storage");
 });
 await record("Android Home and resume preserves current tab",async()=>{
   adb("shell","input","keyevent","3");await sleep(2000);
   adb("shell","am","start","-a","android.intent.action.MAIN","-c","android.intent.category.LAUNCHER","-p",PKG);await sleep(2000);
   await waitFor(()=>evalJS("document.visibilityState==='visible'"),15000);
   must(await evalJS("!navigator.onLine&&document.querySelector('#source').value.includes('mobileAuditMarker')&&document.querySelector('#archive-panel').dataset.scan==='finished'"),"Existing document did not survive normal Home/resume");
   screen("resumed");
 });
 await record("clear and reconnect no persistent markers or unrelated permissions",async()=>{
   await click("archive-clear");
   await evalJS("(()=>{const e=document.querySelector('#source');e.value='const cleanExample = 7;';e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
   await click("analyze-button");await waitFor(()=>evalJS("document.querySelector('#result-panel').dataset.state==='done'"));
   must(!(await evalJS("document.querySelector('#source').value")).includes(marker),"Old code remains after explicit replacement");
   adb("shell","cmd","connectivity","airplane-mode","disable");adb("shell","svc","wifi","enable");
   await waitFor(()=>evalJS("navigator.onLine"),30000);
   const after=await permissionStates(),s=await sensitiveStorage();console.log("PERMISSIONS AFTER",JSON.stringify(after));console.log("STORAGE AFTER",JSON.stringify(s));
   must(noMarkers(s),"Markers persisted across reconnect");
   must(["camera","microphone","geolocation","notifications"].every(k=>after[k]===baseline[k]),"Unrelated permission changed");
 });
 await record("monitor only app tab requests, no unexpected upload",async()=>{
   const external=requests.filter(u=>new globalThis.URL(u).origin!==ownOrigin);console.log("NETWORK",JSON.stringify({requests:requests.length,external:external.length,nonRead:nonReadRequests.length,errors:errors.length}));
   must(!errors.length&&!external.length&&!nonReadRequests.length,"Unexpected app tab request or JS error");
 });
 console.log("PASS Android mobile privacy",JSON.stringify({build,version,checks:results.length,results}));
}catch(e){screen("failed");throw e}finally{ws?.close()}
