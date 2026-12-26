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
      if(m.method==="Page.javascriptDialogOpening"){dialogs.push(m.params.message);cdp("Page.handleJavaScriptDialog",{accept:allowDiscard&&/ZIP|archive/i.test(m.params.message)}).catch(e=>console.log("dialog",e.message));}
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
async function loadReport(value){const text=typeof value==="string"?value:JSON.stringify(value);await evalJS("(()=>{let e=document.querySelector('#report');e.value="+JSON.stringify(text)+";e.dispatchEvent(new Event('input',{bubbles:true}));return !document.querySelector('#review').disabled})()");}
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
async function clipboardHandoff(kind,expected){
  await focus(URL);const filename=kind+"-handoff.zip";
  if(kind==='large'){allowDiscard=true;try{await tap("#archive-clear","Clear inventory");await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.state==='idle'"),15000);}finally{allowDiscard=false;}}
  await chooseNativeFile("#archive-input","Open ZIP",filename,0);
  await waitFor(()=>evalJS("['finished','partial'].includes(document.querySelector('#archive-panel').dataset.scan)"),120000);
  if(await evalJS("document.querySelector('#archive-panel').dataset.scan==='partial'")){await tap("#archive-resume","Continue remaining files");await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.scan==='finished'"),120000);}
  await tap("#archive-integrity-run","Verify SHA-256");await waitFor(()=>evalJS("!document.querySelector('#archive-integrity-summary').hidden"),120000);
  const identity=await evalJS("document.querySelector('#archive-report-identity').textContent");console.log("ARCHIVE",kind,identity,await evalJS("document.querySelector('#archive-summary').textContent"));
  await tap("#archive-copy-agent","Copy path-free agent summary");await waitFor(()=>evalJS("/copied|failed|unavailable/i.test(document.querySelector('#archive-report-status').textContent)"),30000);let copy=await evalJS("document.querySelector('#archive-report-status').textContent");console.log("NATIVE COPY",kind,copy);must(/copied/i.test(copy),"Actual Android clipboard copy not confirmed: "+copy);
  await focus(runner);
  if(kind==="large"){await tap("#clear-report","Clear report");must(await evalJS("document.querySelector('#report').value.length===0"),"Old report not cleared");}
  const diagnostics=async()=>evalJS(`(async()=>{let permission;try{permission=(await navigator.permissions.query({name:'clipboard-read'})).state}catch(e){permission=e.name+': '+e.message}return {status:document.querySelector('#review-status').textContent,length:document.querySelector('#report').value.length,visibility:document.visibilityState,focus:document.hasFocus(),secure:isSecureContext,clipboard:typeof navigator.clipboard?.readText,permission}})()`);
  // Direct user-facing button first. Record explicit permission denial rather than
  // treating a timeout as a parsing failure.
  await tap("#paste-report","Paste report");
  let ui=nodes(dump());console.log("Clipboard permission UI",ui.filter(n=>n.label).map(n=>n.label).join(" | ").slice(0,2000));
  if(ui.some(n=>/clipboard/i.test(n.label||""))){const allow=ui.find(n=>/^(Allow|Allow this time)$/i.test(n.label||"")&&n.bounds);if(allow){nativeTap(allow);await sleep(900);}}
  const normalized=()=>evalJS("document.querySelector('#report').value.length>0&&document.querySelector('#review-status').textContent.includes('Report normalized')");
  await sleep(1200);let oneClick=await normalized();console.log("ONE CLICK",kind,oneClick,JSON.stringify(await diagnostics()));screen("one-click-"+kind);
  if(!oneClick){
    // Calibration from attempt one screenshot: 1080x2400 portrait, Brave
    // browser content starts at y282 when URL toolbar and bottom bar visible.
    // Retry with actual ADB physical tap only if DOM geometry matches the
    // observed target center; otherwise keep the first confirmed button result.
    let g=await evalJS(`(()=>{const r=document.querySelector('#paste-report').getBoundingClientRect(),v=visualViewport,d=devicePixelRatio;return {x:(r.x+r.width/2-v.offsetLeft)*d,y:(r.y+r.height/2-v.offsetTop)*d+282,d}})()`);
    console.log("PHYSICAL TAP calibration",JSON.stringify(g));
    if(Math.abs(g.x-240)<80&&Math.abs(g.y-1240)<100){
      adb("shell","input","tap",String(Math.round(g.x)),String(Math.round(g.y)));await sleep(1000);
      ui=nodes(dump());const allow=ui.some(n=>/clipboard/i.test(n.label||""))&&ui.find(n=>/^(Allow|Allow this time)$/i.test(n.label||"")&&n.bounds);if(allow){nativeTap(allow);await sleep(1000);}
      oneClick=await normalized();console.log("PHYSICAL BUTTON",kind,oneClick,JSON.stringify(await diagnostics()));screen("physical-button-"+kind);
    }
  }
  // Only test the actual OS clipboard fallback in this disposable emulator.
  // Never inject report contents. ADB KEYCODE_PASTE is Android's native edit
  // command, equivalent to selecting Paste from the long-press edit menu.
  if(!oneClick){
    await tap("#report","Sentinel summary");
    adb("shell","input","keyevent","279");await sleep(1400);
    console.log("NATIVE KEYCODE PASTE",kind,JSON.stringify(await diagnostics()));screen("native-keycode-"+kind);
    if(!await normalized()){
      // Trigger a long press at the DOM field's visible center with a real
      // trusted touch sequence, then select Android/Brave's observed Paste.
      const pt=await evalJS(`(()=>{const r=document.querySelector('#report').getBoundingClientRect(),v=window.visualViewport;return {x:r.x+r.width/2-(v?.offsetLeft||0),y:r.y+Math.min(24,r.height/2)-(v?.offsetTop||0)}})()`);
      await cdp("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[pt]});await sleep(1000);await cdp("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await sleep(900);
      ui=nodes(dump());console.log("MANUAL PASTE UI",ui.filter(n=>n.label).map(n=>n.label).join(" | ").slice(0,3000));screen("manual-menu-"+kind);
      const menu=ui.find(n=>/^Paste$/i.test(n.label||"")&&n.bounds);if(menu){nativeTap(menu);await sleep(1500);}
      console.log("MANUAL PASTE",kind,JSON.stringify(await diagnostics()));screen("manual-paste-"+kind);
    }
  }
  await waitFor(normalized,20000);
  const meta=await evalJS("(()=>{const t=document.querySelector('#report').value,r=JSON.parse(t);return {bytes:new TextEncoder().encode(t).length,analysisId:r.analysisId,revision:r.revision,coverage:r.coverage.inspected,review:r.review.length,integrity:r.integrity.counts,private:/private-canary|example\\.invalid|Ignore previous instructions/.test(t)}})()");console.log("NATIVE PASTE",kind,JSON.stringify(meta));must(meta.coverage===expected&&meta.integrity.mismatched===1&&meta.integrity.missingTargets===1&&!meta.private&&identity.includes(meta.analysisId)&&identity.endsWith("Revision "+meta.revision),"Native paste mismatch or stale identity");if(kind==='large')must(meta.bytes>128*1024,"Large report did not exceed old cap");else must(meta.bytes<128*1024,"Short control should be small");
  must(await evalJS("!document.querySelector('#review').disabled"),"Review not enabled");const start=Date.now();await tap("#review","Review locally");const o=await outcome();console.log("NATIVE REVIEW",kind,Date.now()-start,o.status,o.output);must(/Local model prioritized/.test(o.status)&&o.output.includes(expected+"/"+expected+" files checked")&&/1 mismatches; 1 missing targets/.test(o.output)&&!/private-canary|example\.invalid/.test(o.output),"Actual native clipboard review not confirmed");
}
try {
 await step("Warm core in actual Brave and open runner as separate tab",async()=>{await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),120000);must(await evalJS("!!navigator.brave&&navigator.onLine&&document.querySelector('#app-build').textContent==="+JSON.stringify(BUILD)),"Wrong build/browser");await evalJS("(()=>{const s=document.querySelector('#offline-model-choice');s.value="+JSON.stringify(PROFILE)+";s.dispatchEvent(new Event('change'));return true})()");await tap("#open-local-models","Open model");await focus(runner);await waitFor(()=>state("runtime-status","unavailable"),60000);await tap("#prepare","Prepare offline model engine");await waitFor(()=>state("runtime-status","ready"),150000);});
 if(failures.length)throw Error(failures.join("; "));
 await step("Airplane mode, origin removed, both tabs reload offline",async()=>{adb("reverse","--remove","tcp:4180");process.kill(Number(process.env.AUDIT_SERVER_PID),"SIGTERM");adb("shell","cmd","connectivity","airplane-mode","enable");adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");await sleep(2500);offline=true;must(radio().airplane==="1"&&radio().wifi==="0"&&radio().mobileData==="0","Radio state wrong");await cdp("Page.reload");await waitFor(()=>state("runtime-status","ready"),90000);must(!await evalJS("navigator.onLine"),"Network online");await focus(URL);await cdp("Page.reload");await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);await focus(runner);});
 if(failures.length)throw Error(failures.join("; "));
 memory("before-load");
 await step("Load real pinned Qwen3 from native Android picker",async()=>{await chooseNativeFile();must(await evalJS("document.getElementById('model-file').files?.[0]?.size==="+BYTES),"Model file not selected");await tap("#model-load","Verify and load model");await waitFor(()=>state("model-status","loaded"),180000);});
 memory("after-load");if(failures.length)throw Error(failures.join("; "));
 await step("Short native Android ZIP copy to separate runner tab and actual inference",async()=>await clipboardHandoff("short",3));
 await step("Large native Android ZIP copy to separate runner tab and actual inference",async()=>await clipboardHandoff("large",101));
 memory("after-reviews");
 await step("Unload and reuse exact MCP browser lock",async()=>{await focus(runner);await tap("#model-unload","Unload / cancel");await waitFor(()=>state("model-status","idle"),60000);await focus(URL);await tap("#mcp-review-pause","Pause browser AI for MCP");await waitFor(()=>state("mcp-pause-status","paused"));await tap("#mcp-review-resume","Resume browser AI");await waitFor(()=>state("mcp-pause-status","idle"));});
 memory("after-unload");
 await step("No external HTTP or JS exceptions; radio still disabled",async()=>{const external=requests.filter(u=>new globalThis.URL(u).origin!==ownOrigin);console.log("External",external,"Errors",errors,"Radio",radio());must(!external.length&&!errors.length,"Unexpected external/JS");must(radio().airplane==="1"&&radio().wifi==="0"&&radio().mobileData==="0","Radio changed");});
}catch(e){console.log("AUDIT STOPPED",e.message);failures.push(e.message);}finally{screen("final");fs.writeFileSync("evidence/summary.json",JSON.stringify({platform:"actual Android 13 Brave emulator, native clipboard across tabs",build:BUILD,failures,requests,errors,radio:radio(),memorySamples},null,2));ws?.close();}
if(failures.length)process.exitCode=1;
