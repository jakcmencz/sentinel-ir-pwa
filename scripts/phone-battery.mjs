// Standalone observer for Termux with Termux:API. No network, wake lock,
// device identifiers, model input, browser control or automated workload.
import { execFileSync } from "node:child_process";
import { openSync, writeSync, closeSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
const phases = ["idle", "zip", "loaded", "qwen3", "cold", "warm"];
const paired = phase => phase === "cold" || phase === "warm";
function check(phase, build) {
  if (!phases.includes(phase) || !/^[0-9a-f]{8}$/.test(build))
    throw Error("Use node phone-battery.mjs idle|zip|loaded|qwen3|cold|warm BUILD (8 lowercase hex digits)");
}
export function validate(row, n) {
  const { phase, build, s, wall, percentage, temperature, plugged, health, status } = row;
  check(phase, build);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100 ||
      !Number.isFinite(temperature) || temperature <= 0 || temperature >= 100)
    throw Error("Missing or unusable sensor");
  if (plugged !== "UNPLUGGED" || health !== "GOOD" || status !== "DISCHARGING" || percentage <= 25)
    throw Error("Check battery state, charging or low reserve");
  for (const t of [s,wall]) {
    if (!Number.isFinite(t) || Math.abs(t-60*n)>10) throw Error("Delayed or missing sample");
  }
}
export function summarize(rows) {
  if (rows.length!==21) throw Error("Need all 21 readings, do not stitch partial runs");
  const first=rows[0], last=rows.at(-1);
  rows.forEach((row,n)=>{
    validate(row,n);
    if (row.build!==first.build || row.phase!==first.phase || row.session!==first.session) throw Error("Mixed sessions");
  });
  const duration=last.wall-first.wall;
  if (Math.abs(last.s-first.s-1200)>10) throw Error("Incomplete timer window");
  if (Math.abs(duration-1200)>10) throw Error("Incomplete observation window");
  const peak=Math.max(...rows.map(x=>x.temperature));
  return { phase:first.phase, build:first.build, duration, startPct:first.percentage,
    dropPoints:first.percentage-last.percentage, startC:first.temperature,
    peakC:peak, endC:last.temperature, riseC:+(peak-first.temperature).toFixed(2) };
}

function sample() {
  let raw;
  try {
    raw=JSON.parse(execFileSync("termux-battery-status",[],{encoding:"utf8",timeout:10000}));
  } catch {
    throw Error("Ověř Termux:API, balíček termux-api a příkaz termux-battery-status.");
  }
  const {percentage,temperature,plugged,health,status}=raw;
  return {percentage,temperature,plugged,health,status};
}
function median(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  return +((sorted[Math.floor((values.length-1)/2)]+sorted[Math.floor(values.length/2)])/2).toFixed(2);
}
export function compare(windows){
  const seen=new Set(), groups={idle:[],cold:[],warm:[]};
  let build;
  for (const rows of windows) {
    const result=summarize(rows);
    const id=rows[0].session;
    if(typeof id!=="string"||!id||seen.has(id))throw Error("Missing or repeated session ID");
    seen.add(id);
    build??=result.build;
    if(result.build!==build || !Object.hasOwn(groups,result.phase))throw Error("Use one build and only idle, cold, warm");
    const note=rows.at(-1).confirmed;
    if(!note || note.accepted!==(paired(result.phase)?10:0) ||
       note.loads!==({idle:0,cold:10,warm:1})[result.phase])throw Error("Workload not confirmed");
    groups[result.phase].push(result);
  }
  if(Object.values(groups).some(group=>group.length<3))throw Error("Need at least three confirmed windows per phase");
  const baseline=median(groups.idle.map(r=>r.dropPoints));
  return Object.entries(groups).map(([phase,group])=>{
    const med=key=>median(group.map(r=>r[key]));
    return {build,phase,n:group.length,startPct:med("startPct"),startC:med("startC"),
      dropPoints:med("dropPoints"),aboveIdlePoints:+(med("dropPoints")-baseline).toFixed(2),
      riseC:med("riseC"),highestC:Math.max(...group.map(r=>r.peakC))};
  });
}
async function confirmWork(phase) {
  const expected={idle:[0,0],cold:[10,10],warm:[10,1]}[phase];
  if(!expected || !process.stdin.isTTY) return;
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try {
    console.log("Jen při dodržení plánu bez přerušení, odmítnutí, varování a přehřátí.");
    const answer=await rl.question("Zadej počet úspěšných hodnocení a načtení oddělené mezerou. Enter měření vyřadí. ");
    if(answer.trim().split(/\s+/).join(" ")===expected.join(" "))return {accepted:expected[0],loads:expected[1]};
  } finally {rl.close()}
}

async function observe(phase, build) {
  check(phase,build);
  const session=randomUUID();
  if(paired(phase))console.log("Měření 20 min. Hodnoť v minutách 1, 3, 5, …, 19. " +
    (phase==="cold"?"Pokaždé načti, vyhodnoť a uvolni model.":"Načti jednou na začátku. Poté Run again, bez uvolnění až do konce."));
  const started=performance.now(), wallStart=Date.now();
  const file="battery-"+build+"-"+phase+"-"+wallStart+".jsonl";
  const fd=openSync(file,"wx",0o600);
  console.log("Zůstaň u telefonu. Při varování nebo nezvyklém zahřívání hned ukonči zátěž přímo v PWA. Skript ji nezastaví.",file);
  const rows=[];
  try {
    for(let n=0;n<=20;n++) {
      if(n) await pause(Math.max(0,started+60000*n-performance.now()));
      const { percentage,temperature,plugged,health,status }=sample();
      const row={phase,build,session,s:Math.round((performance.now()-started)/1000),
        wall:Math.round((Date.now()-wallStart)/1000),percentage,temperature,plugged,health,status};

      console.log(row.wall,percentage+"%",temperature+" C",health);
      validate(row,n);
      rows.push(row);
      if(n===20) {
        summarize(rows);
        console.log("20 minut dokončeno. Ukonči úlohu v PWA a vrať se do Termuxu.");
        row.confirmed=await confirmWork(phase);
        if(!row.confirmed && (paired(phase)||phase==="idle"))console.log("Bez potvrzení. Měření nelze zařadit do porovnání.");
      }
      writeSync(fd,JSON.stringify(row)+"\n");
    }
    console.table([summarize(rows)]);
  } finally { closeSync(fd); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [phase,build,...more]=process.argv.slice(2);
    if(phase==="check"){
      const info=sample();
      validate({...info,s:0,wall:0,build:"00000000",phase:"idle"},0);
      console.table([info]);
      console.log("Senzory odpovídají. Ověř v Brave režim letadlo a verzi PWA.");
    } else if(phase==="compare" && build){
      console.table(compare([build,...more].map(file=>readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line)))));
      console.log("Mediány celého telefonu. Zkontroluj výchozí podmínky v summary. Skutečné úlohy potvrzuje obsluha.");
    } else if(phase==="summary" && build) {
      console.table([build,...more].map(file=>summarize(readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line)))));
    } else await observe(phase,build);
  } catch(e) {
    console.error("\x07Ukonči zátěž v PWA ručně. Výsledek nelze potvrdit.",e.message);
    process.exitCode=2;
  }
}
