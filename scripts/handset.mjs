import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {extname,resolve,relative} from "node:path";
import {makeZip} from "../tests/archive-fixtures.mjs";
const profile=process.env.PROFILE,app=process.env.APP_REVISION;
const targetMs=process.argv[2]==="endurance"?1:0;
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
    w.samples=fixtures.map(b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0)));
    w.addEventListener("error",()=>errors++);
    w.addEventListener("unhandledrejection",()=>errors++);

    await emit(stats("running"));
    started=time();last=started;
    let generation=0,failed=0;
    const groups=[];
    for(const limit of [32,64,0,0,64,32]){
      const group={limit,batches:0,workers:0,bad:0,badFirst:0,memory:0,totalMs:0};
      groups.push(group);
      const start=time();
      let worker, use=0;
      const n=targetMs?2048:6;
      try{
        for(let i=0;i<n;i++){
          if(!worker||limit&&use===limit){
            worker?.terminate();
            worker=new w.Worker(new URL("archive-analysis-worker.js",w.location.href),{name:"sentinel-ir-archive-analysis"});
            generation++;group.workers++;use=0;
          }
          use++;step="worker "+generation+" batch "+use;
          const file=new w.File([w.samples[i%2?2:0]],"same.zip",{type:"application/zip"});
          const issues=await new Promise((ok,fail)=>{
            const notes=[];
            let replies=0;
            const timer=setTimeout(()=>fail(Error("timeout "+step)),30000);
            worker.onmessage=({data:r})=>{
              if(r.type==="batch-entry"){
                replies++;
                if(r.status!=="Complete")notes.push([r.index,r.status,r.diagnostics]);
              }
              if(r.type==="batch-error")fail(Error("batch failed"));
              if(r.type==="batch-done"){
                clearTimeout(timer);
                if(replies!==2)fail(Error("wrong entry count"));else ok(notes);
              }
            };
            worker.onerror=()=>fail(Error("worker error"));
            worker.postMessage({type:"analyze-archive",file});
          });
          round++;group.batches++;
          if(issues.length){
            failed++;group.bad++;if(use===1)group.badFirst++;
            if(JSON.stringify(issues).includes("memory"))group.memory++;
            if(group.bad<=6)await emit(stats("incident",{generation,use,limit,issues}));
          }
          if(time()-last>25000){await emit(stats("running",{group}));last=time();}
        }
      }finally{worker?.terminate();}
      group.totalMs=Math.round(time()-start);
      await emit(stats("checkpoint",{group}));
    }
    await emit(stats(errors||failed?"failed":"passed",{failed,groups}));
  }catch(e){await emit(stats("failed",{error:String(e).slice(0,200)}))}
}
function cycle(){}
