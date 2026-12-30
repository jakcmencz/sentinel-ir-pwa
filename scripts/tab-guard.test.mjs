import test from "node:test";
import assert from "node:assert/strict";
import {tabProbe,bounded} from "./tab-guard.mjs";
function harness(failures,lose=false) {
  let draft="",opens=0;
  const trace=[];
  const base={bringToFront:async()=>{},evaluate:async()=>false,getAttribute:async()=>"stale"};
  const page={...base,fill:async(_,x)=>{draft=x},keyboard:{type:async x=>{draft+=x}},
    locator:()=>({press:async()=>{}}),inputValue:async()=>draft};
  const context={newPage:async()=>{
    opens++;
    let source="";
    return {...base,isClosed:()=>false,close:async()=>{trace.push("close");if(lose)draft=""},
      inputValue:async()=>source,textContent:async()=>"",fill:async(_,x)=>{source=x},
      locator:()=>({click:async()=>{if(opens<=failures)throw Object.assign(Error("slow"),{name:"TimeoutError"})}})};
  }};
  return {trace,run:()=>tabProbe({context,page,round:16,setup:async()=>{},ready:async()=>{},
    record:async info=>trace.push(info.stage),recordRecovery:async()=>trace.push("recovered")})};
}
test("a clean check only opens one tab",async()=>{
  const h=harness(0);await h.run();assert.deepEqual(h.trace,["close"]);
});
test("record before close and retry once",async()=>{
  const h=harness(1);await h.run();assert.deepEqual(h.trace,["click","close","close","recovered"]);
});
test("a persistent timeout propagates",async()=>{
  const h=harness(2);await assert.rejects(h.run(),/slow/);assert.deepEqual(h.trace,["click","close","click","close"]);
});
test("no retry after a changed draft",async()=>{
  const h=harness(1,true);await assert.rejects(h.run(),/primary edit changed/);assert.deepEqual(h.trace,["click","close"]);
});
test("a stalled diagnostic cannot block indefinitely",async()=>{
  await assert.rejects(bounded(new Promise(()=>{}),10,"snapshot"),/snapshot exceeded/);
});
