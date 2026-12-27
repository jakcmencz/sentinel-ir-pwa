import {execFileSync} from "node:child_process";
import fs from "node:fs";
const URL = process.env.ANDROID_AUDIT_URL || "https://jakcmencz.github.io/sentinel-ir-pwa/";
const BUILD = process.env.ANDROID_AUDIT_BUILD || "2c925779";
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
const results=[],requests=[],errors=[],dialogs=[];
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
 if(process.env.AUDIT_SERVER_PID){process.kill(Number(process.env.AUDIT_SERVER_PID),"SIGTERM");await sleep(350);let stopped=false;try{await fetch(URL,{signal:AbortSignal.timeout(3000)})}catch{stopped=true}must(stopped,"Local origin must be stopped before offline testing");}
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

async function tapSelector(selector){
  const pt=await evalJS("(()=>{const e=document.querySelector("+JSON.stringify(selector)+");if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
  must(pt,"Missing control "+selector);
  await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:pt.x,y:pt.y}]});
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
async function check(name,fn){await fn();results.push(name);console.log("PASS",name);}
try{
 await prepareOffline();
 await check("stable anchored launcher during Android scrolling",async()=>{
   let visible=0;let maxDelta=0;const end=await evalJS("document.documentElement.scrollHeight-innerHeight");
   for(let i=0;i<=12;i++){
     await evalJS("scrollTo({top:"+Math.round(end*i/12)+",behavior:'instant'});true");await sleep(750);
     const state=await evalJS(`(()=>{const e=document.getElementById("assistant-open"),r=e.getBoundingClientRect(),s=getComputedStyle(e),v=visualViewport;
       const shown=r.width>0&&s.visibility==="visible"&&s.display!=="none";
       const overlaps=[...document.querySelectorAll("button,a[href],label,summary,input,textarea,select")].filter(n=>{if(n===e||n.closest("#assistant-panel"))return false;const b=n.getBoundingClientRect();return b.width&&b.height&&getComputedStyle(n).visibility==="visible"&&b.right>r.left&&b.left<r.right&&b.bottom>r.top&&b.top<r.bottom}).map(n=>n.id||n.tagName);
       const anchors=[innerHeight,document.documentElement.clientHeight,v.offsetTop+v.height].map(h=>Math.abs(h-r.bottom-parseFloat(s.bottom)));
       return {shown,overlaps,delta:Math.min(...anchors),anchors,transform:s.transform,bottom:r.bottom,top:r.top,cssBottom:s.bottom,innerHeight,layoutHeight:document.documentElement.clientHeight,visualHeight:v.height,visualTop:v.offsetTop,scale:v.scale,scrollY}})()`);
     console.log("ANCHOR_SAMPLE",i,JSON.stringify(state));
     if(state.shown){
       visible++;maxDelta=Math.max(maxDelta,state.delta);
       must(!state.overlaps.length && state.transform==="none" && state.delta<=2 && state.top>=state.visualTop-2 && state.bottom<=state.visualTop+state.visualHeight+2,"Shortcut not anchored or outside unobstructed visible viewport: "+JSON.stringify(state));
     }
   }
   console.log("ANCHOR",JSON.stringify({visible,maxDelta}));must(visible>0,"No safe visible position");
   await evalJS("scrollTo(0,0);true");await sleep(250);
 });
 await check("actual Android keyboard and dialog composer stay visible",async()=>{
   await tapSelector(".assistant-help");await waitFor(()=>evalJS("document.querySelector('#assistant-panel').open"));
   const before=await evalJS("({height:visualViewport.height,inner:innerHeight})");
   await tapSelector("#assistant-question");await sleep(900);
   const v=await evalJS(`(()=>{const r=document.querySelector("#assistant-question").getBoundingClientRect(),p=document.querySelector("#assistant-panel").getBoundingClientRect();return {height:visualViewport.height,offsetTop:visualViewport.offsetTop,inner:innerHeight,questionBottom:r.bottom,sendBottom:document.querySelector("#assistant-panel .sa-form button").getBoundingClientRect().bottom,panelBottom:p.bottom,focused:document.activeElement.id}})()`);
   const ime=adb("shell","dumpsys","input_method").match(/mInputShown=\w+/g)||[];
   console.log("KEYBOARD",JSON.stringify({before,after:v,inputShown:ime.slice(0,5)}));screen("assistant-keyboard");
   must(v.focused==="assistant-question","Composer did not receive focus");
   must(v.height<before.height-50||ime.some(x=>x==="mInputShown=true"),"Software keyboard visibility not established");
   must(v.questionBottom<=v.offsetTop+v.height+2&&v.sendBottom<=v.offsetTop+v.height+2&&v.panelBottom<=v.offsetTop+v.height+2,"Composer below visible keyboard viewport");

   await evalJS(`(()=>{window.auditTouchEvents=[];for(const type of ["pointerdown","click","submit"]){document.addEventListener(type,e=>{if(e.target instanceof Element&&e.target.closest("#assistant-panel"))window.auditTouchEvents.push({type,tag:e.target.tagName,id:e.target.id,cls:e.target.className,clientX:e.clientX,clientY:e.clientY})},true)}return true})()`);
   const viewState=()=>evalJS(`(()=>{const e=document.querySelector("#assistant-panel .sa-form button"),r=e.getBoundingClientRect(),v=visualViewport;return {question:document.querySelector("#assistant-question").value,heading:document.querySelector("#assistant-panel h2")?.textContent,focused:document.activeElement?.id,button:{x:r.left+r.width/2,y:r.top+r.height/2},visual:{top:v.offsetTop,left:v.offsetLeft,height:v.height,width:v.width,scale:v.scale},events:window.auditTouchEvents.slice(-10)}})()`);
   adb("shell","input","text","airplane");
   await waitFor(()=>evalJS("document.querySelector('#assistant-question').value==='airplane'"));
   console.log("NATIVE_ENTER_BEFORE",JSON.stringify(await viewState()));
   adb("shell","input","keyevent","66");
   try{await waitFor(()=>evalJS("/airplane mode|režim letadla/.test(document.querySelector('#assistant-panel h2').textContent)"),10000)}catch(e){console.log("NATIVE_ENTER_FAILED",JSON.stringify(await viewState()));throw e}
   console.log("PASS native Android Enter",JSON.stringify(await viewState()));
   // Test the visible form submit button separately while the Android keyboard is open.
   await tapSelector("#assistant-question");await sleep(700);
   adb("shell","input","text","zip");await waitFor(()=>evalJS("document.querySelector('#assistant-question').value==='zip'"));
   const beforeTap=await viewState();console.log("SUBMIT_BEFORE",JSON.stringify(beforeTap));screen("assistant-submit-before");
   const ui=nodes(dump()),button=ui.find(n=>/^(Find help|Najít radu|↑)$/.test(n.label||"")&&n.bounds);
   if(button){console.log("NATIVE_BUTTON",JSON.stringify(button));nativeTap(button);}
   else{
     // CDP input points are visual-viewport coordinates, not layout coordinates.
     const p={x:(beforeTap.button.x-beforeTap.visual.left)*beforeTap.visual.scale,y:(beforeTap.button.y-beforeTap.visual.top)*beforeTap.visual.scale};
     console.log("BROWSER_TOUCH_BUTTON",JSON.stringify(p));
     await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[p]});await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
   }
   try{await waitFor(()=>evalJS("/Open a ZIP project|Jak otevřít ZIP/.test(document.querySelector('#assistant-panel h2').textContent)"),10000)}catch(e){console.log("NATIVE_BUTTON_FAILED",JSON.stringify(await viewState()));throw e}
   console.log("PASS native Android submit button",JSON.stringify(await viewState()));
   // Return to the core status topic for the next consent test.
   await tapSelector("#assistant-question");await sleep(700);adb("shell","input","text","airplane");await waitFor(()=>evalJS("document.querySelector('#assistant-question').value==='airplane'"));adb("shell","input","keyevent","66");await waitFor(()=>evalJS("/airplane mode|režim letadla/.test(document.querySelector('#assistant-panel h2').textContent)"));
 });
 await check("read-only guidance and clear on close",async()=>{
   const en=await evalJS("document.querySelector('#assistant-panel').lang==='en'");
   await tapLabel(en?"Check status…":"Zjistit stav…");await tapLabel(en?"Decline":"Zamítnout");
   await waitFor(()=>evalJS("/No status was read|Stav jsem nepřečetl/.test(document.querySelector('#assistant-panel h2').textContent)"));
   await tapSelector("#assistant-panel .sa-close");await waitFor(()=>evalJS("!document.querySelector('#assistant-panel').open"));
   must(await evalJS("document.querySelector('#assistant-question').value===''"),"Question retained");
   must(await evalJS("document.querySelector('#offline-status').dataset.cache==='ready'&&!navigator.onLine"),"Core changed");
 });
 await check("no off-origin app request or page error in offline audit",async()=>{
   const external=requests.filter(u=>new globalThis.URL(u).origin!==ownOrigin);console.log("NETWORK",JSON.stringify({requests:requests.length,external:external.length,errors:errors.length}));
   must(!external.length&&!errors.length,"Unexpected app request or runtime error");
 });
 console.log("PASS Android Assistant mobile",JSON.stringify({build,version,checks:results.length,results}));
}catch(e){screen("failed");throw e}finally{ws?.close()}
