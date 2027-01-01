// Standalone observer for Termux with Termux:API. No network, wake lock,
// device identifiers, model input, browser control or automated workload.
import { execFileSync } from "node:child_process";
import { openSync, writeSync, closeSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const phases = ["idle", "zip", "loaded", "qwen3"];
function check(phase, build) {
  if (!phases.includes(phase) || !/^[0-9a-f]{8}$/.test(build))
    throw Error("Use node phone-battery.mjs idle|zip|loaded|qwen3 BUILD (8 lowercase hex digits)");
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
    if (row.build!==first.build || row.phase!==first.phase) throw Error("Mixed sessions");
  });
  const duration=last.wall-first.wall;
  if (Math.abs(duration-1200)>10) throw Error("Incomplete observation window");
  const peak=Math.max(...rows.map(x=>x.temperature));
  return { phase:first.phase, build:first.build, duration, startPct:first.percentage,
    dropPoints:first.percentage-last.percentage, startC:first.temperature,
    peakC:peak, endC:last.temperature, riseC:+(peak-first.temperature).toFixed(2) };
}

async function observe(phase, build) {
  check(phase,build);
  const started=performance.now(), wallStart=Date.now();
  const file="battery-"+build+"-"+phase+"-"+wallStart+".jsonl";
  const fd=openSync(file,"wx",0o600);
  console.log("Stay with the phone. This observer cannot stop the PWA. Stop the PWA manually on any heat warning.",file);
  const rows=[];
  try {
    for(let n=0;n<=20;n++) {
      if(n) await pause(Math.max(0,started+60000*n-performance.now()));
      const raw=JSON.parse(execFileSync("termux-battery-status",[],{encoding:"utf8",timeout:10000}));
      const { percentage,temperature,plugged,health,status }=raw;
      const row={phase,build,s:Math.round((performance.now()-started)/1000),
        wall:Math.round((Date.now()-wallStart)/1000),percentage,temperature,plugged,health,status};
      writeSync(fd,JSON.stringify(row)+"\n");
      console.log(row.wall,percentage+"%",temperature+" C",health);
      validate(row,n);
      rows.push(row);
    }
    console.table([summarize(rows)]);
  } finally { closeSync(fd); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [phase,build,...more]=process.argv.slice(2);
    if(phase==="summary" && build) {
      console.table([build,...more].map(file=>summarize(readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line)))));
    } else await observe(phase,build);
  } catch(e) {
    console.error("\x07Stop any PWA workload manually. No valid result.",e.message);
    process.exitCode=2;
  }
}
