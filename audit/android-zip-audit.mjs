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
function assertions(c,s,initial,agent){
  const e=c.expected, issues=[];
  const eq=(name,v,w)=>{if(!isDeepStrictEqual(v,w))issues.push({assertion:name,expected:w,actual:v??null})};
  const ok=(name,v)=>{if(!v)issues.push({assertion:name,expected:true,actual:!!v})};
  const report=s.report, files=report?.files||[];
  if(e.state)eq("state",s.state,e.state);
  if(e.scan)eq("scan",s.scan,e.scan);
  if(e.noReport)eq("No report",report,null);
  if(e.acceptableStates)ok("acceptable state",e.acceptableStates.includes(s.state));
  if(e.ifDoneComplete!==undefined&&s.state==="done")eq("complete count",report?.coverage?.complete,e.ifDoneComplete);
  if(e.noComplete)ok("No successful analysis for malformed archive",files.every(f=>f.analysisStatus!=="Complete"));
  if(e.noCompleteExcept)ok("Only legitimate neighboring entry can complete",files.every(f=>f.path===e.noCompleteExcept||f.analysisStatus!=="Complete"));
  if(e.coverage)for(const[k,v]of Object.entries(e.coverage))eq("coverage."+k,report?.coverage?.[k],v);
  if(e.initialCoverage)for(const[k,v]of Object.entries(e.initialCoverage))eq("first batch coverage."+k,initial?.report?.coverage?.[k],v);
  if(e.files)for(const f of e.files){
    const row=files.filter(x=>x.path===f.path)[f.occurrence||0];ok("entry present "+f.path,!!row);if(!row)continue;
    for(const[k,v]of Object.entries(f)){
      if(k==="path"||k==="occurrence")continue;
      if(k==="pathWarningsContains")for(const w of v)ok(f.path+" warning "+w,row.pathWarnings?.includes(w));
      else eq(f.path+" "+k,row[k],v);
    }
  }
  if(report){
    eq("unique entry ids",new Set(files.map(x=>x.entry)).size,files.length);
    eq("coverage total",report.coverage.totalFiles,files.length);
    eq("coverage denominator",report.coverage.analyzed+report.coverage.failed+report.coverage.skippedByBudget+report.coverage.candidatesNotProcessed+report.coverage.notEligible,files.length);
    eq("coverage percent",report.coverage.percent,files.length?Math.floor(report.coverage.analyzed*100/files.length):0);
    ok("no risk assigned to incomplete/non-parsed",files.every(f=>f.analysisStatus==="Complete"||!f.risk));
  }
  if(e.canaries){
    ok("agent export present",!!agent);
    if(agent){eq("agent schema",agent.schema,"sentinel-ir-zip-agent-summary-v1");for(const marker of e.canaries)ok("agent excludes canary "+marker,!JSON.stringify(agent).includes(marker));}
    if(report)ok("detailed report excludes source",!JSON.stringify(report).includes(e.canaries[0]));
  }
  return issues;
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
async function injectFile(c){
 const bytes=fs.readFileSync(join(fixtureDir,c.file));
 must(bytes.length===c.bytes&&createHash("sha256").update(bytes).digest("hex")===c.sha256,"Fixture integrity mismatch "+c.id);
 must(bytes.length<=17*1024*1024,"Unexpectedly large synthetic fixture");
 await evalJS("window.__zipAuditChunks=[];true");
 for(let i=0;i<bytes.length;i+=65536){
   const b64=bytes.subarray(i,i+65536).toString("base64");
   await evalJS("window.__zipAuditChunks.push(Uint8Array.from(atob("+JSON.stringify(b64)+"),c=>c.charCodeAt(0)));true");
 }
 await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File(window.__zipAuditChunks,"+JSON.stringify(c.file.split("/").pop())+",{type:'application/zip'}));window.__zipAuditChunks=[];const e=document.querySelector('#archive-input');e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
 await waitFor(()=>evalJS("document.querySelector('#archive-panel').dataset.state!=='idle'"),12000);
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
try{
 await prepareOffline();
 for(const c of mine){
   const start=Date.now();let observed,initial,agent,issues=[];
   try{
     must(!(await pageInfo()).online,"Network unexpectedly connected");
     // Reset previous project and configure auto analysis for this fixture.
     // A rejected archive intentionally hides Clear and leaves data-state=error.
     // The next input change safely resets that state; do not wait for idle.
     if(await visible("archive-clear"))await click("archive-clear");
     await waitFor(()=>evalJS("['idle','error'].includes(document.querySelector('#archive-panel').dataset.state)"),12000);
     await evalJS("(()=>{const e=document.querySelector('#archive-auto');e.checked="+(c.scenario!=="cancel"&&c.scenario!=="inventory") +";e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
     if(c.scenario==="burst")await evalJS("(()=>{window.__auditMutations=0;new MutationObserver(records=>window.__auditMutations+=records.length).observe(document.querySelector('#archive-summary'),{childList:true});return true})()");
     await injectFile(c);
     if(c.scenario==="cancel"){
       await terminal();
       // Request cancel exactly while the batch is running, on the same Android event loop.
       let wasRunning=await evalJS("new Promise(resolve=>{const p=document.querySelector('#archive-panel');document.querySelector('#archive-analyze').click();const t=setInterval(()=>{if(p.dataset.scan==='running'){clearInterval(t);document.querySelector('#archive-clear').click();resolve(true)}},5);setTimeout(()=>{clearInterval(t);resolve(false)},5000)})");
       must(wasRunning,"Cancel gesture not exercised before batch completed");
       await terminal();initial=await snapshot();must(initial.scan==="partial","Cancel did not enter partial state");
     }else await terminal();
     if(c.scenario==="inventory"){
       must(await evalJS("document.querySelector('#archive-panel').dataset.scan==='idle'"),"Inventory-only unexpectedly analyzed code");
       must(await evalJS("document.querySelector('#archive-summary').innerText.includes('0 files checked')"),"Inventory incorrectly reports analyzed files");
       must(await click("archive-analyze"),"Manual analysis button missing");await terminal();
     }
     if(c.scenario==="resume"||c.scenario==="burst")initial=await snapshot();
     if(c.scenario==="resume"||c.scenario==="cancel"||c.scenario==="burst"){
       for(let i=0;i<(c.scenario==="burst"?12:4)&&await visible("archive-resume");i++){await click("archive-resume");await terminal();}
     }
     observed=await snapshot();
     if(c.scenario==="privacy")agent=await report("archive-download-agent");
     issues=assertions(c,observed,initial,agent);
     if(c.scenario==="burst"){
       const mutations=await evalJS("window.__auditMutations");
       observed.summaryMutations=mutations;
       must(Number.isFinite(mutations)&&mutations<700,"Excessive ZIP summary DOM replacements: "+mutations);
       must(observed.summary.includes("0/1000 files fully parsed")&&observed.summary.includes("1000/1000 files checked"),"Text-only coverage headline is misleading");
     }
     if(c.id==="37-public-mcp-pack"){
       must(observed.summary.includes("14/24 files fully parsed")&&observed.summary.includes("24/24 files checked"),"Release package coverage headline is misleading");
       must(observed.report.files.find(f=>f.path==="release.patch")?.detail?.includes("Patch was not applied"),"Patch check not labeled");
       must(observed.report.files.find(f=>f.path==="SHA256SUMS")?.detail?.includes("hashes were not verified"),"Checksum text check not labeled");
     }
     if(c.expected.openSource||c.expected.textPreview){
       const goal=c.expected.openSource||c.expected.textPreview;
       const row=observed.report.files.find(f=>f.path===goal.path);must(row,"Preview entry missing");
       const before=await evalJS("document.querySelector('#source').value");
       await evalJS("document.querySelector('#archive-detail').open=true;true");
       await sleep(350);
       await evalJS("(()=>{const e=document.querySelector('#archive-search');e.value="+JSON.stringify("#"+row.entry)+";e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
       await waitFor(()=>evalJS("!!document.querySelector('#archive-list .archive-view-ir')"));
       await evalJS("document.querySelector('#archive-list .archive-view-ir').click();true");
       await waitFor(()=>visible("archive-open-source"));
       must(await click("archive-open-source"),"Preview button unavailable");
       if(c.expected.openSource){
         await waitFor(()=>evalJS("document.querySelector('#source').value.includes("+JSON.stringify(goal.contains)+")"),25000);
       }else{
         await waitFor(()=>evalJS("!document.querySelector('#archive-text-view').hidden&&document.querySelector('#archive-text-preview').textContent.includes("+JSON.stringify(goal.contains)+")"),25000);
         must(await evalJS("document.querySelector('#source').value")===before,"Text preview overwrote source editor");
       }
       const after=await snapshot();
       must(isDeepStrictEqual(after.report,observed.report),"Opening nested source changed report");
       screen("preview-"+c.id);
     }
     // Independently verify structural invariants and absence of unexpected export canaries.
     must(!(await pageInfo()).online,"Network became connected during test");
   }catch(e){issues.push({assertion:"runner exception",actual:String(e)});try{observed=await snapshot()}catch{}}
   const item={id:c.id,category:c.category,status:issues.length?"FAIL":"PASS",ms:Date.now()-start,issues,observed,initial,agent};results.push(item);
   console.log(item.status,c.id,item.ms+"ms",observed?.state+"/"+observed?.scan,issues.length?JSON.stringify(issues):"");
   if(issues.length)screen("zip-"+c.id);
   save();
   // Recover a stalled controller between fixtures; no result is retroactively relabeled.
   if(issues.some(i=>i.assertion==="runner exception")){
     try{
       const p=await pageInfo();
       if(!p||p.online||p.cache!=="ready"||!(await evalJS("['idle','error','done'].includes(document.querySelector('#archive-panel').dataset.state)")))throw Error("Page not ready");
     }catch(e){console.log("Reconnecting after harness loss:",e.message);ws?.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);must(!(await pageInfo()).online,"Recovery lost offline state");await installDownloadObserver();}
   }
 }
} catch(e){console.log("FATAL",e.stack);errors.push(String(e));screen("fatal");}
finally{save();ws?.close();console.log("ZIP SUMMARY",JSON.stringify({shard,offline,version,build,expected:mine.length,total:results.length,pass:results.filter(x=>x.status==="PASS").length,fail:results.filter(x=>x.status==="FAIL").length,external:requests.filter(x=>!x.startsWith(ownOrigin+"/")).length,errors:errors.length}));process.exit(results.length!==mine.length||results.some(x=>x.status==="FAIL")||errors.length||requests.some(x=>!x.startsWith(ownOrigin+"/"))?1:0);}

