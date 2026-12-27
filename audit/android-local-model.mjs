import {execFileSync} from "node:child_process";
import fs from "node:fs";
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
      if(m.method==="Page.javascriptDialogOpening"){dialogs.push(m.params.type);console.log("DIALOG",m.params.type);cdp("Page.handleJavaScriptDialog",{accept:/^Discard the current ZIP analysis/.test(m.params.message)}).catch(e=>console.log("dialog",e.message));}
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

const report=JSON.parse(fs.readFileSync("tests/fixtures/local-model-reports.json","utf8"));
const PROFILE=process.env.MODEL_PROFILE,FILENAME=process.env.MODEL_FILENAME,BYTES=Number(process.env.MODEL_BYTES);
if(!PROFILE||!FILENAME||!BYTES)throw Error("Missing pinned model profile");
const runner=URL+"local-models/?profile="+encodeURIComponent(PROFILE);
const radio=()=>({airplane:adb("shell","settings","get","global","airplane_mode_on"),wifi:adb("shell","settings","get","global","wifi_on"),mobileData:adb("shell","settings","get","global","mobile_data")});
const info=()=>evalJS("({model:document.querySelector('#model-status')?.textContent,runtime:document.querySelector('#runtime-status')?.dataset.state,online:navigator.onLine})");
const state=(id,value)=>evalJS("document.getElementById("+JSON.stringify(id)+")?.dataset.state==="+JSON.stringify(value));
async function go(url){await cdp("Page.navigate",{url});await sleep(1000);}
async function loadReport(value){await evalJS("(()=>{let e=document.querySelector('#report');e.value="+JSON.stringify(JSON.stringify(value))+";e.dispatchEvent(new Event('input',{bubbles:true}));return !document.querySelector('#review').disabled})()");}
async function chooseNativeFile(){
  await tap("#model-file","Choose the saved .gguf file");
  let rootOpened=false,downloadsTries=0;
  for(let i=0;i<24;i++){
    await sleep(900);
    let ui=nodes(dump());
    console.log("Picker UI",ui.filter(n=>n.label||n.id).map(n=>[n.label,n.id,n.cls].filter(Boolean).join(" / ")).join(" | ").slice(0,3500));
    let f=ui.find(n=>n.label===FILENAME&&n.bounds);
    if(f){nativeTap(f);await sleep(1300);if(await evalJS("document.getElementById('model-file').files?.[0]?.size==="+BYTES+"").catch(()=>false))return;continue;}
    let d=ui.find(n=>/^(Downloads|Download)$/i.test(n.label||"")&&n.bounds);
    if(d&&downloadsTries<2){nativeTap(d);downloadsTries++;await sleep(1000);continue;}
    let roots=ui.find(n=>/^(Show roots|Open navigation drawer|Show navigation drawer|Browse files)$/i.test(n.label||"")&&n.bounds);
    if(roots&&!rootOpened){nativeTap(roots);rootOpened=true;await sleep(900);continue;}
    let files=ui.find(n=>/^(Files|File manager|Documents|Browse)$/i.test(n.label||"")&&n.bounds);
    if(files){nativeTap(files);await sleep(1000);continue;}
    let android=ui.find(n=>/^(Pixel 6|Android SDK built for x86_64|Internal storage|Internal shared storage)$/i.test(n.label||"")&&n.bounds);
    if(android){nativeTap(android);await sleep(1000);continue;}
    if(await evalJS("document.getElementById('model-file').files?.[0]?.size==="+BYTES+"").catch(()=>false))return;
  }
  throw Error("Native Android picker could not select the model");
}
const memorySamples=[];
let sampleBusy=false, phase="startup";
import {execFile} from 'node:child_process';
const poll=setInterval(()=>{
 if(sampleBusy)return;
 sampleBusy=true;
 const stamp=Date.now(),label=phase;
 execFile("adb",["shell","dumpsys","meminfo","--package",PKG],{timeout:10000,maxBuffer:8000000},(err,out)=>{
   sampleBusy=false;
   if(err)return;
   const samples=[...out.matchAll(/TOTAL PSS:\s*(\d+)/g)].map(m=>Number(m[1]));
   if(samples.length)console.log("RAM",stamp,label,samples.length,samples.reduce((x,y)=>x+y,0));
 });
},1400);
poll.unref();
function memory(label){phase=label;
 try{
   const mem=adb("shell","dumpsys","meminfo","--package",PKG),guest=adb("shell","cat","/proc/meminfo");
   fs.writeFileSync("evidence/mem-"+label+".txt",mem+"\n\n"+guest);
   const pss=mem.split("\n").filter(x=>/TOTAL PSS|TOTAL RSS|TOTAL SWAP PSS|Total PSS by process|Total RSS by process/.test(x)).slice(0,30);
   const free=guest.split("\n").filter(x=>/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/.test(x));
   memorySamples.push({label,pss,free});console.log("MEMORY",label,JSON.stringify({pss,free}));
 }catch(e){console.log("Memory snapshot unavailable",label,e.message);}
}
async function outcome(){await waitFor(()=>evalJS("!document.querySelector('#output').hidden"),140000);return evalJS("({status:document.querySelector('#review-status').textContent,output:document.querySelector('#output').textContent})");}
try {
  await step("Warm core and verify actual Brave build",async()=>{await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),120000);must(await evalJS("!!navigator.brave&&navigator.onLine&&document.querySelector('#app-build').textContent==="+JSON.stringify(BUILD)),"Wrong build or browser");must(await evalJS("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),"Mobile layout horizontal overflow");must(await evalJS("(()=>{const s=document.querySelector('#offline-model-choice');s.value="+JSON.stringify(PROFILE)+";s.dispatchEvent(new Event('change'));return document.querySelector('#open-local-models').href==="+JSON.stringify(runner)+"&&!!document.querySelector('#local-model-description').textContent})()"),"Model header selection/description mismatch");});
  if(failures.length)throw Error(failures.join("; "));
  await step("Optional engine explicitly prepared",async()=>{await go(runner);await waitFor(()=>state("runtime-status","unavailable"),60000);await tap("#prepare","Prepare offline model engine");await waitFor(()=>state("runtime-status","ready"),150000);console.log("Prepared",await info());});
  if(failures.length)throw Error(failures.join("; "));
  await step("Airplane mode plus origin stopped, offline runner and core reload",async()=>{adb("reverse","--remove","tcp:4180");process.kill(Number(process.env.AUDIT_SERVER_PID),"SIGTERM");adb("shell","cmd","connectivity","airplane-mode","enable");adb("shell","svc","wifi","disable");adb("shell","svc","data","disable");await sleep(2500);offline=true;console.log("Radio",radio());must(radio().airplane==="1"&&radio().wifi==="0","Unexpected radio "+JSON.stringify(radio()));await cdp("Page.reload");await waitFor(()=>state("runtime-status","ready"),90000);must(!await evalJS("navigator.onLine"),"Unexpected network online");await go(URL);await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);phase="scan";
 const data=fs.readFileSync("large.zip").toString("base64");
 const start=Date.now();
 await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File([Uint8Array.from(atob('"+data+"'),c=>c.charCodeAt(0))],'large.zip',{type:'application/zip'}));const e=document.getElementById('archive-input');e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
 for(let i=1;i<=10;i++){
 await waitFor(()=>evalJS("['partial','finished'].includes(document.querySelector('#archive-panel').dataset.scan)"),120000);
 const status=await evalJS("document.querySelector('#archive-panel').dataset.scan");
 console.log("BATCH",i,status,Date.now()-start);
 if(status==="finished"){must(i===10,"Unexpected batch count");break}
 must(i<10&&await click("archive-resume"),"Scan incomplete");
 }
 memory("scan-finished");
 await click("archive-clear");
 await go(runner);await waitFor(()=>state("runtime-status","ready"),90000);});
  if(failures.length)throw Error(failures.join("; "));
  memory("before-load");
  await step("Load real pinned "+PROFILE+" model from Android file",async()=>{let start=Date.now();await chooseNativeFile();must(await evalJS("document.getElementById('model-file').files?.[0]?.size==="+BYTES+""),"Android native file was not selected");phase="load";start=Date.now();await tap("#model-load","Verify and load model");await waitFor(async()=>{const s=await info();if(s.model)console.log("Loading",s.model);return await state("model-status","loaded")||await state("model-status","error");},180000);must(await state("model-status","loaded"),"Model load failed "+JSON.stringify(await info()));console.log("Model load milliseconds",Date.now()-start);});
  memory("after-load");
  if(failures.length)throw Error(failures.join("; "));
  await step("Actual offline editor review",async()=>{await loadReport(report.editor[0].summary);let start=Date.now();await tap("#review","Review locally");const o=await outcome();console.log("Editor",Date.now()-start,o.status,o.output);must(/Local model prioritized/.test(o.status)&&/Reported risk: CRITICAL/.test(o.output)&&!/CANARY|example\.invalid/.test(o.output),"No real constrained inference or incorrect result");});
  await step("Actual offline ZIP review",async()=>{phase="zip-review";await loadReport(report.archive);let start=Date.now();await tap("#review","Review locally");const o=await outcome();console.log("ZIP",Date.now()-start,o.status,o.output);must(/Local model prioritized/.test(o.status)&&/reported risk CRITICAL/.test(o.output)&&!/CANARY/.test(o.output),"ZIP inference not confirmed");});
  memory("after-editor-zip");
  await step("Sustained additional offline reviews",async()=>{for(let i=0;i<3;i++){await loadReport(report.editor[0].summary);const start=Date.now();await tap("#review","Review locally");const o=await outcome();console.log("Repeat",i+1,Date.now()-start,o.status);must(/Local model prioritized/.test(o.status)&&/Reported risk: CRITICAL/.test(o.output),"Repeated actual inference failed");memory("repeat-"+(i+1));}});
  await step("Unload model and reuse browser MCP pause",async()=>{phase="unload";await tap("#model-unload","Unload / cancel");await waitFor(()=>state("model-status","idle"),60000);await waitFor(()=>evalJS("navigator.locks.query().then(q=>!q.held.some(l=>l.name==='sentinel-ir-pwa:browser-review'))"),60000);console.log("LOCK RELEASED");memory("released");
    const previous=await evalJS("document.getElementById('report').value");
    const startDialogs=dialogs.length;
    await cdp("Page.reload");
    await waitFor(()=>Promise.resolve(dialogs.slice(startDialogs).includes("beforeunload")),12000);
    must(previous.length>0&&await evalJS("document.getElementById('report').value")===previous,"canceled reload lost report");
    console.log("PASS canceled reload retained report");
    must(await click("clear-report"),"Clear report");
    must(await evalJS("document.getElementById('report').value===''"),"Report still present");
    await go(URL);await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);await tap("#mcp-review-pause","Pause browser AI for MCP");await waitFor(()=>state("mcp-pause-status","paused"),15000);await tap("#mcp-review-resume","Resume browser AI");await waitFor(()=>state("mcp-pause-status","idle"),15000);});
  await sleep(5000);memory("after-unload");
  await step("No external HTTP requests or JS exceptions",async()=>{const external=requests.filter(u=>new globalThis.URL(u).origin!==ownOrigin);console.log("External",external,"Errors",errors,"Radio",radio());must(!external.length&&!errors.length,"Unexpected network or JS error");must(radio().airplane==="1"&&radio().wifi==="0","Radio state changed");});
} catch(e){console.log("AUDIT STOPPED",e.message);failures.push(e.message);try{adb("shell","am","force-stop",PKG);await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);must(!await evalJS("navigator.onLine"),"Unexpected network online during recovery");console.log("PASS core reopened offline after model failure");memory("core-recovered");}catch(recovery){console.log("FAIL recovery",recovery.message);failures.push("Recovery: "+recovery.message);}} finally { clearInterval(poll);screen("final");fs.writeFileSync("evidence/summary.json",JSON.stringify({platform:"actual Android 13 Brave emulator",build:BUILD,model:PROFILE,failures,requests,errors,radio:radio(),memorySamples},null,2));ws?.close(); }
if(failures.length)process.exitCode=1;
 
 function click(id){return evalJS("(()=>{const e=document.getElementById('"+id+"');if(!e||e.disabled)return false;e.click();return true})()")}
