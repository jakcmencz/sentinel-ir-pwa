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
const tests=[
 ["1000-text-batches",async()=>{
    await openZip("thousand-before");const a=await report("archive-download-agent");must(a.coverage.inspected===100,"First batch not 100");
    let n=1;for(let i=0;i<12&&await visible("archive-resume");i++){await click("archive-resume");await terminal();n++;}
    const b=await report("archive-download-agent");must(b.analysisId===a.analysisId&&b.revision===10&&b.coverage.inspected===1000&&b.coverage.complete===0,"1000-file coverage/revision wrong");
    must(n===10,"Wrong number of batches");return {batches:n,coverage:b.coverage,revision:b.revision};
 }],
 ["1000-compare-real-changes",async()=>({summary:await compare("thousand-before","thousand-after",["10 changed","5 added","5 removed","985 same bytes","0 unknown","1005/1005 path groups verified"])} )],
 ["1000-compare-reordered",async()=>({summary:await compare("thousand-before","thousand-reorder",["0 changed","0 added","0 removed","1000 same bytes","0 unknown"])} )],
 ["999-manifest-hashes",()=>verify("manifest-999",{matched:999,mismatched:0,references:999,unlistedFiles:0})],
 ["999-manifest-one-mismatch",()=>verify("manifest-999-mismatch",{matched:998,mismatched:1,references:999})],
 ["checksum-list-count-cap",()=>verify("manifest-count-limit",{manifests:33,validManifests:32,skippedManifests:1,matched:32})],
 ["checksum-record-cap-exact",()=>verify("manifest-record-limit",{references:1000,matched:1,missingTargets:999})],
 ["checksum-record-cap-overflow",()=>verify("manifest-record-overflow",{references:0,matched:0,skippedManifests:1})],
 ["compare-16mb-exact",async()=>({summary:await compare("bytebudget-16m","bytebudget-16m",["8 same bytes","0 unknown"])} )],
 ["compare-18mb-output-limit",async()=>({summary:await compare("bytebudget-16m","bytebudget-18m",["8 same bytes","1 unknown","0 added"])} )],
 ["checksum-actual-output-budget",()=>verify("checksum-bytebudget",{matched:7,unverified:1,references:8})],
 ["oversized-entry-neighbor",async()=>{await openZip("oversized-file");const r=await report("archive-download-report");must(r.coverage.complete===1&&r.coverage.notEligible===1,"Oversized item hid neighbor");must(r.files.some(f=>f.inventoryStatus==="Too large"),"Oversize not labeled");return {coverage:r.coverage};}],
 ["entry-limit-recovery",async()=>{await clearArchive();await autoCheck(true);await injectFile(fixture("over-entry-limit"));await terminal();must(await evalJS("document.querySelector('#archive-panel').dataset.state==='error'"),"Too many entries accepted");must(!(await report("archive-download-agent")),"Stale export after bad archive");await openZip("cycle-a");const x=await report("archive-download-agent");must(x.coverage.inspected===4,"Recovery failed");return {recovered:x.coverage};}],
 ["compressed-input-cap",async()=>{await clearArchive();await evalJS("(()=>{const t=new DataTransfer();t.items.add(new File([new Uint8Array(16*1024*1024+1)],'over.zip',{type:'application/zip'}));const e=document.getElementById('archive-input');e.files=t.files;e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");await terminal();must(await evalJS("document.querySelector('#archive-panel').dataset.state==='error'"),"Oversized input accepted");must((await getText("archive-status")).includes("16 MiB"),"Wrong error");return {error:await getText("archive-status")};}],
 ["cancel-checksum-immediate",async()=>{await openZip("manifest-999",false);const running=await evalJS("(()=>{const b=document.getElementById('archive-integrity-run');b.click();const started=document.getElementById('archive-integrity').dataset.verification==='running';b.click();return started})()");must(running,"Cancellation not exercised");await sleep(1200);must(await evalJS("document.getElementById('archive-integrity-summary').hidden"),"Canceled result appeared");must((await getText("archive-integrity-status")).includes("canceled"),"Cancellation not reported");return {canceled:true};}],
 ["cancel-comparison-immediate",async()=>{await chooseComparison("thousand-before","thousand-after");const started=await evalJS("(()=>{document.getElementById('compare-start').click();const active=document.getElementById('compare-panel').dataset.comparison==='running';document.getElementById('compare-cancel').click();return active})()");must(started,"Comparison did not start");await sleep(1200);must(await evalJS("document.getElementById('compare-summary').hidden"),"Canceled comparison produced results");return {canceled:true};}],
 ["12-repeated-cross-operations",async()=>{
    const draft=await freshEditor(),seen=new Set();let comparisons=0,verifies=0,staleRejected=0;
    for(let i=0;i<12;i++){
      const id=i%2?"cycle-b":"cycle-a";
      const r=await verify(id,{matched:i%2?3:4,mismatched:i%2?1:0},true);
      must(!seen.has(r.analysisId),"Reused analysis ID");seen.add(r.analysisId);verifies++;
      const before=await report("archive-download-agent");
      await compare("cycle-a","cycle-b",["1 changed","4 same bytes"]);comparisons++;
      const after=await report("archive-download-agent");must(isDeepStrictEqual(before,after),"Report changed during compare");
      // A stale checksum revision can never navigate to the active result.
      await evalJS("document.getElementById('archive-report-lookup').open=true;document.getElementById('archive-report-reference').value="+JSON.stringify(r.analysisId+"/1/#1")+";true");must(await click("archive-report-open"),"Lookup unavailable");
      must((await getText("archive-lookup-status")).includes("different analysis or revision"),"Stale ref accepted");staleRejected++;
      must(await evalJS("document.getElementById('source').value")===draft,"Editor draft lost");
      if(i===3||i===7||i===11)await memory("repeat-"+(i+1));
    }
    await clearArchive();await click("compare-clear");await sleep(3000);await memory("after-clear");
    must(await evalJS("document.getElementById('source').value")===draft,"Draft lost on clear");
    return {verifies,comparisons,staleRejected,distinctIds:seen.size,draftPreserved:true};
 }],
 ["recovery-after-repeat-and-cold-restart",async()=>{
   ws.close();adb("shell","am","force-stop",PKG);await sleep(1000);await openReady();
   await waitFor(()=>evalJS("document.querySelector('#offline-status')?.dataset.cache==='ready'"),90000);
   const p=await pageInfo();must(!p.online&&p.build===BUILD,"Cold restart lost offline cache");await installDownloadObserver();
   const r=await verify("cycle-a",{matched:4,mismatched:0},true);await memory("restart-recovery");return r;
 }]
];
function saveStress(){
fs.mkdirSync("evidence",{recursive:true});
fs.writeFileSync("evidence/postmerge-stress-results.json",JSON.stringify({platform:"Android API 33 actual Brave (emulator)",build,version,offline,expected:tests.length,results,metrics,requests,errors,dialogs},null,2));
}
try {
  await prepareOffline();await memory("cold-offline");
  for(const [name,fn] of tests){
    const t=Date.now();
    try {must(!(await pageInfo()).online,"Not offline"); const details=await fn(); results.push({name,status:"PASS",ms:Date.now()-t,details});console.log("PASS",name,JSON.stringify(details));if(/1000-text|999-manifest-hashes|compare-18mb|checksum-actual/.test(name))screen(name);}
    catch(e){results.push({name,status:"FAIL",ms:Date.now()-t,error:String(e)});console.log("FAIL",name,e.stack);screen("FAIL-"+name);}
    if([1,5,10,14].includes(results.length))await memory("phase-"+results.length);
    saveStress();
  }
  screen("final");
} catch(e){console.log("FATAL",e.stack);errors.push(String(e));screen("fatal");}
finally{saveStress();ws?.close();console.log("POSTMERGE STRESS SUMMARY",JSON.stringify({offline,build,version,expected:tests.length,total:results.length,pass:results.filter(x=>x.status==="PASS").length,fail:results.filter(x=>x.status==="FAIL").length,external:requests.filter(x=>!x.startsWith(ownOrigin+"/")).length,errors:errors.length,metrics}));process.exit(results.length!==tests.length||results.some(x=>x.status==="FAIL")||errors.length||requests.some(x=>!x.startsWith(ownOrigin+"/"))?1:0);}
