import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {extname,resolve,relative} from "node:path";
import {makeZip} from "../tests/archive-fixtures.mjs";
const profile=process.env.PROFILE,app=process.env.APP_REVISION;
const targetMs=process.argv[2]==="endurance"?7200000:0;
const out="test-results/interruptions/"+profile;
await mkdir(out,{recursive:true});
function fixtures(){
  const build=(tag,count,padding=0)=>makeZip([
    {name:"src/same.js",content:'export const version = "'+tag+'";',deflate:true},
    ...Array.from({length:count-1},(_,i)=>({name:"src/part"+i+".js",content:"export const a="+i+";"})),
    ...(padding?[{name:"notes.dat",content:Buffer.alloc(padding)}]:[])
  ]);
  const big=(tag,extra)=>build(tag,2,2*1024*1024+extra-build(tag,2,1).length+1);
  return [build("A",2),build("A",101),build("B",2),big("B",0),big("B",1)].map(b=>b.toString("base64"));
}
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><iframe src="/sentinel-ir-pwa/"></iframe><script>('+mobile.toString()+')('+cycle.toString()+',...'+JSON.stringify([app,targetMs,fixtures()])+')</script>';
const dist=resolve("dist"),prefix="/sentinel-ir-pwa/";
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".png":"image/png",".svg":"image/svg+xml",".txt":"text/plain"};
let disabled=false,first=0,last=performance.now(),blocked=0,frameLoaded=false;
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,"http://127.0.0.1").pathname;
    res.setHeader("Cache-Control","no-store");
    if(path==="/"){
      console.log("INFO Browser",req.headers["user-agent"]);
      frameLoaded=true;
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(html);
      return;
    }
    if(path==="/measurement"&&req.method==="POST"){
      let body="";
      for await(const part of req){body+=part;if(body.length>8000)throw Error("message size");}
      const row=JSON.parse(body);
      if(row.app!==app||row.targetMs!==targetMs)throw Error("app");
      if(row.status==="cached")disabled=true;
      if(row.status==="running"&&!first)first=performance.now();
      last=performance.now();
      const elapsedHost=first?Math.round(last-first):0;
      const record={profile,...row,elapsedHost,blocked};
      console.log("REPORT "+JSON.stringify(record));
      await writeFile(out+"/summary.json",JSON.stringify(record,null,2));
      res.end("ok");
      if(row.status==="failed"||row.status==="passed"){
        const ok=row.status==="passed"&&disabled&&row.errors===0&&row.completed>=4&&row.elapsedMs>=targetMs&&elapsedHost+2000>=targetMs;
        setTimeout(()=>process.exit(ok?0:1),400);
      }
      return;
    }
    if(!path.startsWith(prefix)){res.writeHead(404).end();return;}
    if(disabled){if(blocked++<5)console.log("INFO app host disabled",path);res.writeHead(503).end();return;}
    const name=decodeURIComponent(path.slice(prefix.length));
    const file=resolve(dist,!name||name.endsWith("/")?name+"index.html":name);
    if(relative(dist,file).startsWith(".."))throw Error("path");
    const bytes=await readFile(file);
    res.writeHead(200,{"Content-Type":mime[extname(file)]||"application/octet-stream"}).end(bytes);
  }catch{res.writeHead(404).end();}
});
setInterval(()=>{if(performance.now()-last>165000){console.error("FAIL no checkpoint",{frameLoaded,disabled,blocked});process.exit(1);}},5000);
server.listen(4179,"127.0.0.1",()=>console.log("INFO ready",profile,targetMs));

async function mobile(cycle,app,targetMs,fixtures) {
  const iframe = document.querySelector("iframe");
  const w=iframe.contentWindow;
  const get=sel=>w.document.querySelector(sel);
  let step="initial cache", started, round=0, errors=0, overflows=0, hidden=0, last;
  let time=()=>performance.now();
  const sleep=n=>new Promise(r=>setTimeout(r,n));
  const check=(v,why)=>{if(!v)throw Error(why)};
  const wait=async(fn,label,max=30000)=>{
    const start=time();
    while(!fn()){if(time()-start>max)throw Error(label);await sleep(40);}
  };
  const emit=async o=>{
    // Retry transport of the checkpoint only. No UI action is repeated.
    for(let i=0;;i++){
      try{
        const r=await fetch("/measurement",{method:"POST",body:JSON.stringify({...o,deliveryAttempt:i+1})});
        check(r.ok,"measurement");
        return;
      }catch(e){if(i>=3)throw Error("measurement: "+String(e));await sleep(500*(1+i));}
    }
  };
  const points=[];
  const now=()=>Math.round(time()-started);
  const mid=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)]??null;
  const workers={created:0,batches:0,maxUse:0,late:0,terminated:0};
  const stats=(status,extra={})=>({status,app,workers,step,completed:round,elapsedMs:started?now():0,targetMs,errors,overflows,hidden,
      width:w.innerWidth,height:w.innerHeight, ...extra});
  try {
    await wait(()=>get("#offline-status")?.dataset.cache==="ready"&&get("#result-panel")?.dataset.state==="done","first offline-ready",80000);
    check(get("#app-build").innerText.trim()===app.slice(0,8),"wrong build");
    check(!!w.navigator.serviceWorker.controller,"missing worker");
    await emit(stats("cached",{ua:navigator.userAgent}));
    step="reload from cache with app server disabled";
    const old=w.document;
    iframe.contentWindow.location.reload();
    await wait(()=>w.document!==old&&get("#offline-status")?.dataset.cache==="ready"&&get("#result-panel")?.dataset.state==="done","offline reload",60000);
    const doc=w.document;
    w.samples=fixtures.map(b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0)));
    w.addEventListener("error",()=>errors++);
    w.addEventListener("unhandledrejection",()=>errors++);
    const failures=[];
    const RecentWorker=w.Worker;
    const history=w.auditHistory=[];
    const meter=workers;
    w.Worker=class ObservedWorker extends RecentWorker {
      constructor(url,opts){
        super(url,opts);
        if(!opts?.name?.startsWith("sentinel-ir-archive"))return;
        this.job=opts.name;
        if(this.job==="sentinel-ir-archive-analysis")this.generation=++meter.created;
        this.addEventListener("message",({data:r})=>{
          const row=this.active;
          if(!row)return;
          if(this.generation&&r.batchId!==row.id){meter.late++;return;}
          if(r.type==="batch-entry"){
            if(r.status!=="Complete")(row.notes??=[]).push([r.index,r.status,r.detail?.slice(0,100),r.engineStatus]);
            else row.complete=(row.complete||0)+1;
          }else row.type=r.type;
        });
        this.addEventListener("error",()=>{if(this.active)this.active.error=true});
      }
      postMessage(m,...args){
        if(this.job){
          const row=this.active={n:round,job:this.job};
          if(this.generation){
            row.generation=this.generation;row.use=this.uses=(this.uses||0)+1;row.id=m.batchId;
            meter.batches++;meter.maxUse=Math.max(meter.maxUse,row.use);
          }
          history.push(row);if(history.length>10)history.shift();
        }
        return super.postMessage(m,...args);
      }
      terminate(){if(this.generation)meter.terminated++;super.terminate()}
    };
    step="measurement ready";
    await emit(stats("running",{ua:navigator.userAgent}));
    started=time();last=started;
    do {
      const t=time();
      check(w.document===doc,"document replaced");
      if(document.hidden)hidden++;
      let result;
      try{
        result=await cycle({w,round,stage:s=>{step=s}});
      }catch(e){
        const issue={n:round,stage:step,reason:String(e).slice(0,190),status:get("#archive-status")?.textContent?.slice(0,200),summary:get("#archive-summary")?.textContent?.slice(0,450),scan:get("#archive-panel")?.dataset.scan,history:JSON.stringify(history).length<3500?history:history.slice(-2).map(x=>({...x,notes:x.notes?.slice(0,3)}))};
        const early=/coverage A|partial after resume/.test(String(e));
        const draft='// Rozpracováno č. '+round+' — 東京 📱\nexport const draft = '+round+';'+(early?'':'\n// přidáno během čtení');
        const intact=issue.intact=get("#source").value===draft;
        if(failures.length<12||failures.length%100===0||!intact)await emit(stats("incident",{issue}));
        // An incomplete analysis fails the run. Only proceed with the next
        // independent case if the expected draft is exact and the report is final.
        if((!early&&!String(e).includes("coverage B"))||!["finished","partial"].includes(issue.scan)||!intact||errors)throw e;
        failures.push(round);
        const confirm=w.confirm;
        w.confirm=msg=>msg.startsWith("Discard the current ZIP analysis");
        try{get("#archive-clear").click()}finally{w.confirm=confirm}
        check(get("#archive-review").hidden,"clear failed");
        round++;if(time()-last>30000){await emit(stats("running",{failures:failures.length}));last=time();}continue;
      }
      check(!errors,"page errors");
      if(result.overflow)overflows++;
      round++;
      points.push({start:t-started,ms:Math.round(time()-t),...result});
      if(round===1||time()-last>30000){await emit(stats("running",{nodes:doc.getElementsByTagName("*").length}));last=time();}
    }while(round%4||time()-started<targetMs);
    step="final reload";
    const stamp=time();w.location.reload();
    await wait(()=>w.document!==doc&&get("#offline-status")?.dataset.cache==="ready"&&get("#result-panel")?.dataset.state==="done","final offline reload",30000);
    check(get("#app-build").innerText.trim()===app.slice(0,8)&&get("#local-ai-status").dataset.state==="locked"&&!get("#archive-report-identity").textContent,"reset");
    const reloadMs=Math.round(time()-stamp);step="completed";
    const keys=["ms","replaceMs","scanMs"];
    const end=targetMs||600000;
    const windows=[points.filter(x=>x.start<600000),points.filter(x=>x.start>=end-600000&&x.start<end)];
    const segments=Object.fromEntries(keys.map(k=>[k,windows.map(list=>mid(list.map(x=>x[k])))]));
    await emit(stats(failures.length?"failed":"passed",{incidents:failures.length,successful:points.length,reloadMs,large:points.filter(x=>x.big).length,boundary:points.filter(x=>x.kind>2).length,segments,medianMs:mid(points.map(p=>p.ms)),p95Ms:points.map(p=>p.ms).sort((a,b)=>a-b)[Math.ceil(points.length*.95)-1],longestMs:Math.max(...points.map(p=>p.ms))}));
  }catch(e){await emit(stats("failed",{error:String(e).slice(0,160)}))}
}

async function cycle({w=window,round,stage}){
  const doc=w.document;
  const setStep=s=>{w.lastAuditStep=s;stage?.(s);};
  const get=sel=>doc.querySelector(sel);
  const check=(v,why)=>{if(!v)throw Error(w.lastAuditStep+" / "+why)};
  const sleep=n=>new Promise(r=>setTimeout(r,n));
  const wait=async(fn,label,max=30000)=>{
    const start=performance.now();
    while(!fn()){check(performance.now()-start<max,label);await sleep(25);}
  };
  const pick=sel=>{
    const el=get(sel);check(el&&!el.disabled&&el.getClientRects().length,sel+" missing or disabled");
    el.scrollIntoView({block:"center",behavior:"instant"});el.click();
  };
  const input=(sel,value,type="input")=>{
    const el=get(sel);el.value=value;el.dispatchEvent(new w.Event(type,{bubbles:true}));
  };
  const load=i=>{
    const dt=new w.DataTransfer();
    const f=new w.File([w.samples[i]],"project.zip",{type:"application/zip"});
    if(i>2)check(f.size===2097152+i-3,"fixture size");
    dt.items.add(f);
    const el=get("#archive-input");el.files=dt.files;
    el.dispatchEvent(new w.Event("change",{bubbles:true}));
  };
  const scan=s=>wait(()=>get("#archive-panel").dataset.scan===s,"scan "+s,60000);
  const identity=()=>get("#archive-report-identity").textContent;
  const view=async()=>{
    pick("#archive-detail-title");
    await wait(()=>!!get("#archive-list .archive-view-ir"),"list");
    check(get("#archive-list .archive-name").textContent.includes("src/same.js"),"wrong item");
    pick("#archive-list .archive-view-ir");
    check(!get("#archive-ir-detail").hidden,"findings hidden");
  };
  const source=()=>get("#source").value;
  const dirty='// Rozpracováno č. '+round+' — 東京 📱\nexport const draft = '+round+';';
  const draft=dirty+'\n// přidáno během čtení';
  const big=round%4===0,kind=round%16===0?3:round%16===1?4:2;
  let expected=null,wrong=0;
  const expect=(what,yes)=>{check(!expected,"unanswered dialog");expected={what,yes};};
  const old=w.confirm;
  w.confirm=msg=>{
    const item=expected;expected=null;
    if(!item||!msg.startsWith(item.what)){wrong++;return false;}
    return item.yes;
  };
  const intact=()=>{check(!wrong&&!expected,"dialog mismatch");check(source()===draft,"lost edit");check(get("#result-panel").dataset.state==="stale","stale result not marked");};
  const archive="Discard the current ZIP analysis",editor="Replace the source currently in the editor";
  try{
    setStep("choose A");
    input("#source",dirty);
    const start=performance.now();
    load(big?1:0);
    if(big){
      await scan("partial");
      check(get("#archive-summary").textContent.includes("100 complete"),"coverage A");
      pick("#archive-detail-title");
      await wait(()=>!!get("#archive-list li"),"first rows");
      input("#archive-filter","analyzed","change");
      input("#archive-search","src/");
      pick("#archive-next");
      const first=get("#archive-list .archive-name").textContent;
      check(first.startsWith("Entry #26 "),"wrong initial page");
      pick("#archive-resume");await scan("finished");
      check(get("#archive-filter").value==="analyzed"&&get("#archive-search").value==="src/"&&get("#archive-list .archive-name").textContent===first,"page moved");
      check(get("#archive-summary").textContent.includes("101 complete"),"partial after resume");
      pick("#archive-prev");
      pick("#archive-list .archive-view-ir");
    }else{await scan("finished");await view();}
    const scanMs=Math.round(performance.now()-start);
    check(get("#archive-summary").textContent.includes(big?"101 complete":"2 complete"),"coverage A");
    const a=identity();check(a.length>0,"identity A");
    setStep("type during pending read");
    pick("#archive-open-source");
    check(get("#archive-panel").dataset.preview==="running","not reading");
    input("#source",draft);
    await wait(()=>get("#archive-source-status").textContent.startsWith("Editor unchanged"),"stale read");
    intact();
    setStep("decline replacing report");
    expect(archive,false);load(kind);
    intact();check(identity()===a&&!get("#archive-ir-detail").hidden,"report changed on cancel");
    setStep("replace A with B during pending read");
    pick("#archive-open-source");
    check(get("#archive-panel").dataset.preview==="running","second read not pending");
    const second=performance.now();
    expect(archive,true);load(kind);
    await scan("finished");
    const replaceMs=Math.round(performance.now()-second);
    const b=identity();
    check(b.length>0&&a!==b,"reused identity");
    check(get("#archive-filter").value==="all"&&get("#archive-search").value===""&&!get("#archive-detail").open,"stale navigation");
    check(get("#archive-summary").textContent.includes("2 complete"),"coverage B");
    intact();await view();
    setStep("refuse editor overwrite");
    expect(editor,false);pick("#archive-open-source");
    await wait(()=>!expected&&get("#archive-panel").dataset.preview!=="running","refusal");intact();
    check(identity()===b,"identity changed");
    setStep("accept B explicitly");
    expect(editor,true);pick("#archive-open-source");
    await wait(()=>!expected&&get("#result-panel").dataset.state==="done","source B analysis");
    check(source()==='export const version = "B";',"wrong source");
    check(!wrong&&identity()===b,"unexpected dialog or changed report");
    setStep("clear report and verify B");
    expect(archive,true);pick("#archive-clear");
    check(!wrong&&!expected&&get("#archive-review").hidden&&identity()==="","report not cleared");
    check(get("#local-ai-status").dataset.state==="locked"&&get("#mcp-gate").hidden===false,"permission changed");
    check(!get("#archive-list li")&&source()==='export const version = "B";',"residual state");
    check(doc===w.document,"document replaced");
    return {scanMs,replaceMs,big,kind,overflow:doc.documentElement.scrollWidth>doc.documentElement.clientWidth+1};
  }finally{w.confirm=old;}
}
