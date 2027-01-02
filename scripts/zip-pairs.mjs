import {readdir,readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root='test-results';
const rows=[];
for(const dir of (await readdir(root)).sort()){
  if(!dir.startsWith('windows-'))continue;
  const r=JSON.parse(await readFile(root+'/'+dir+'/summary.json','utf8'));
  assert.equal(r.status,'passed');
  assert(r.workMs>=360000 && r.mode==='endurance' && r.completed===r.points.length);
  assert.equal(r.app,r.tag.endsWith('A')?process.env.PRIOR:process.env.CURRENT);
  assert.equal(r.tag,rows.length+'-'+process.env.KIND[rows.length]);
  const quant=(a,q=.5)=>a.slice().sort((x,y)=>x-y)[Math.ceil(a.length*q)-1];
  const times=r.points.map(p=>p.ms);
  rows.push({tag:r.tag,ms:quant(times),p95:quant(times,.95),first:quant(times.slice(0,160)),last:quant(times.slice(-160)),cycles:times.length,
    polls:quant(r.points.map(p=>p.polls)),waitMs:quant(r.points.map(p=>p.waited))});
}
assert.equal(rows.length,4);
const pairs=[[0,1],[2,3]].map(ids=>{
 const a=rows[ids.find(i=>rows[i].tag.endsWith('A'))],b=rows[ids.find(i=>rows[i].tag.endsWith('B'))];
 return {deltaPct:100*(b.ms/a.ms-1),p95DeltaPct:100*(b.p95/a.p95-1),driftPct:100*(b.last/b.first-1)};
});
const review=pairs.some(p=>p.deltaPct>10||p.p95DeltaPct>15||p.driftPct>10);
const result={rows,pairs,assessment:review?'REVIEW':'WITHIN_PILOT_LIMITS'};
console.log('PAIRED',JSON.stringify(result));
if(review)console.log('::warning::Review the paired Windows timings before approving performance.');
await writeFile(root+'/paired.json',JSON.stringify(result));
if(process.env.GITHUB_STEP_SUMMARY){
 const {appendFile}=await import('node:fs/promises');
 await appendFile(process.env.GITHUB_STEP_SUMMARY,'## Windows performance · '+result.assessment+'\n\n'+
 'A is #128 and B is #130. Flag a median increase or within-block drift above 10% or p95 above 15%.\n\n'+
 '|Block|Cycles|Median ms|p95 ms|First 160|Last 160|\n|---|---:|---:|---:|---:|---:|\n'+rows.map(r=>'|'+[r.tag,r.cycles,r.ms,r.p95,r.first,r.last].join('|')+'|').join('\n')+'\n');
}
