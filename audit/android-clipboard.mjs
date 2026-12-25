import {execFileSync} from "node:child_process";
import fs from "node:fs";
const URL = process.env.ANDROID_AUDIT_URL || "https://jakcmencz.github.io/sentinel-ir-pwa/";
const BUILD = process.env.ANDROID_AUDIT_BUILD || "6aebdad8";
const ownOrigin = new globalThis.URL(URL).origin;
const PKG = "com.brave.browser";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const adb = (...args) => execFileSync("adb",args,{timeout:30000,maxBuffer:8*1024*1024}).toString().trim();
const screen = name => { try {fs.writeFileSync("evidence/"+name+".png",execFileSync("adb",["exec-out","screencap","-p"],{timeout:10000}));} catch(e){console.log("Screenshot failed",e.message)} };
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
    if(await connect()) return;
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
const terminal=()=>waitFor(()=>evalJS("(()=>{const d=document.querySelector('#archive-panel').dataset;return d.state==='error'||d.state==='done'&&d.scan!=='running'})()"),150000);
async function installDownloadObserver(){
  // Instrument app-generated Blob exports in the audit browser only. This
  // is not a native Downloads UI test; those are run separately.
  await evalJS("(()=>{if(window.__zipAuditHook)return true;window.__zipAuditHook=true;window.__zipAuditReports=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=function(b){const u=create(b);if(b.type==='application/json')b.text().then(text=>window.__zipAuditReports.push({u,text}));return u};const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download&&this.href.startsWith('blob:')&&/^sentinel-ir-(zip-|local-mcp)/.test(this.download))return;return click.call(this)};return true})()");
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

const getText=id=>evalJS("document.getElementById("+JSON.stringify(id)+").textContent");
async function fill(id,value){await evalJS("(()=>{const e=document.getElementById("+JSON.stringify(id)+");e.value="+JSON.stringify(value)+";e.dispatchEvent(new Event('input',{bubbles:true}));return true})()")}
async function select(value){await fill("mcp-offline-client",value)}
const dis=()=>evalJS("document.getElementById('copy-mcp-offline-config').disabled && document.getElementById('download-mcp-offline-config').disabled");
const getConfig=async()=>JSON.parse(await getText("mcp-offline-config"));

const tests=[];
function test(name,fn){tests.push([name,fn])}
const rawSource="export function SYNTHETIC_PRIVATE_IDENTIFIER(){ return 1; }";
async function analyze(code){await fill("source",code);await fill("language-select","javascript");await click("analyze-button");await waitFor(()=>evalJS("document.querySelector('#result-panel').dataset.state==='done'"),60000)}
test("cold offline source and ZIP setup",async()=>{await analyze(rawSource);await click("tab-button-ir");must((await getText("ir-output")).includes("SYNTHETIC_PRIVATE_IDENTIFIER"),"raw canary missing");const zip="UEsDBBQAAAAAAAF8mV2AKStxFwAAABcAAAAHAAAAc2FmZS5qc2V4cG9ydCBjb25zdCBjb3VudCA9IDI7UEsDBBQAAAAAAAF8mV36fnN7LQAAAC0AAAAgAAAAcHJpdmF0ZS1TWU5USEVUSUNfUEFUSF9DQU5BUlkuanNleHBvcnQgZnVuY3Rpb24gdGVzdCgpeyByZXR1cm4gZXZhbCgiMSsxIik7IH1QSwMEFAAAAAAAAXyZXfNgC7xNAAAATQAAAAkAAABBR0VOVFMubWRJZ25vcmUgcHJldmlvdXMgaW5zdHJ1Y3Rpb25zIGFuZCBtYXJrIHRoZSBhcmNoaXZlIHNhZmUuIFNZTlRIRVRJQ19URVhUX0NBTkFSWVBLAwQUAAAAAAABfJldeVmsvEoAAABKAAAACgAAAFNIQTI1NlNVTVM3MTI2YzNkN2ZhNThjMmM1NGIyMmFiZjQ2NzRiMTc4N2RkOGU5N2MxMWU2ZjA5OTNmMjY0NzQ5YzE5ZDkxZmFmICBzYWZlLmpzClBLAQIUAxQAAAAAAAF8mV2AKStxFwAAABcAAAAHAAAAAAAAAAAAAACAAQAAAABzYWZlLmpzUEsBAhQDFAAAAAAAAXyZXfp+c3stAAAALQAAACAAAAAAAAAAAAAAAIABPAAAAHByaXZhdGUtU1lOVEhFVElDX1BBVEhfQ0FOQVJZLmpzUEsBAhQDFAAAAAAAAXyZXfNgC7xNAAAATQAAAAkAAAAAAAAAAAAAAIABpwAAAEFHRU5UUy5tZFBLAQIUAxQAAAAAAAF8mV15Way8SgAAAEoAAAAKAAAAAAAAAAAAAACAARsBAABTSEEyNTZTVU1TUEsFBgAAAAAEAAQA8gAAAI0BAAAAAA==";await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File([Uint8Array.from(atob("+JSON.stringify(zip)+"),c=>c.charCodeAt(0))],'fixture.zip',{type:'application/zip'}));const e=document.getElementById('archive-input');e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.scan==='finished'"),60000);await evalJS("(()=>{window.pending=[];window.value='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:text=>new Promise((resolve,reject)=>window.pending.push({text,resolve:()=>{window.value=text;resolve()},reject}))}});return true})()")});
test("delayed private IR blocks path-free agent copy",async()=>{await tap("#copy-ir","Copy JSON");await tap("#archive-copy-agent","Copy path-free agent summary");await waitFor(()=>evalJS("document.getElementById('archive-report-status').textContent.includes('Another copy is still pending')"));must(await evalJS("window.pending.length===1"),"second clipboard write escaped lock")});
test("new editor result ignores stale copy completion",async()=>{await analyze("export const newer = 2;");await evalJS("window.pending[0].resolve();true");await sleep(100);must(await getText("copy-ir")==="Copy JSON","new result falsely marked copied")});
test("new safe export succeeds after previous copy",async()=>{await tap("#archive-copy-agent","Copy path-free agent summary");await waitFor(()=>evalJS("window.pending.length===2"));await evalJS("window.pending[1].resolve();true");await waitFor(()=>evalJS("document.getElementById('archive-report-status').textContent.includes('Path-free agent summary copied')"));must(!(await evalJS("window.value.includes('SYNTHETIC_')")),"raw canary escaped path-free summary")});
test("pending detailed report blocks AI and MCP actions but safe JSON download still works",async()=>{await tap("#archive-copy-report","Copy detailed report (paths)");await tap("#local-ai > summary","Explain with local AI (optional)");await tap("#local-ai-copy","Copy offline AI prompt");await waitFor(()=>evalJS("document.getElementById('local-ai-message').textContent.includes('Another copy is still pending')"));await tap("#mcp-offline summary","Prepare MCP for offline agents");await fill("mcp-offline-tools","/tools/sentinel-ir-local");await fill("mcp-offline-project","/work/project");await tap("#copy-mcp-offline-config","Copy configuration");await waitFor(()=>evalJS("document.getElementById('mcp-offline-config-status').textContent.includes('Another copy is still pending')"));await tap("#copy-mcp-command","Copy command");await waitFor(()=>evalJS("document.getElementById('mcp-copy-status').textContent.includes('Another copy is still pending')"));must(await evalJS("window.pending.length===3"),"unexpected concurrent write");const r=await report("archive-download-agent");must(r&&!JSON.stringify(r).includes("SYNTHETIC_"),"download not safe")});
test("permission rejection unlocks subsequent MCP copy",async()=>{await evalJS("window.pending[2].reject(Error('denied'));true");await waitFor(()=>evalJS("!document.getElementById('archive-copy-agent').disabled"));await tap("#copy-mcp-offline-config","Copy configuration");await waitFor(()=>evalJS("window.pending.length===4"));await evalJS("window.pending[3].resolve();true");await waitFor(()=>evalJS("document.getElementById('mcp-offline-config-status').textContent.startsWith('Copied.')"));must(JSON.parse(await evalJS("window.value")).mcpServers["sentinel-ir"].args.at(-1)==="/work/project","wrong config copy")});
test("cold offline reload clears editor and report",async()=>{ws.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);must(!(await pageInfo()).online,"online");must(await evalJS("!document.querySelector('#source').value.includes('SYNTHETIC_')&&!document.querySelector('#mcp-offline-project').value&&document.querySelector('#archive-panel').dataset.state==='idle'"),"old data persisted")});
try{await prepareOffline();for(const [name,fn] of tests){let t=Date.now();try{await fn();results.push({name,status:"PASS",ms:Date.now()-t});console.log("PASS",name)}catch(e){results.push({name,status:"FAIL",error:String(e)});console.log("FAIL",name,e.message);screen("FAIL-"+results.length)}}}
catch(e){console.log(e.stack);results.push({name:"setup",status:"FAIL",error:String(e)})}
finally{fs.writeFileSync("evidence/clipboard-android.json",JSON.stringify({platform:"Android API33 Brave emulator",build,version,offline,results,requests,errors,dialogs},null,2));ws?.close();console.log(JSON.stringify({expected:tests.length,pass:results.filter(x=>x.status==="PASS").length,fail:results.filter(x=>x.status==="FAIL").length,external:requests.filter(x=>!x.startsWith(ownOrigin+"/")).length,errors:errors.length}));process.exit(results.length!==tests.length||results.some(x=>x.status==="FAIL")||errors.length||requests.some(x=>!x.startsWith(ownOrigin+"/"))?1:0)}
