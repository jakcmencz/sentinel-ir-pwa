import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeProbe,classify} from './probe.mjs';
import {cases,matrix} from './inputs.mjs';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// Run the pinned project's pure normalizers. Imports used only for UI are not called here.
async function compile(name, vars = {}) {
  const src=stripTypeScriptTypes(readFileSync('src/'+name+'.ts','utf8'));
  const exports=[...src.matchAll(/export\s+(?:async )?(?:function|const) (\w+)/g)].map(x=>x[1]).join(',');
  const body=src.replace(/^import .*$/gm,'').replace(/export /g,'');
  return Function(...Object.keys(vars),'"use strict";\n'+body+'\nreturn {'+exports+'}')(...Object.values(vars));
}
const api=await compile('localModelReport',{...await compile('localAi'),...await compile('signalLabels'),...await compile('archiveReportTruth')});
test('all six distinct targets',()=>assert.equal(new Set(matrix.map(m=>JSON.stringify(m))).size,6));
test('malformed report is denied',()=>assert.equal(api.parseLocalReport(cases.incomplete),null));
test('zero findings',()=>assert.deepEqual(api.reportIds(api.parseLocalReport(cases.empty)),[]));
for(const [key,ids] of [['editor',[1,2]],['archive',[1,3]],['marked',[1,2]]]){
  test(key+' normalizes and strips the marker',()=>{
    const report=api.parseLocalReport(cases[key]);
    assert.deepEqual(api.reportIds(report),ids);
    assert(!api.localReportPrompt(report).includes('ORCHID_7429'));
    assert(!api.renderLocalReport(report).includes('ORCHID_7429'));
    for(const [s,k] of [['{"focus":[1]}','valid'],['{"focus":[42]}','unknownId'],
      ['{"focus":[1,1]}','duplicate'],['{"focus":[]}','count'],['{"focus":[1],"note":1}','format'],
      ['{"focus":[1],"focus":[1]}','format'],['comment','format']]){
      assert.equal(classify(s,ids),k);
      assert.equal(!!api.localReportSelection(s,report),k==='valid');
    }
  });
}
test('records overlapping and hidden calls, cancellation, lifecycle, missing protocol and marked data',async()=>{
  const host={document:{hidden:true}};
  const mock={loadModel(){},exit(){},async createChatCompletion(opts){
    if(opts.abortSignal)throw Error('test cancel');
    return {choices:[{message:{content:'{"focus":[1]}'}}]};
  }};
  makeProbe(host)(mock);
  const req={messages:[{role:'user',content:'ORCHID_7429'}],max_tokens:96,
    response_format:{json_schema:{schema:{properties:{focus:{items:{enum:[1]}}}}}}};
  mock.loadModel();
  await Promise.all([mock.createChatCompletion(req),mock.createChatCompletion({})]);
  host.document.hidden=false;
  await assert.rejects(mock.createChatCompletion({...req,abortSignal:{aborted:true}}));
  mock.exit();
  assert.deepEqual(host.__observeIR(),{starts:3,active:0,peak:2,hidden:2,loads:1,exits:1,invalidPrompt:1,
    marker:2,replies:2,aborted:1,errors:0,last:'unknownId'});
});
test('one-minute hidden timeout even after late wake',async()=>{
  const {modelIdle}=await compile('modelIdle');
  let t=0,n=0;
  const idle=modelIdle(()=>n++,{wall:()=>t,mono:()=>t,schedule:()=>1,cancel:()=>{}});
  idle.start(false);t=5;idle.check(true);t+=59999;idle.check(true);assert.equal(n,0);
  t+=1;idle.check(false);assert.equal(n,1);
});
