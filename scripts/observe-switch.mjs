import {spawn} from "node:child_process";
import {readFile,mkdir} from "node:fs/promises";
import {atomicJSON} from "./tab-guard.mjs";
import assert from "node:assert/strict";

const profile=process.argv[2];
assert.ok(["macos","desktop"].includes(profile));
const dir="test-results/interruptions/"+profile;
await mkdir(dir,{recursive:true});
const targetMs=7200000;
const parts=[];
let credit=0;
for(let part=1;part<=3 && credit<targetMs;part++){
  const remaining=targetMs-credit;
  const child=spawn(process.execPath,["scripts/switch.mjs",profile,"endurance"],{
    detached:true,stdio:["ignore","pipe","inherit"],
    env:{...process.env,AUDIT_PART:String(part),REMAINING_MS:String(remaining)}
  });
  let timer,killTimer,stalled=false;
  const refresh=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      stalled=true;
      console.error("No audit checkpoint in 210 seconds. Retaining last recorded progress.");
      const stop=signal=>{try{process.kill(-child.pid,signal)}catch(e){if(e.code!=="ESRCH")throw e}};
      stop("SIGTERM");
      killTimer=setTimeout(()=>stop("SIGKILL"),8000);
    },210000);
  };
  refresh();
  child.stdout.on("data",chunk=>{
    process.stdout.write(chunk);
    if(!stalled && chunk.toString().includes("REPORT "))refresh();
  });
  const result=await new Promise((ok,fail)=>{
    child.once("error",fail);
    child.once("close",(code,signal)=>ok({code,signal}));
  });
  clearTimeout(timer);clearTimeout(killTimer);
  const read=async file=>JSON.parse(await readFile(dir+"/part-"+part+"/"+file+".json","utf8"));
  const summary=await read("summary").catch(()=>null);
  const message=(await read("failure").catch(()=>null))?.message||"";
  if(summary){
    assert.equal(summary.app,process.env.APP_REVISION);
    assert.equal(summary.part,part);
    assert.equal(summary.targetMs,remaining);
    assert.ok(summary.productiveMs>=0 && summary.productiveMs<=summary.elapsedMs+1);
    credit+=summary.productiveMs;
  }
  parts.push({part,...result,stalled,productiveMs:summary?.productiveMs||0,
    cycles:summary?.successful,incidents:summary?.incidents,status:summary?.status,message});
  const clean=part===1 && result.code===0 && !stalled && summary?.status==="passed" &&
    credit>=targetMs && summary.incidents===0;
  const report={targetMs,credit,parts,clean,continuous:part===1 && credit>=targetMs && !stalled};
  await atomicJSON(dir+"/overall.json",report);
  console.log("SESSION",JSON.stringify(report));
  if(clean)break;
  process.exitCode=1;
  // Never continue after a broken invariant or a privacy assertion.
  if(summary?.errors || summary?.outside || summary?.downloads)break;
  if(!stalled && !/TimeoutError|Repeated secondary tab timeouts|secondary tab close exceeded|Target page, context or browser has been closed/.test(message))break;
}
