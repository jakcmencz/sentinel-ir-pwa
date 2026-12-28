(async()=>{
const $=s=>document.querySelector(s), sleep=ms=>new Promise(r=>setTimeout(r,ms));
let cycle=0,stage="start",errors=[],start=0,blobs=[],last=0;
const check=(x,msg)=>{if(!x)throw Error(msg)};
const wait=async(f,ms=30000)=>{let end=performance.now()+ms;while(!f()){check(performance.now()<end,"timeout at "+stage);await sleep(100)}};
const log=async(kind,data={})=>{
 const r=await fetch("/evidence",{method:"POST",body:JSON.stringify({kind,cycle,stage,elapsed:start?performance.now()-start:0,errors,...data})});
 check(r.ok,"local metrics unavailable");
};
addEventListener("error",e=>errors.push(String(e.message||"error")));
addEventListener("unhandledrejection",e=>errors.push(String(e.reason)));
addEventListener("securitypolicyviolation",e=>errors.push(e.violatedDirective));
const orig=URL.createObjectURL.bind(URL);
URL.createObjectURL=b=>{if(b.type==="application/json")blobs.push(b);return orig(b)};
const anchor=HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click=function(){if(!this.download?.startsWith("sentinel-ir-zip-"))return anchor.call(this)};
window.confirm=msg=>/^Discard the current ZIP analysis/.test(msg);
const press=s=>{const el=$(s);check(el&&!el.disabled&&el.getClientRects().length,"unavailable "+s);el.scrollIntoView({block:"center"});el.click()};
const deny=async s=>{
 blobs=[];press(s);await wait(()=>$("#permission-dialog")?.open,3000);
 check($("#permission-accept").disabled&&!$("#permission-check").checked,"preselected");
 press("#permission-decline");await sleep(100);
 check(!$("#permission-dialog")&&!blobs.length&&$("#local-ai-status").dataset.state==="locked"&&!$(".mcp-integration").getClientRects().length,"refusal failed");
};
try{
 await log("boot",{ua:navigator.userAgent});
 const fixtures={};
 for(const n of [2,101,1000])fixtures[n]=await (await fetch("./benign-"+n+".zip")).arrayBuffer();
 stage="core ready";await wait(()=>$("#offline-status")?.dataset.cache==="ready",90000);
 check($("#app-build").textContent.trim()==="cf384b10","wrong app build");
 start=performance.now();await log("ready");
 performance.setResourceTimingBufferSize(2000);
 do{
  cycle++;const t=performance.now();blobs=[];
  stage="permission";await deny(cycle%2?"#enable-ai":"#enable-mcp");
  stage="editor";let e=$("#source"),draft="const PRIVATE_LOCAL_MARKER_"+cycle+" = "+cycle+";";
  e.value=draft;e.dispatchEvent(new Event("input",{bubbles:true}));press("#analyze-button");
  await wait(()=>$("#result-panel").dataset.state==="done");
  stage="help";press(".assistant-help");await wait(()=>$("#assistant-panel").open);
  const q=$("#assistant-question");q.value="zip";q.dispatchEvent(new Event("input",{bubbles:true}));q.form.requestSubmit();
  await wait(()=>/ZIP/i.test($("#assistant-panel h2").textContent));
  press("#assistant-panel .sa-close");await wait(()=>!$("#assistant-panel").open);
  stage="ZIP";const n=[1000,2,101][cycle%3],dt=new DataTransfer();
  dt.items.add(new File([fixtures[n]],"benign-"+n+".zip",{type:"application/zip"}));
  const z=$("#archive-input");z.files=dt.files;z.dispatchEvent(new Event("change",{bubbles:true}));
  const state=$("#archive-panel").dataset;
  await wait(()=>state.state!=="idle");
  for(let batch=0;batch<12;batch++){
   await wait(()=>state.state==="error"||state.state==="done"&&state.scan!=="running",120000);
   check(state.state==="done","ZIP error");
   if($("#archive-resume").hidden||$("#archive-resume").disabled)break;
   press("#archive-resume");await sleep(150);
  }
  stage="locked agent";await deny("#archive-download-agent");
  stage="report";press("#archive-download-report");check(blobs.length===1,"report count");
  const raw=await blobs[0].text(), report=JSON.parse(raw);
  check(report.coverage.complete===n,"coverage "+JSON.stringify(report.coverage));
  check(!/PRIVATE_LOCAL_MARKER|export const item/.test(raw)&&e.value===draft,"report or editor privacy");
  if(n===1000){
   stage="integrity";press("#archive-integrity-run");await wait(()=>!$("#archive-integrity-summary").hidden,100000);
   press("#archive-download-report");
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",fixtures[n])),x=>x.toString(16).padStart(2,"0")).join("");
   check(JSON.parse(await blobs.at(-1).text()).integrity.archiveSha256===hash,"checksum");
  }
  stage="clear";press("#archive-clear");await wait(()=>state.state==="idle");
  check(!errors.length,"page error");
  for(const entry of performance.getEntriesByType("resource")){const u=new URL(entry.name);if(/^https?:$/.test(u.protocol))check(u.origin===location.origin&&!u.href.includes("PRIVATE_LOCAL_MARKER"),"unexpected resource")}
  performance.clearResourceTimings();
  check(document.visibilityState==="visible","Safari backgrounded");
  await log("pass",{n,ms:performance.now()-t,width:innerWidth,height:innerHeight});
  await sleep(900);
 }while(performance.now()-start<14400000);
 await log("done");
}catch(e){await log("fail",{reason:String(e),stack:String(e.stack).slice(0,600)})}
})();