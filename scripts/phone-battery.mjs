// Optional local observer for Termux with Termux:API. No network, no load
// generation or wake lock. Stop the PWA separately if needed.
import {execFileSync} from "node:child_process";
import {openSync,writeSync,closeSync} from "node:fs";
import {setTimeout as pause} from "node:timers/promises";
import {performance} from "node:perf_hooks";

const phase=process.argv[2];
if(!["idle","zip","qwen3"].includes(phase))throw Error("Use node phone-battery.mjs idle|zip|qwen3");
function sample(){
  const raw=JSON.parse(execFileSync("termux-battery-status",[],{encoding:"utf8",timeout:10000}));
  const {percentage,temperature,plugged,health,status}=raw;
  if(!Number.isFinite(percentage)||percentage<0||percentage>100||
     !Number.isFinite(temperature)||temperature<=0||temperature>=100)
    throw Error("No usable battery sensors. Stop the workload.");
  return {percentage,temperature,plugged,health,status};
}
const started=performance.now();
const file="battery-"+phase+"-"+Date.now()+".jsonl";
const fd=openSync(file,"wx",0o600);
console.log("Observing battery only. Stay with the phone. Stop the PWA on any heat warning.",file);
let first,peak=-Infinity,last;
try{
  for(let n=0;n<=20;n++){
    if(n)await pause(Math.max(0,started+60000*n-performance.now()));
    const b=sample(),s=Math.round((performance.now()-started)/1000);
    const row={phase,s,...b};
    writeSync(fd,JSON.stringify(row)+"\n");
    console.log(s,b.percentage+"%",b.temperature+" C",b.health);
    if(b.plugged!=="UNPLUGGED"||b.health!=="GOOD"||b.status==="CHARGING"||b.percentage<=25||s>n*60+20){
      console.error("\x07Stop the PWA workload. Charging, battery warning, reserve or incomplete sampling.");
      process.exitCode=2;break;
    }
    first??=b;last=b;peak=Math.max(peak,b.temperature);
  }
  if(!process.exitCode) console.log({phase,dropPoints:first.percentage-last.percentage,
    startC:first.temperature,peakC:peak,endC:last.temperature});
}finally{closeSync(fd)}
