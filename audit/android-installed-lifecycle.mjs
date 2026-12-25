import {execFileSync} from "node:child_process";
import fs from "node:fs";
const URL = process.env.ANDROID_AUDIT_URL || "https://jakcmencz.github.io/sentinel-ir-pwa/";
const BUILD = process.env.ANDROID_AUDIT_BUILD || "706bdcc7";
const ownOrigin = new globalThis.URL(URL).origin;
const PKG = "com.brave.browser";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const adb = (...args) => execFileSync("adb",args,{timeout:30000,maxBuffer:8*1024*1024}).toString().trim();
const screen = name => { try {fs.writeFileSync("evidence/"+name+".png",execFileSync("adb",["exec-out","screencap","-p"],{timeout:10000,maxBuffer:8*1024*1024}));} catch(e){console.log("Screenshot failed",e.message)} };
const dump = () => {try{adb("shell","uiautomator","dump","/sdcard/window.xml");return adb("shell","cat","/sdcard/window.xml");}catch{return "";}};
const nodes = xml=>[...xml.matchAll(/<node\b[^>]+>/g)].map(m=>{let a=Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(x=>[x[1],x[2]])); return {label:a.text||a["content-desc"],bounds:a.bounds,id:a["resource-id"],cls:a.class};});
function nativeTap(node){const v=node.bounds.match(/\d+/g).map(Number);adb("shell","input","tap",String(Math.round((v[0]+v[2])/2)),String(Math.round((v[1]+v[3])/2)));}
function stopBrowser(){const pkgs=adb("shell","pm","list","packages").split("\n").filter(x=>/webapk/.test(x)).map(x=>x.replace("package:",""));for(const pkg of pkgs)adb("shell","am","force-stop",pkg);adb("shell","am","force-stop",PKG)}
function launch(){adb("shell","am","start","-a","android.intent.action.VIEW","-d",URL,"-p",PKG);}
let ws, rid=0, pending=new Map(),targetId="",originalTarget="";const requests=[],errors=[],dialogs=[],results=[];let offline=false;
async function cdp(method,params={}){return new Promise((resolve,reject)=>{let id=++rid;let t=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method));},15000);pending.set(id,{resolve:x=>{clearTimeout(t);resolve(x)},reject:e=>{clearTimeout(t);reject(e)}});ws.send(JSON.stringify({id,method,params}));});}
async function evalJS(expression){const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
async function connect(){
  const raw=adb("shell","cat","/proc/net/unix");
  let sockets=[...raw.matchAll(/@([^\s]*devtools_remote[^\s]*)/g)].map(m=>m[1]).filter(x=>!x.includes("webview"));
  for (const sock of [...new Set(sockets)]) {
    try {
      adb("forward","tcp:9222","localabstract:"+sock);
      const list=await (await fetch("http://127.0.0.1:9222/json/list",{signal:AbortSignal.timeout(2000)})).json();
      const candidates=list.filter(x=>x.type==="page"&&x.url.startsWith(URL));const p=candidates.find(x=>x.id!==originalTarget)||candidates[0];
      if(!p) continue;
      ws?.close();targetId=p.id; ws=new WebSocket(p.webSocketDebuggerUrl);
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
async function step(name,fn){const t=Date.now();try{const data=await fn();results.push({name,status:"PASS",ms:Date.now()-t,data});console.log("PASS",name,JSON.stringify(data));screen(name.replace(/\W+/g,"-"));}catch(e){results.push({name,status:"FAIL",error:String(e)});console.log("FAIL",name,e.message);screen("FAIL-"+name.replace(/\W+/g,"-"));throw e;}}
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
    if(await connect()){
      // DevTools may expose a loaded page behind the delayed Brave Search
      // widget promotion. Dismiss its observed native Not now control.
      await sleep(900);const pendingPromo=nodes(dump()).find(n=>n.id==="com.brave.browser:id/tvNotNow"&&n.label==="Not now");
      if(pendingPromo){console.log("Dismiss delayed Brave widget promotion",pendingPromo.bounds);nativeTap(pendingPromo);await sleep(1300);continue}
      return;
    }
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

const pageInfo=()=>evalJS("({build:document.querySelector('#app-build')?.textContent,online:navigator.onLine,brave:!!navigator.brave,cache:document.querySelector('#offline-status')?.dataset.cache,standalone:matchMedia('(display-mode: standalone)').matches,displayMode:['standalone','fullscreen','minimal-ui','browser'].find(m=>matchMedia('(display-mode: '+m+')').matches),visible:document.visibilityState})");
const radio=()=>({airplane:adb("shell","settings","get","global","airplane_mode_on"),wifi:adb("shell","settings","get","global","wifi_on"),mobileData:adb("shell","settings","get","global","mobile_data")});
const ui=()=>nodes(dump());
function nativeFind(regex){return ui().find(n=>regex.test(n.label||"")&&n.bounds&&n.bounds!=="[0,0][0,0]")}
function logUI(label){const u=ui();console.log(label,u.filter(n=>n.label||n.id).map(n=>({label:n.label,id:n.id,bounds:n.bounds})).slice(0,100));return u}
async function homeIcon(){adb("shell","input","keyevent","KEYCODE_HOME");await sleep(1400);let icon=nativeFind(/^Sentinel-IR$/i);if(icon)return icon;
 // Pinned shortcut appeared on a separate launcher workspace page, not All Apps.
 for(const [x1,x2] of [[950,120],[950,120],[120,950],[120,950],[120,950]]){adb("shell","input","swipe",String(x1),"1150",String(x2),"1150","420");await sleep(700);icon=nativeFind(/^Sentinel-IR$/i);if(icon){console.log("Pinned launcher icon",JSON.stringify(icon));return icon}}
 // A WebAPK may instead be listed in All Apps.
 adb("shell","input","swipe","540","2100","540","600","420");await sleep(1200);
 for(let i=0;i<5;i++){icon=nativeFind(/^Sentinel-IR$/i);if(icon)return icon;adb("shell","input","swipe","540","1900","540","600","400");await sleep(550)}
 return null}
async function ready(){await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready' && document.querySelector('#result-panel')?.dataset.state==='done'"),90000)}
async function openHome(existingIcon){const icon=existingIcon||await homeIcon();must(icon,"Sentinel-IR launcher icon not found");nativeTap(icon);await sleep(1500);await waitFor(async()=>{if(!await connect())return false;return (await pageInfo()).visible==="visible"},30000);await ready();const info=await pageInfo();console.log("launcher activity",adb("shell","dumpsys","activity","activities").split("\n").filter(l=>/mResumedActivity|topResumedActivity/.test(l)).slice(0,4));return info}
const waitNative=async(re,ms=20000)=>waitFor(()=>nativeFind(re),ms);
let installed=false,standalone=false,blockedReason=null,version="", info=null,installedIcon=null;
try{
await step("public build online and verified cache",async()=>{version=adb("shell","dumpsys","package",PKG).match(/versionName=[^\n]+/)?.[0];await openReady();await ready();info=await pageInfo();must(info.build===BUILD&&info.online&&info.brave,"Wrong online build or no Brave");originalTarget=targetId;return info});
try{
await step("native Brave installation via UI",async()=>{
// Do not attempt install while a native promotional overlay owns taps.
for(let i=0;i<3;i++){const promo=ui().find(n=>n.id==="com.brave.browser:id/tvNotNow"&&n.label==="Not now");if(!promo)break;nativeTap(promo);await sleep(1300)}
let visible=await evalJS("(()=>{let e=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Install app');return !!e&&!e.hidden&&e.getClientRects().length>0})()");
if(visible){let css=await evalJS("([...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Install app')?.id)");must(css,"No install button ID");await tap("#"+css,"Install app")}
else{
const menu=ui().find(n=>/menu_button$/.test(n.id||"")||/^(More options|Brave menu|Customize and control Brave)$/i.test(n.label||""));must(menu,"Could not identify Brave menu");nativeTap(menu);await sleep(1000);let item=nativeFind(/^(Install app|Add to Home screen|Add to home screen|Install Sentinel-IR)$/i);if(!item){logUI("install menu");throw Error("Install or add-to-home option unavailable")}nativeTap(item)
}
await sleep(1200);
let nativeDialog=ui().find(n=>n.id==="com.brave.browser:id/positive_button"&&n.label==="Install");
if(!nativeDialog){const promo=ui().find(n=>n.id==="com.brave.browser:id/tvNotNow"&&n.label==="Not now");if(promo){nativeTap(promo);await sleep(1000);await tap("#install-button","Install app");await sleep(1200)}}
logUI("install dialog");screen("install-dialog");
must(ui().some(n=>n.id==="com.brave.browser:id/positive_button"&&n.label==="Install"),"Native install confirmation did not appear");
for(let i=0;i<6;i++){let confirm=ui().find(n=>/^(Install|Add|Add automatically|Add to Home screen)$/i.test(n.label||"")&&n.bounds&&(/positive_button|button1|add_button/.test(n.id||"")||n.cls==="android.widget.Button"));if(!confirm)break;console.log("Confirm installation button",JSON.stringify(confirm));nativeTap(confirm);await sleep(1600);logUI("install confirmation "+i)}
// Allow asynchronous launcher package/shortcut provisioning.
let icon;for(let i=0;i<5&&!icon;i++){await sleep(5000);icon=await homeIcon();if(!icon){console.log("WebAPK packages",adb("shell","pm","list","packages").split("\n").filter(l=>/webapk|sentinel/i.test(l)));screen("launcher-search-"+i)}}must(icon,"Installation did not produce launcher icon");installed=true;installedIcon=icon;screen("installed-icon");console.log("Observed pinned icon",JSON.stringify(icon));return {installed}
});
await step("launch installed app from home screen online",async()=>{info=await openHome(installedIcon);must(info.build===BUILD&&info.online,"Launcher did not open expected build");standalone=info.standalone;must(standalone,"Launcher opened browser/shortcut, not verified standalone mode");return info});
}catch(e){blockedReason=String(e);console.log("INSTALLED MODE NOT VERIFIED",blockedReason)}
await step("airplane mode and force-stop then offline launch",async()=>{
adb("shell","cmd","connectivity","airplane-mode","enable");adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");must(radio().airplane==="1"&&radio().wifi==="0","OS radio state not offline");offline=true;ws.close();stopBrowser();await sleep(1000);
if(installed){info=await openHome()}else{await openReady();await ready();info=await pageInfo()}
must(info.build===BUILD&&!info.online,"Cold offline launch failed");if(standalone)must(info.standalone,"Lost standalone mode on cold restart");return {info,radio:radio(),installed,standalone}});
await step("offline launch analyzes real Rust source",async()=>{await evalJS("(()=>{const e=document.getElementById('source');e.value='fn main() { let SYNTHETIC_OFFLINE=3; }';e.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('language-select').value='rust';document.getElementById('language-select').dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('analyze-button').click();return true})()");await waitFor(()=>evalJS("document.querySelector('#result-panel').dataset.state==='done'"),60000);must(await evalJS("JSON.parse(document.querySelector('#ir-output').textContent).analysisStatus==='complete'"),"Rust analysis incomplete");return await pageInfo()});
await step("selective cache eviction warns instead of claiming ready",async()=>{let r=await evalJS(`(async()=>{let removed=0;for(let n of await caches.keys()){let c=await caches.open(n);for(let k of await c.keys()){if(new globalThis.URL(k.url).pathname.endsWith('/tree-sitter-rust.wasm')){if(await c.delete(k))removed++}}}document.dispatchEvent(new Event('visibilitychange'));return removed})()`);must(r>=1,"No Rust cache to evict");await waitFor(()=>evalJS("document.querySelector('#offline-status').dataset.cache!=='ready'"),10000);return {removed:r,cache:(await pageInfo()).cache}});
await step("reconnect repairs missing exact-build cache and preserves draft",async()=>{adb("shell","cmd","connectivity","airplane-mode","disable");adb("shell","svc","wifi","enable");await waitFor(()=>evalJS("navigator.onLine"),30000);offline=false;let r=await evalJS("document.querySelector('#source').value");await ready();must(await evalJS("document.getElementById('source').value")===r,"Lost current source on reconnect");return await pageInfo()});
await step("repeat airplane launch after repair",async()=>{adb("shell","cmd","connectivity","airplane-mode","enable");adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");offline=true;ws.close();stopBrowser();await sleep(1000);if(installed)info=await openHome();else{await openReady();await ready();info=await pageInfo()}must(info.build===BUILD&&!info.online,"Offline repeat failed");if(standalone)must(info.standalone,"Lost standalone mode");return {info,radio:radio()}});
}catch(e){console.log("audit ended",e.stack)}
finally{const report={platform:"Android API33 Brave emulator",version,expectedBuild:BUILD,installed,standalone,blockedReason,results,requests,errors,dialogs};fs.writeFileSync("evidence/installed-lifecycle.json",JSON.stringify(report,null,2));console.log(JSON.stringify({installed,standalone,pass:results.filter(x=>x.status==="PASS").length,fail:results.filter(x=>x.status==="FAIL").length,external:requests.filter(x=>!x.startsWith(ownOrigin+"/")).length,errors:errors.length,blockedReason}));ws?.close();process.exit(results.some(x=>x.status==="FAIL")||errors.length||requests.some(x=>!x.startsWith(ownOrigin+"/"))?1:0)}
