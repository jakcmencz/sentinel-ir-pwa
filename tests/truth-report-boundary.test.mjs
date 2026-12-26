import {build} from "esbuild";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../src/localModelReport.ts",import.meta.url))],bundle:true,format:"esm",write:false,platform:"browser"});
const {parseLocalReport,localReportPrompt,renderLocalReport}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const fixtures=JSON.parse(await readFile(new URL("./fixtures/local-model-reports.json",import.meta.url),"utf8"));
const read=report=>parseLocalReport(JSON.stringify(report));

test("archive import rejects logical contradictions, not merely wrong primitive types",()=>{
 const cases=[
  ["finished with pending candidate",a=>{a.coverage.totalFiles++;a.coverage.candidates++;}],
  ["finished with skipped candidate",a=>{a.coverage.totalFiles++;a.coverage.candidates++;a.coverage.processed++;a.coverage.skipped++;}],
  ["idle with completed scan",a=>{a.scan="idle";}],
  ["review claims impossible number of incomplete files",a=>{a.review[1].analysisStatus="Incomplete";}],
  ["review claims impossible critical count",a=>{a.review[1].analysisStatus="Complete";a.review[1].risk="critical";}],
  ["zero indicator files despite positive row findings",a=>{a.indicators.filesWithIndicators=0;}],
  ["zero prompt files despite positive row prompt count",a=>{a.indicators.promptFiles=0;}],
  ["zero aggregate engine signals despite row signals",a=>{a.indicators.engineSignals=0;}],
  ["complete risk histogram contradicts coverage",a=>{a.coverage.completeRisks.critical=0;}],
  ["reported omitted-review count cannot hide retained rows",a=>{a.totalReviewEntries=4;a.omittedReviewEntries=1;}],
  ["review omission count contradicts retained count",a=>{a.omittedReviewEntries=1;}],
  ["limitations contradict known inspected coverage",a=>{a.limitations.noSuccessfulContentCheck=4;}],
  ["limitations contradict cap count",a=>{a.limitations.cappedTextChecks=1;}],
  ["more entries than current ZIP policy allows",a=>{a.scan="partial";a.coverage.totalFiles=1001;a.coverage.candidates=1001;a.limitations.noSuccessfulContentCheck=997;}],
  ["expanded containers beyond current limit",a=>{a.coverage.expandedArchives=17;}],
  ["blocked entries exceed not-eligible total",a=>{a.blockedEntries=1;}],
  ["review status contradicts candidate admission",a=>{a.review[0].inventoryStatus="Unsupported type";}],
  ["prompt match count exceeds production cap",a=>{a.review[1].promptCount=10001;a.indicators.promptMatches=10001;}],
  ["critical entry disappears from otherwise complete review list",a=>{a.review.splice(0,1);a.totalReviewEntries=2;}]

 ];
 const accepted=[];
 for(const [name,mutate] of cases){
  const copy=structuredClone(fixtures.archive);mutate(copy);
  if(read(copy)!==null)accepted.push(name);
 }
 assert.deepEqual(accepted,[],"impossible reports should be rejected: "+JSON.stringify(accepted));
 assert.ok(read(fixtures.archive),"control report remains accepted");
});

test("bounded local archive review preserves uncertainty even when a model ranks other rows",()=>{
 const a=structuredClone(fixtures.archive);
 a.limitations.cappedTextChecks=1;
 a.limitations.omittedSignalDetails=1;
 a.indicators.cappedTextFiles=1;
 a.review[1].promptCapped=true;
 const report=read(a);assert.ok(report);
 const output=renderLocalReport(report,[1,3]);
 assert.match(output,/capped text check|text check.*limit/i);
 assert.match(output,/finding details omitted/i);
 assert.match(output,/not independently verified|unverified imported/i);
 assert.match(output,/critical\s+1/i);
 assert.match(output,/at least 1 text instruction matches/i);
 const prompt=localReportPrompt(report);
 assert.match(prompt,/"cappedTextChecks":1/);
 assert.match(prompt,/"omittedSignalDetails":1/);
 assert.doesNotMatch(prompt,new RegExp(a.analysisId));
});

test("older path-free report without optional uncertainty metadata remains explicitly unverified",()=>{
 const a=structuredClone(fixtures.archive);delete a.limitations;delete a.coverage.completeRisks;delete a.indicators.cappedTextFiles;
 const report=read(a);assert.ok(report);
 assert.match(renderLocalReport(report),/limitation metadata.*missing|text check limits.*unknown/i);
 assert.match(renderLocalReport(report),/risk totals.*unavailable/i);
});

test("coherent partial and zero-content reports are not refused",()=>{
 const a=structuredClone(fixtures.archive);a.scan="partial";a.coverage.totalFiles+=2;a.coverage.candidates++;a.coverage.notEligible++;a.limitations.noSuccessfulContentCheck=2;a.limitations.unsupportedFiles=1;
 const partial=read(a);assert.ok(partial);assert.match(renderLocalReport(partial),/1 not eligible; 1 not processed/);
 const idle=structuredClone(fixtures.archive);
 idle.scan="idle";idle.coverage={totalFiles:1,complete:0,incomplete:0,textChecked:0,inspected:0,failed:0,skipped:0,processed:0,candidates:0,notEligible:1,completeRisks:{critical:0,high:0,medium:0,low:0,unknown:0}};
 idle.limitations={...idle.limitations,noSuccessfulContentCheck:1,incompleteParses:0,textOnlyChecks:0,cappedTextChecks:0,omittedSignalDetails:0,blockedFiles:1,unsupportedFiles:0};
 for(const k of Object.keys(idle.indicators)) idle.indicators[k]=0;
 idle.blockedEntries=1;idle.pathWarningFiles=0;idle.inventoryWarnings=1;idle.totalReviewEntries=1;idle.omittedReviewEntries=0;
 idle.review=[{entry:1,inventoryStatus:"Unsafe path",analysisStatus:"Not eligible",signalCount:0,promptCount:0}];
 assert.ok(read(idle));
});

test("randomized exporter round-trips keep real mixed statuses, caps and omitted details coherent",async()=>{
 const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../src/archiveReport.ts",import.meta.url))],bundle:true,format:"esm",write:false,platform:"browser"});
 const {projectAgentSummary}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
 const rand=(()=>{let s=0x9b8270;return n=>((s=(Math.imul(s,1664525)+1013904223)>>>0)%n);})();
 const identity={analysisId:"12345678-1234-4234-8234-123456789abc",revision:3};
 for(let attempt=0;attempt<120;attempt++){
  const n=1+rand(190),entries=[];
  for(let ix=0;ix<n;ix++){
   const k=rand(8);const name="private-truth-"+ix+".js";
   if(k===0){entries.push({name,status:"Unsupported type",size:5});continue;}
   if(k===1){entries.push({name,status:"Unsafe path",size:5,pathWarnings:["path_alias"]});continue;}
   const entry={name,status:"Candidate",size:10};
   if(k===2){entries.push(entry);continue;}
   const status=["Complete","Incomplete","Text checked","Failed","Skipped"][k-3];
   const r={status,detail:""};
   if(status!=="Skipped"){
    if(status==="Complete"||status==="Incomplete"){
     if(status==="Complete")r.risk=["low","medium","high","critical","unknown"][rand(5)];
     else r.engineHint=["low","medium","high","critical"][rand(4)];
     r.signalCount=rand(4);r.signals=r.signalCount?[{signal:"outbound_http",line:1}]:[];
     r.capabilities=rand(2)?["outbound_http"]:[];
    }
    r.promptCount=rand(4);r.promptLocations=r.promptCount?[{signal:"prompt_override",line:1}]:[];
    r.promptCapped=rand(4)===0;
   }
   entry.result=r;entries.push(entry);
  }
  const scan=entries.some(e=>e.status==="Candidate"&&(!e.result||e.result.status==="Skipped"))?"partial":"finished";
  const raw=projectAgentSummary(entries,0,scan,{outbound_http:"Network"},0,identity);
  assert.ok(Buffer.byteLength(raw)<128*1024,"exercise genuine bounded producer reports");
  const parsed=parseLocalReport(raw);
  assert.ok(parsed,"genuine report rejected; iteration "+attempt);
  assert.doesNotMatch(localReportPrompt(parsed)+renderLocalReport(parsed),/private-truth/);
  assert.equal(parsed.summary.coverage.totalFiles,n);
  assert.deepEqual(parsed.summary.truth.completeRisks,JSON.parse(raw).coverage.completeRisks);
 }
});
