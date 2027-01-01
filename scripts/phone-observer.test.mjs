import test from "node:test";
import assert from "node:assert/strict";
import { summarize } from "./phone-battery.mjs";

const rows=()=>Array.from({length:21},(_,n)=>({
  phase:"idle",build:"00000000",s:n*60,wall:n*60,temperature:30+(n===5?2:0),
  percentage:80-Math.floor(n/10),plugged:"UNPLUGGED",health:"GOOD",status:"DISCHARGING"
}));
test("synthetic 20 minute window uses the intermediate peak",()=>{
  assert.deepEqual(summarize(rows()),{phase:"idle",build:"00000000",duration:1200,
    startPct:80,dropPoints:2,startC:30,peakC:32,endC:30,riseC:2});
});
test("reject partial, suspended, mismatched and invalid samples",()=>{
  assert.throws(()=>summarize(rows().slice(1)));
  for (const patch of [{wall:700},{s:0},{build:"ffffffff"},{phase:"loaded"},
    {health:"OVERHEAT"},{percentage:25},{plugged:"PLUGGED_USB"},
    {status:"CHARGING"},{temperature:null},{percentage:NaN}]) {
    const input=rows();
    Object.assign(input[10],patch);
    assert.throws(()=>summarize(input));
  }
});
