import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const code=await readFile(new URL("../src/archiveReport.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {projectReport,reviewPriority,needsReview,notAnalyzed}=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
test("project triage prioritizes known risk and uncertainty, never depicts an incomplete parse as low risk",()=>{
  const entry=(status,risk)=>({name:status,size:1,status:"Candidate",result:{status,risk,detail:""}});
  const entries=[entry("Complete","low"),entry("Incomplete","low"),entry("Complete","critical"),entry("Complete","high"),entry("Failed"),entry("Complete","medium"),entry("Complete","constructor"),entry("Skipped")];
  const ordered=entries.filter(needsReview).sort((a,b)=>reviewPriority(a)-reviewPriority(b)).map(e=>[e.result.status,e.result.risk]);
  assert.deepEqual(ordered,[["Complete","critical"],["Complete","high"],["Incomplete","low"],["Failed",undefined],["Complete","medium"],["Complete","constructor"]]);
  assert.equal(notAnalyzed(entries[1]),false);
  assert.equal(notAnalyzed(entries[4]),true);
  assert.equal(notAnalyzed(entries[7]),true);
});
test("project export preserves coverage and pending work without raw IR, source or evidence",()=>{
  const entries=[
    {name:"src/critical.js",size:9,status:"Candidate",result:{status:"Complete",risk:"critical",detail:"",compact:'{"private":"SECRET_SOURCE"}',signalCount:3,signals:[{signal:"credential_access",line:2,evidence:"SECRET_EVIDENCE"}]}},
    {name:"broken.js",size:8,status:"Candidate",result:{status:"Incomplete",risk:"low",detail:"",signalCount:0,signals:[],parseLocation:{line:1,column:5,expected:"SECRET_PARSE"}}},
    {name:"pending.py",size:7,status:"Candidate"},
    {name:"document.pdf",size:10,status:"Unsupported type"}
  ];
  const json=projectReport("project.zip",entries,1,"partial");
  assert.doesNotMatch(json,/SECRET_SOURCE|SECRET_EVIDENCE|SECRET_PARSE/);
  const report=JSON.parse(json);
  assert.deepEqual(report.coverage,{totalFiles:4,directories:1,candidates:3,analyzed:2,percent:50,complete:1,incomplete:1,textChecked:0,failed:0,skippedByBudget:0,candidatesNotProcessed:1,notEligible:1,completeRisks:{critical:1,high:0,medium:0,low:0,unknown:0}});
  assert.equal(report.files[0].omittedSignals,2);
  assert.equal(report.files[1].risk,undefined);
  assert.equal(report.files[2].analysisStatus,"Not processed");
});

test("blocked archive metadata is reviewable without becoming an engine risk finding",()=>{
  const files=[
    {name:"link.js",size:9,status:"Link or special file"},
    {name:"encrypted.txt",size:4,status:"Encrypted"},
    {name:"document.pdf",size:10,status:"Unsupported type"},
    {name:"normal.js",size:9,status:"Candidate",result:{status:"Complete",risk:"low",detail:""}}
  ];
  assert.deepEqual(files.filter(needsReview).map(e=>e.name),["link.js","encrypted.txt"]);
  const report=JSON.parse(projectReport("project.zip",files,0,"finished"));
  assert.equal(report.inventoryWarnings,2);
  assert.equal(report.indicators.filesWithIndicators,0);
  assert.equal(report.files[0].analysisStatus,"Not eligible");
  assert.equal(report.files[0].risk,undefined);
});

test("advisory filename warnings stay separate from content risk and coverage",()=>{
  const files=[
    {name:"instruction.js",size:9,status:"Candidate",pathWarnings:["path_instruction_like"],result:{status:"Complete",risk:"low",detail:""}},
    {name:"alias.py",size:4,status:"Candidate",pathWarnings:["path_alias"]},
    {name:"link/",size:4,status:"Link or special file"}
  ];
  const report=JSON.parse(projectReport("project.zip",files,0,"partial"));
  assert.equal(report.inventoryWarnings,3);
  assert.equal(report.blockedEntries,1);
  assert.equal(report.pathWarningFiles,2);
  assert.equal(report.indicators.filesWithIndicators,0);
  assert.equal(report.coverage.analyzed,1);
  assert.deepEqual(report.files[0].pathWarnings,["path_instruction_like"]);
  assert.deepEqual(report.reviewOrder,files.map(e=>e.name));
});
