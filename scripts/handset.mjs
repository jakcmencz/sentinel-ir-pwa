import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {extname,resolve,relative} from "node:path";
import {makeZip} from "../tests/archive-fixtures.mjs";
const profile=process.env.PROFILE,app=process.env.APP_REVISION;
const targetMs=process.argv[2]==="endurance"?19800000:0;
const out="test-results/interruptions/"+profile;
await mkdir(out,{recursive:true});
const fixture=n=>makeZip(Array.from({length:n},(_,i)=>({name:"synthetic/demo"+i+".js",content:"export const a="+i+";"}))).toString("base64");
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><iframe src="/sentinel-ir-pwa/"></iframe><script>('+mobile.toString()+')(...'+JSON.stringify([app,targetMs,fixture(2),fixture(101)])+')</script>';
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

async function mobile(app, targetMs, small, large) {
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
    const r=await fetch("/measurement",{method:"POST",body:JSON.stringify(o)});
    check(r.ok,"measurement");
  };
  const pick=sel=>{const el=get(sel);check(el&&!el.disabled&&el.getClientRects().length,sel+" missing or disabled");el.scrollIntoView({block:"center",behavior:"instant"});el.click()};
  const text=(sel,value)=>{const el=get(sel);el.value=value;el.dispatchEvent(new w.Event("input",{bubbles:true}))};
  const change=(sel,value)=>{const el=get(sel);el.value=value;el.dispatchEvent(new w.Event("change",{bubbles:true}))};
  const points=[];
  const now=()=>Math.round(time()-started);
  const mid=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)]??null;
  const stats=(status,extra={})=>({status,app,step,completed:round,elapsedMs:started?now():0,targetMs,errors,overflows,hidden,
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
    let discard=null;
    w.confirm=msg=>{if(discard===null||!msg.startsWith("Discard the current ZIP analysis"))errors++;const yes=discard;discard=null;return !!yes;};
    w.addEventListener("error",()=>errors++);
    w.addEventListener("unhandledrejection",()=>errors++);
    const tabNames=["facts","size","ir","signals"];
    started=time();last=started;
    await emit(stats("running",{ua:navigator.userAgent}));
    do {
      const t=time();
      step="edit and read results";
      check(w.document===doc,"document replaced");
      if(document.hidden)hidden++;
      const draft=Array.from({length:round%4===0?240:12},(_,i)=>"export const line"+i+" = "+round+";").join("\n");
      text("#source",draft);
      await wait(()=>get("#result-panel").dataset.state==="stale","stale result");
      if(round%4===0){
        step="fullscreen";
        pick("#editor-fullscreen-button");
        await wait(()=>get("#source-fullscreen-close").getClientRects().length,"fullscreen button");
        await sleep(120);
        const box=get("#source-fullscreen-close").getBoundingClientRect();
        check(box.left>=-1 && box.right<=w.innerWidth+1&&box.top>=-1&&box.bottom<=w.innerHeight+1,"close button clipped");
        pick("#source-fullscreen-close");
        await wait(()=>!get("#source-fullscreen-close").getClientRects().length,"close");
      }
      step="analysis and results";
      const ana=time();
      pick("#analyze-button");
      await wait(()=>get("#result-panel").dataset.state==="done","analysis");
      const analyzeMs=Math.round(time()-ana);
      const tab=tabNames[round%4];
      pick("#tab-button-"+tab);
      check(get("#tab-button-"+tab).getAttribute("aria-selected")==="true","tab");
      const dirty=draft+"\n// unsaved";
      text("#source",dirty);
      if(round%4===1){
        step="decline after changing languages";
        pick("#enable-ai");
        await wait(()=>get("#permission-dialog")?.open,"permission dialog");
        change("#permission-language","cs");
        pick("#permission-check");
        check(get("#permission-check").checked,"check");
        change("#permission-language","ar");
        check(get("#permission-accept").disabled&&!get("#permission-check").checked,"permission reset");
        pick("#permission-decline");
        await wait(()=>!get("#permission-dialog"),"close dialog");
      }
      if(round%4===2){
        step="help panel";
        pick(".assistant-help");
        await wait(()=>get("#assistant-panel").open,"guide");
        text("#assistant-question","airplane mode");
        get("#assistant-question").form.requestSubmit();
        await wait(()=>!get("#assistant-question").value,"guide submission");
        get("#assistant-panel").close();
        await sleep(150);
      }
      step="interrupted ZIP";
      const big=round%4===3;
      const dt=new w.DataTransfer();
      dt.items.add(new w.File([Uint8Array.from(atob(big?large:small),c=>c.charCodeAt(0))],"same.zip",{type:"application/zip"}));
      get("#archive-input").files=dt.files;
      const scan=time();
      get("#archive-input").dispatchEvent(new w.Event("change",{bubbles:true}));
      if(big){
        await wait(()=>get("#archive-panel").dataset.scan==="partial","partial",60000);
        pick("#archive-resume");
      }
      await wait(()=>get("#archive-panel").dataset.scan==="finished","finished",60000);
      const scanMs=Math.round(time()-scan);
      const id=get("#archive-report-identity").textContent;
      check(id.length>0,"identity");
      discard=false;
      pick("#archive-clear");
      check(discard===null&&get("#archive-report-identity").textContent===id,"cancel");
      discard=true;
      pick("#archive-clear");
      check(discard===null&&get("#archive-review").hidden,"clear");
      check(get("#source").value===dirty && get("#result-panel").dataset.state==="stale","editor changed");
      check(get("#local-ai-status").dataset.state==="locked","AI state");
      check(errors===0,"page errors");
      if(doc.documentElement.scrollWidth>doc.documentElement.clientWidth+1)overflows++;
      await sleep(250);
      round++;
      points.push({start:t-started,ms:Math.round(time()-t),analyzeMs,scanMs,big});
      if(round===1||time()-last>30000){await emit(stats("running",{nodes:doc.getElementsByTagName("*").length}));last=time();}
    }while(round%4||time()-started<targetMs);
    step="completed";
    const keys=["ms","analyzeMs","scanMs"];
    const end=targetMs||600000;
    const windows=[points.filter(x=>x.start<600000),points.filter(x=>x.start>=end-600000&&x.start<end)];
    const segments=Object.fromEntries(keys.map(k=>[k,windows.map(list=>mid(list.map(x=>x[k])))]));
    await emit(stats("passed",{segments,medianMs:mid(points.map(p=>p.ms)),p95Ms:points.map(p=>p.ms).sort((a,b)=>a-b)[Math.ceil(points.length*.95)-1],longestMs:Math.max(...points.map(p=>p.ms))}));
  }catch(e){await emit(stats("failed",{error:String(e).slice(0,160)}))}
}
