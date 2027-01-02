import test from "node:test";
import assert from "node:assert/strict";
import { summarize, compare } from "./phone-battery.mjs";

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

function sets(){
  return ["idle","cold","warm"].flatMap((phase,i)=>[0,1,2].map(n=>{
    const window=rows().map(row=>({...row,session:phase+n,phase}));
    window.at(-1).confirmed={accepted:i?10:0,loads:[0,10,1][i]};
    window.at(-1).percentage-=[0,3,1][i]+n;
    return window;
  }));
}
test("separate phase medians use the same build and equal work counts",()=>{
  const results=compare(sets());
  assert.deepEqual(results.map(x=>[x.phase,x.n,x.dropPoints,x.aboveIdlePoints]),
    [["idle",3,3,0],["cold",3,6,3],["warm",3,4,1]]);
});
test("reject reused, stitched, unmatched, incomplete or unconfirmed sessions",()=>{
  for(const broken of [
    w=>w.pop(), w=>w.push(w[0]), w=>w[0][9].session="other",
    w=>w[2].forEach(r=>r.build="abcdef01"), w=>w[6].pop(),
    w=>delete w[2][20].confirmed, w=>w[3][20].confirmed.loads=1,
    w=>w[7][20].confirmed.accepted=9, w=>w[4][1].health="UNKNOWN"
  ]){
    const windows=sets();broken(windows);
    assert.throws(()=>compare(windows));
  }
});
