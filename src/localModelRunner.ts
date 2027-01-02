import { reviewEnergy } from "./reviewEnergy";
import { modelIdle } from "./modelIdle";
import { setupAssistant } from "./assistant";
import { workerReply } from "./modelCache";
import { Wllama, WllamaRuntimeError } from "@wllama/wllama";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { LOCAL_MODEL_PROFILES, modelProfile, type LocalModelProfile } from "./localModelProfiles";
import { parseLocalReport, reportIds, localReportPrompt, localReportSelection, renderLocalReport, type SafeLocalReport } from "./localModelReport";

import { requestPermission } from "./permission";
declare const __LOCAL_RUNTIME_BUILD__:string;

// Until this page has its own grant, attach no model actions or external URLs.
function startRunner() {
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const runtimeStatus=$("runtime-status"),runtimeMessage=$("runtime-message"),prepare=$<HTMLButtonElement>("prepare");
const select=$<HTMLSelectElement>("model-select"),fileInput=$<HTMLInputElement>("model-file"),description=$("model-description"),download=$<HTMLAnchorElement>("model-download"),size=$("model-size"),load=$<HTMLButtonElement>("model-load"),unload=$<HTMLButtonElement>("model-unload"),modelStatus=$("model-status");
const paste=$<HTMLButtonElement>("paste-report"),clear=$<HTMLButtonElement>("clear-report"),input=$<HTMLTextAreaElement>("report"),review=$<HTMLButtonElement>("review"),cancel=$<HTMLButtonElement>("cancel-review"),reviewStatus=$("review-status"),output=$("output");
const saver = $<HTMLInputElement>("battery-saver"), powerStatus = $("battery-status");
const showResult = $<HTMLButtonElement>("show-result");
const energy = reviewEnergy();
let cooldown: number | undefined, connectivity: number | undefined;
const LOCK="sentinel-ir-pwa:browser-review";
const scope=new URL("./",location.href).href,workerUrl=new URL("./sw.js",location.href).href;
let ready=false,checking=false,prepareInFlight=false,cacheRevision=0;
let model:Wllama|undefined,profile:LocalModelProfile|undefined,releaseLock:(()=>void)|undefined;
let loadController:AbortController|undefined,reviewController:AbortController|undefined,closing=false;
let cancelReviewOperation:((reason:string)=>void)|undefined;
let clearReviewTimers:(()=>void)|undefined;
const idle = modelIdle(() => {
  if (model && profile && !loadController && !reviewController && !closing) {
    void closeModel("Model unloaded after inactivity. Your report and result are still here. Load manually to review again.");
  }
});
document.addEventListener("visibilitychange", () => idle.check(document.hidden));
window.addEventListener("pageshow", () => idle.check(document.hidden));
const REVIEW_ABORT_GRACE_MS=5000;
let report:SafeLocalReport|null=null,reportRevision=0;
let leaveGuardActive=false;
function warnBeforeLeave(event:BeforeUnloadEvent){
  event.preventDefault();
  event.returnValue="";
}
// Keep reports and model sessions in memory only. Warn when leaving would
// discard a report or active model, and remove the listener when idle.
function syncLeaveGuard(){
  const needed=Boolean(input.value.length||model||loadController||reviewController||releaseLock||closing);
  if(needed===leaveGuardActive)return;
  leaveGuardActive=needed;
  if(needed)window.addEventListener("beforeunload",warnBeforeLeave);
  else window.removeEventListener("beforeunload",warnBeforeLeave);
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function status(state:string,text:string){modelStatus.dataset.state=state;modelStatus.textContent=text;}
function refreshControls(){
  const busy = Boolean(loadController || model || releaseLock || closing);
  prepare.disabled = prepareInFlight || checking || busy;
  select.disabled = fileInput.disabled = busy;
  load.disabled = !ready || busy || !fileInput.files?.[0] || !navigator.locks?.request;
  unload.disabled = !busy || closing;
  const blocked = !energy.canStart(saver.checked, document.hidden);
  review.disabled = !ready || !model || !profile || !report || Boolean(loadController || reviewController || closing) || blocked;
  cancel.disabled = !reviewController;
  review.textContent = showResult.hidden ? "Review locally" : "Run again";
  powerStatus.hidden = !blocked || Boolean(reviewController);
  powerStatus.textContent = powerStatus.hidden ? "" : document.hidden
    ? "Return to this tab to start a review."
    : "Battery saver is on. Review will be available one minute after the last start.";
  window.clearTimeout(cooldown);
  if (blocked && !document.hidden && !reviewController)
    cooldown = window.setTimeout(refreshControls, energy.remaining());
  syncLeaveGuard();
  scheduleConnectivityCheck();
}
function forgetResult(){
  energy.forget();
  showResult.hidden = true;
  output.hidden = true;
  output.textContent = "";
}
showResult.onclick = () => {
  if (!showResult.hidden && !output.hidden) output.focus();
};
saver.onchange = refreshControls;
function showRuntime(ok:boolean,message:string,state=ok?"ready":"unavailable"){ready=ok;runtimeStatus.dataset.state=state;runtimeStatus.textContent=ok?"Offline model engine ready":"Optional model engine not ready";runtimeMessage.textContent=message;refreshControls();}
async function checkRuntime(repair=false){const id=++cacheRevision;checking=true;refreshControls();const active=navigator.serviceWorker?.controller;try{if(!active||active.scriptURL!==workerUrl){if(id===cacheRevision)showRuntime(false,"Prepare once while connected. The standard Sentinel PWA does not depend on this optional engine.");return false;}const r=await workerReply(active,repair);if(id!==cacheRevision)return false;if(r.version!==__LOCAL_RUNTIME_BUILD__||navigator.serviceWorker.controller!==active){showRuntime(false,"A different runner version is active. Reload to continue without mixing assets.");return false;}if(r.total>0&&r.missing===0){showRuntime(true,"Verified all optional engine assets for this build. You can now turn off the network.");return true;}showRuntime(false,"Engine cache is incomplete. Prepare it again while connected.");return false;}catch{if(id===cacheRevision)showRuntime(false,"Could not verify the optional engine cache.");return false;}finally{if(id===cacheRevision){checking=false;refreshControls();}}}
prepare.onclick=async()=>{if(prepareInFlight||model||loadController||releaseLock)return;if(!navigator.onLine){await checkRuntime();return;}if(!navigator.serviceWorker||!navigator.locks?.request){showRuntime(false,"This browser lacks safe offline cache or review coordination support.");return;}prepareInFlight=true;refreshControls();runtimeMessage.textContent="Preparing optional engine…";try{await navigator.locks.request(LOCK,{ifAvailable:true},async lock=>{if(!lock){runtimeMessage.textContent="Finish the active browser review or resume after MCP first.";return;}const r=await navigator.serviceWorker.register(workerUrl,{scope});await r.update().catch(()=>{});for(let i=0;i<100;i++){if(r.waiting){r.waiting.postMessage({type:"MODEL_SKIP_WAITING"});}const active=navigator.serviceWorker.controller;if(active?.scriptURL===workerUrl){if(await checkRuntime(true))return;if(r.installing||r.waiting){await sleep(600);continue;}break;}if(!r.installing&&!r.waiting&&!r.active)break;await sleep(600);}if(!ready)showRuntime(false,"Preparation did not finish. Check connectivity and available browser storage, reload this page, and retry.");});}catch{showRuntime(false,"Optional engine preparation failed. Check connectivity and available browser storage before retrying.");}finally{prepareInFlight=false;refreshControls();}};
// Browser-driven activation can happen outside the normal Prepare action.
// Invalidate the version and cancel the old session before any late output
// can replace this warning or keep the shared model/MCP review lock held.
navigator.serviceWorker?.addEventListener("controllerchange",()=>{if(model||loadController||reviewController||releaseLock){showRuntime(false,"The optional engine changed. Reload this page before using models again.");forgetResult();reviewStatus.textContent="The optional engine changed. Review canceled; reload before another review.";void closeModel("Old model session closed. Reload before loading another model.");}else if(!prepareInFlight)void checkRuntime();});
// A browser may evict the cache or change connectivity without reloading
// the optional runner. Revalidate only when idle; never fetch or prepare
// automatically. An active model is already in memory and keeps its lock.
let lastOnline=navigator.onLine;
function checkIdleRuntime(){lastOnline=navigator.onLine;if(!prepareInFlight&&!model&&!loadController&&!releaseLock&&!closing)void checkRuntime();}
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")checkIdleRuntime();});
window.addEventListener("online",checkIdleRuntime);
window.addEventListener("offline",checkIdleRuntime);
// A fallback for missed connectivity events. Never wake a hidden tab or a
// loaded inference session. A load always verifies the full cache separately.
function scheduleConnectivityCheck(){
  window.clearTimeout(connectivity);
  if(document.hidden || !ready || checking || prepareInFlight || model || loadController || releaseLock || closing) return;
  connectivity = window.setTimeout(()=>{
    if(document.hidden) return;
    if(navigator.onLine !== lastOnline) checkIdleRuntime();
    else scheduleConnectivityCheck();
  }, 30_000);
}
document.addEventListener("visibilitychange",refreshControls);
window.addEventListener("pageshow",refreshControls);
function updateProfile(){const p=modelProfile(select.value);if(!p)return;description.textContent=p.description;size.textContent=`Pinned file: ${(p.size/1000000).toFixed(0)} MB · SHA-256 verified before loading.`;download.href=p.download;
  const [repo, release] = p.download.split("/resolve/");
  $<HTMLAnchorElement>("model-card").href = repo + "/tree/" + release.split("/")[0];fileInput.value="";status("idle","No model loaded.");refreshControls();}
for(const p of LOCAL_MODEL_PROFILES){const option=document.createElement("option");option.value=p.id;option.textContent=p.title;select.append(option);}const requestedProfile=new URL(location.href).searchParams.get("profile");if(requestedProfile&&modelProfile(requestedProfile))select.value=requestedProfile;select.addEventListener("change",()=>{
  forgetResult();
  reviewStatus.textContent = report ? "Model changed. Review the current report again." : "Paste a Sentinel report.";
  updateProfile();
});fileInput.addEventListener("change",()=>{
  if(model||loadController||releaseLock||closing)return;
  status("idle",fileInput.files?.[0]?"Model file selected. Verify and load before review.":"No model loaded.");
  refreshControls();
});updateProfile();
async function verifyFile(file:File,p:LocalModelProfile,signal:AbortSignal){if(file.size!==p.size)throw Error("The file size does not match the selected release.");const magic=new TextDecoder().decode(await file.slice(0,4).arrayBuffer());if(magic!=="GGUF")throw Error("This is not a GGUF file.");const hash=sha256.create();const reader=file.stream().getReader();let bytes=0,last=0;try{for(;;){if(signal.aborted)throw new DOMException("Canceled","AbortError");const {done,value}=await reader.read();if(done)break;hash.update(value);bytes+=value.length;const pct=Math.floor(bytes/file.size*100);if(pct>=last+5){last=pct;status("loading",`Verifying model file ${pct}%…`);}}if(signal.aborted)throw new DOMException("Canceled","AbortError");if(bytes!==p.size||bytesToHex(hash.digest())!==p.sha256)throw Error("The model checksum does not match the pinned release.");}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}}
async function destroyModel(){const current=model;model=undefined;profile=undefined;try{await current?.exit();}catch{} }
async function closeModel(message="No model loaded."){
  if(closing)return;idle.stop();closing=true;loadController?.abort();
  // Detach the review before aborting or destroying its runtime. Even if
  // an old promise never settles, its controller/timers cannot retain UI
  // busy state or cancel a future session. Its finally checks identity.
  const activeReview=reviewController;reviewController=undefined;
  cancelReviewOperation=undefined;clearReviewTimers?.();clearReviewTimers=undefined;
  activeReview?.abort();reportRevision++;refreshControls();
  status("loading","Unloading model…");await destroyModel();releaseLock?.();releaseLock=undefined;
  closing=false;status("idle",message);refreshControls();
}
load.onclick=async()=>{const p=modelProfile(select.value),file=fileInput.files?.[0];if(!ready||!p||!file||model||loadController||releaseLock||!navigator.locks?.request)return;const ctrl=new AbortController();loadController=ctrl;refreshControls();status("loading","Requesting the model review lock…");try{await navigator.locks.request(LOCK,{ifAvailable:true},async lock=>{if(!lock){status("error","Another Sentinel tab is reviewing or paused for MCP. Finish or resume there first.");return;}if(ctrl.signal.aborted)return;let release:()=>void=()=>{};const held=new Promise<void>(resolve=>release=resolve);releaseLock=release;let timer:number|undefined,runtimeStarted=false;try{
      // Cache storage can be evicted while this visible tab is idle. Never hash
      // hundreds of MB or start the inference worker using only an earlier badge.
      if(!await checkRuntime()){if(!ctrl.signal.aborted)status("error","Optional engine cache could not be verified. Prepare it while connected.");return;}
      if(ctrl.signal.aborted)return;
      await verifyFile(file,p,ctrl.signal);if(ctrl.signal.aborted)return;status("loading","Loading verified model locally…");runtimeStarted=true;const m=new Wllama({default:"./wllama.wasm"},{allowOffline:true,suppressNativeLog:true,logger:{debug(){},log(){},warn(){},error(){}}});model=m;timer=window.setTimeout(()=>{ctrl.abort();status("error","Model loading timed out. Unloading; close this tab if its worker cannot finish.");void m.exit().catch(()=>{});},120000);await m.loadModel([file],{n_ctx:1024,n_threads:1,n_gpu_layers:0,reasoning_budget_tokens:p.reasoningBudget});if(timer!==undefined){clearTimeout(timer);timer=undefined;}if(ctrl.signal.aborted||model!==m){await m.exit().catch(()=>{});return;}profile=p;loadController=undefined;status("loaded",`${p.title} loaded locally. Auto-unload after 5 minutes idle or 1 minute idle in the background. Unload before switching models or using MCP.`);refreshControls();idle.start(document.hidden);await held;}catch(err){if(!ctrl.signal.aborted){status("error",err instanceof Error?err.message:"Local model could not load.");
      // Integrity is still checked by the service worker at fetch time. If
      // storage changed after preflight, refresh the readiness indication.
      if(runtimeStarted)await checkRuntime();
    }}finally{if(timer!==undefined)clearTimeout(timer);idle.stop();await destroyModel();release();if(releaseLock===release)releaseLock=undefined;}});}catch{if(!ctrl.signal.aborted)status("error","This browser could not coordinate a local model session.");}finally{if(loadController===ctrl)loadController=undefined;refreshControls();}};
unload.onclick=()=>{if(reviewController)reviewStatus.textContent="Review canceled. Load a model to review this report again.";void closeModel("Model unloaded. The review lock is released.");};
function newReport(){
  reportRevision++;
  cancelReviewOperation?.("Report changed");
  report = parseLocalReport(input.value);
  const selected = modelProfile(select.value);
  if (report && selected && !output.hidden && energy.matches(selected.sha256, input.value)) {
    reviewStatus.textContent = "Same report and model. Showing the previous result without running AI again.";
  } else {
    forgetResult();
    reviewStatus.textContent = report ? "Report normalized locally. Only fixed findings and counters can reach the model."
      : input.value.trim() ? "This is not a supported current Sentinel report. Paste the offline prompt or path-free agent JSON; raw code is not accepted." : "Paste a Sentinel report.";
  }
  refreshControls();
}
input.addEventListener("input",newReport);clear.onclick=()=>{input.value="";newReport();};
function acceptReportPaste(value: string): boolean {
  if (parseLocalReport(value)) return true;
  reviewStatus.textContent = "Paste a valid offline prompt or path-free agent JSON. The current report is unchanged.";
  return false;
}
input.addEventListener("paste", event => {
  if (!report || !event.clipboardData) return;
  const next = input.value.slice(0, input.selectionStart) + event.clipboardData.getData("text/plain") +
    input.value.slice(input.selectionEnd);
  if (!acceptReportPaste(next)) event.preventDefault();
});
paste.onclick = async () => {
  const revision = reportRevision;
  try {
    const value = await navigator.clipboard.readText();
    if (revision !== reportRevision || !acceptReportPaste(value)) return;
    input.value = value;
    newReport();
  } catch {
    if (revision === reportRevision) reviewStatus.textContent = "Clipboard unavailable. Paste manually.";
  }
};
review.onclick=async()=>{
  idle.check(document.hidden);
  if(!model||!profile||!report||reviewController||!ready||loadController||closing)return;
  if(!energy.canStart(saver.checked,document.hidden)){refreshControls();return;}
  const currentModel=model,p=profile,r=report,revision=++reportRevision;
  const ids=reportIds(r);
  if(!ids.length){output.textContent=renderLocalReport(r);output.hidden=false;reviewStatus.textContent="No eligible findings for the model to rank. Showing Sentinel’s own review.";return;}
  idle.stop();
  energy.started();
  showResult.hidden = true;
  const ctrl=new AbortController();reviewController=ctrl;output.hidden=true;refreshControls();reviewStatus.textContent="Reviewing fixed metadata locally…";
  const current=()=>reportRevision===revision&&model===currentModel&&reviewController===ctrl;
  let graceTimer:number|undefined;
  const requestStop=(reason:string)=>{
    ctrl.abort();
    if(graceTimer!==undefined)return;
    // AbortSignal alone cannot settle a RPC to a silently terminated or
    // unresponsive worker. Give a healthy worker time to finish its cancel.
    // If still blocked, unload this specific model before releasing the lock.
    graceTimer=window.setTimeout(()=>{
      if(reviewController!==ctrl||model!==currentModel||closing)return;
      if(current()){
        output.textContent=renderLocalReport(r);output.hidden=false;
        reviewStatus.textContent=reason+". The worker did not stop; showing Sentinel’s own review.";
      }
      void closeModel("Unresponsive model unloaded. Load again or use MCP.");
    },REVIEW_ABORT_GRACE_MS);
  };
  cancelReviewOperation=requestStop;
  const timer=window.setTimeout(()=>requestStop("Review timed out"),p.timeout);
  const clearOwnTimers=()=>{clearTimeout(timer);clearTimeout(graceTimer);};
  clearReviewTimers=clearOwnTimers;
  try{
    const result=await currentModel.createChatCompletion({messages:[{role:"user",content:localReportPrompt(r)}],max_tokens:96,temperature:0.1,cache_prompt:false,abortSignal:ctrl.signal,...(p.noThinking?{chat_template_kwargs:{enable_thinking:false}}:{}),response_format:{type:"json_schema",json_schema:{name:"sentinel_focus",strict:true,schema:{type:"object",properties:{focus:{type:"array",items:{enum:ids},minItems:1,maxItems:Math.min(5,ids.length)}},required:["focus"],additionalProperties:false}}}});
    if(!current())return;
    if(ctrl.signal.aborted){output.textContent=renderLocalReport(r);output.hidden=false;reviewStatus.textContent="Review canceled or timed out. Showing Sentinel’s own review.";return;}
    const focus=localReportSelection(result.choices[0]?.message?.content,r);
    if (focus) {
      energy.remember(p.sha256,input.value);
      showResult.hidden = false;
    }
    output.textContent=renderLocalReport(r,focus);output.hidden=false;reviewStatus.textContent=focus?"Local model prioritized existing findings. Sentinel renders the review.":"Model output rejected. Showing Sentinel’s own review.";
  }catch(err){
    // Wllama reports a failed WASM runtime/worker through RuntimeError.
    // Its fatal proxy rejects all later calls. Do not retain a misleading
    // loaded badge or an exclusive review lock owned by that dead model.
    const runtimeFailed=err instanceof WllamaRuntimeError;
    if(current()){
      output.textContent=renderLocalReport(r);output.hidden=false;
      reviewStatus.textContent=runtimeFailed?"Model worker failed. Showing Sentinel’s own review.":ctrl.signal.aborted?"Review canceled or timed out. Showing Sentinel’s own review.":"Local model could not complete its review. Showing Sentinel’s own review.";
    }
    // A replacement report may already be visible. Never render old data,
    // but unload the old failed model even when its report is now stale.
    if(runtimeFailed&&model===currentModel&&!closing)await closeModel("Failed model unloaded. Load again or use MCP.");
  }finally{
    clearOwnTimers();
    if(clearReviewTimers===clearOwnTimers)clearReviewTimers=undefined;
    if(cancelReviewOperation===requestStop)cancelReviewOperation=undefined;
    if(reviewController===ctrl){
      reviewController=undefined;
      if(model===currentModel&&!closing)idle.start(document.hidden);
    }
    refreshControls();
  }
};
cancel.onclick=()=>{if(cancelReviewOperation){reviewStatus.textContent="Cancel requested…";cancelReviewOperation("Review canceled");}};
window.addEventListener("pagehide",()=>{
  window.clearTimeout(connectivity);
  window.clearTimeout(cooldown);
  if (reviewController) reviewStatus.textContent="Review canceled when leaving this page.";
  if (model||loadController||reviewController||releaseLock) void closeModel();
});
newReport();
void checkRuntime();
$("model-controls").hidden = false;
$("runtime-help").hidden = true;

}

const enable = document.getElementById("enable-models")!;
enable.hidden = false;
document.getElementById("runtime-help")!.hidden = true;
enable.onclick = () => requestPermission("models", () => {
  enable.hidden = true;
  startRunner();
  document.getElementById("model-select")!.focus();
});
setupAssistant();
enable.click();
