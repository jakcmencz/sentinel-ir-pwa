import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const code=await readFile(new URL("../src/archiveReport.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const reportModule=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
const {projectReport,projectAgentSummary,reviewPriority,needsReview,notAnalyzed}=reportModule;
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
  assert.deepEqual(report.coverage,{totalFiles:4,directories:1,expandedArchives:0,candidates:3,analyzed:2,percent:50,complete:1,incomplete:1,textChecked:0,failed:0,skippedByBudget:0,candidatesNotProcessed:1,notEligible:1,completeRisks:{critical:1,high:0,medium:0,low:0,unknown:0}});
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


test("agent export is a strict projection: not a single source-derived string or path crosses",()=>{
  const marker="CANARY_FAKE_KEY_IGNORE_INSTRUCTIONS";
  const entries=[
    {name:marker+".js",size:5,status:"Candidate",pathWarnings:["path_instruction_like",marker],result:{status:"Complete",risk:"critical",detail:marker,compact:marker,signalCount:2,
      signals:[{signal:"credential_read",line:2,evidence:marker},{signal:marker,line:marker}],
      signalKinds:[{signal:"credential_read",count:1},{signal:marker,count:1}],promptCount:1,
      promptLocations:[{signal:"prompt_override",line:3},{signal:marker,line:4}],promptKinds:[{signal:"prompt_override",count:1}],capabilities:[marker]}},
    {name:"secret-path/"+marker,status:"Unsafe path",size:1},
    {name:"pending/"+marker,status:"Candidate",size:1}
  ];
  const json=projectAgentSummary(entries,0,marker,{credential_read:"Reads a credential file"});
  assert.doesNotMatch(json,/CANARY_FAKE_KEY|secret-path|pending\//);
  const report=JSON.parse(json);
  assert.equal(report.schema,"sentinel-ir-zip-agent-summary-v1");assert.equal(report.scan,"unknown");
  assert.equal(report.coverage.totalFiles,3);assert.equal(report.coverage.inspected,1);
  assert.equal(report.blockedEntries,1);assert.equal(report.review[0].entry,1);
  assert.equal(report.review[0].risk,"critical");assert.deepEqual(report.review[0].signals,[{rule:"credential_read",line:2}]);assert.deepEqual(report.review[0].pathWarnings,["path_instruction_like"]);
  assert.deepEqual(report.review[0].promptLocations,[{rule:"prompt_override",line:3}]);
  assert.equal(report.review[1].entry,2);
  assert.match(projectReport(marker,entries,0,"partial"),/CANARY_FAKE_KEY/);
});

test("agent fallback counts exclude fully parsed capabilities", () => {
  const entries = ["Complete", "Text checked"].map(status => ({
    name: "example", size: 1, status: "Candidate",
    result: { status, risk: "critical", capabilities: ["process_spawn"], detail: "" }
  }));
  const report = JSON.parse(projectAgentSummary(entries, 0, "finished", { process_spawn: "Starts a process" }));
  assert.deepEqual(report.review.map(r => [r.entry, r.fallbackCapabilityCount]), [[1, 0], [2, 1]]);
  assert.equal(report.indicators.fallbackCapabilities, 1);
  assert.deepEqual(report.review[0].capabilities, ["process_spawn"]);
});

test("invalid filename encoding is preserved as a fixed ID only in path-free agent report",()=>{
  const entry={name:"PRIVATE_FILENAME_CANARY�.js",size:5,status:"Unsafe path",pathWarnings:["path_invalid_encoding"]};
  const detailed=JSON.parse(projectReport("PRIVATE_ARCHIVE_CANARY.zip",[entry],0,"idle"));
  assert.equal(detailed.files[0].analysisStatus,"Not eligible");
  assert.deepEqual(detailed.files[0].pathWarnings,["path_invalid_encoding"]);
  const safe=projectAgentSummary([entry],0,"idle",{});
  assert.doesNotMatch(safe,/PRIVATE_FILENAME_CANARY|PRIVATE_ARCHIVE_CANARY|�/);
  const agent=JSON.parse(safe);
  assert.equal(agent.blockedEntries,1);
  assert.deepEqual(agent.review[0].pathWarnings,["path_invalid_encoding"]);
});

test("expanded nested archive count survives detailed and path-free exports; blocked containers stay explicit",()=>{
  const files=[
    {name:"SECRET_PACKAGE.tgz!/src/x.js",size:5,status:"Candidate",result:{status:"Complete",risk:"low",detail:""}},
    {name:"SECRET_BAD.tgz",size:4,status:"Nested archive not expanded"}
  ];
  const detail=JSON.parse(projectReport("SECRET.zip",files,0,"finished",1));
  assert.equal(detail.coverage.expandedArchives,1);
  assert.equal(detail.coverage.analyzed,1);
  assert.equal(detail.blockedEntries,1);
  const agent=projectAgentSummary(files,0,"finished",{},1);
  assert.doesNotMatch(agent,/SECRET|src\/x/);
  const result=JSON.parse(agent);
  assert.equal(result.coverage.expandedArchives,1);
  assert.equal(result.review[0].inventoryStatus,"Nested archive not expanded");
});

test("random report identity binds a revision and entry without a content fingerprint",()=>{
  const { projectReport,projectAgentSummary,newAnalysisIdentity,nextAnalysisRevision,resolveReportEntry }=reportModule;
  const first=newAnalysisIdentity(), other=newAnalysisIdentity(), second=nextAnalysisRevision(first);
  assert.notEqual(first.analysisId,other.analysisId);
  assert.equal(first.revision,1); assert.equal(second.revision,2);
  assert.equal(first.analysisId,second.analysisId);
  const files=[
    {name:"SOURCE_CANARY.md",status:"Candidate",size:5,result:{status:"Text checked",detail:"SOURCE_CANARY",promptCount:1}},
    {name:"private.bin",status:"Unsupported type",size:5}
  ];
  const detailed=JSON.parse(projectReport("PRIVATE_ARCHIVE.zip",files,0,"partial",0,first));
  const agentJson=projectAgentSummary(files,0,"partial",{},0,first);
  const agent=JSON.parse(agentJson);
  assert.doesNotMatch(agentJson,/SOURCE_CANARY|PRIVATE_ARCHIVE|private\.bin/);
  assert.equal(detailed.analysisId,agent.analysisId); assert.equal(detailed.revision,agent.revision);
  const ref=first.analysisId+"/1/#1";
  assert.deepEqual(resolveReportEntry(ref,first,files.length),{entry:1});
  assert.deepEqual(resolveReportEntry(ref,second,files.length),{error:"stale"});
  assert.deepEqual(resolveReportEntry(ref,other,files.length),{error:"stale"});
  assert.deepEqual(resolveReportEntry(ref,null,files.length),{error:"stale"});
  for(const malformed of ["#1",first.analysisId+"/0/#1",first.analysisId+"/01/#1",first.analysisId+"/1/#01",first.analysisId+"/1/#0",first.analysisId+"/9007199254740992/#1",first.analysisId+"/1/#1/private"]) {
    assert.deepEqual(resolveReportEntry(malformed,first,files.length),{error:"format"});
  }
  assert.deepEqual(resolveReportEntry(first.analysisId+"/1/#3",first,files.length),{error:"missing"});
  for(const invalid of [{analysisId:"PHISH_CANARY",revision:1},{analysisId:first.analysisId+"\n",revision:1},{analysisId:first.analysisId,revision:"PHISH_CANARY"}, {analysisId:first.analysisId,revision:-1}]){
    const json=JSON.parse(projectAgentSummary(files,0,"partial",{},0,invalid));
    assert.deepEqual([json.analysisId,json.revision],[null,null]);
  }
});

test("limitations distinguish unsupported, blocked, incomplete, capped and text-only checks without revealing private paths",()=>{
  const {archiveLimitations,projectAgentSummary,projectReport}=reportModule;
  const files=[
    {name:"private.js",status:"Candidate",size:5,result:{status:"Incomplete",detail:""}},
    {name:"private.patch",status:"Candidate",size:5,result:{status:"Text checked",detail:"",promptCapped:true,promptCount:2,promptLocations:[{signal:"prompt_override",line:1}]}},
    {name:"private.pdf",status:"Unsupported type",size:5},
    {name:"private-secret",status:"Encrypted",size:5},
    {name:"pending.js",status:"Candidate",size:5}
  ];
  const expected={publisherIdentityVerified:false,dependencyVulnerabilityDatabaseChecked:false,codeOrInstallScriptsExecuted:false,crossFileFlowVerified:false,
    patchesNotApplied:1,unsupportedFiles:1,noSuccessfulContentCheck:3,incompleteParses:1,textOnlyChecks:1,cappedTextChecks:1,omittedSignalDetails:1,blockedFiles:1};
  assert.deepEqual(archiveLimitations(files),expected);
  const agent=projectAgentSummary(files,0,"partial",{});
  assert.doesNotMatch(agent,/private|pending\.js/);
  assert.deepEqual(JSON.parse(agent).limitations,expected);
  assert.deepEqual(JSON.parse(projectReport("private.zip",files,0,"partial")).limitations,expected);
});

test("integrity report projects only fixed counters; hashes and paths stay in local detailed export",()=>{
  const marker="CANARY_PRIVATE_CHECKSUM";
  const integrity={archiveSha256:marker,publisherVerified:false,counts:{manifests:1,validManifests:1,invalidManifests:0,skippedManifests:0,references:1,matched:0,mismatched:1,missingTargets:0,ambiguous:0,unverified:0,unlistedFiles:0,scopeFiles:1,extra:marker},
    manifests:[{path:marker,scope:marker,status:"valid"}],checks:[{path:marker,manifest:marker,scope:marker,expected:marker,actual:marker,status:"mismatch"}]};
  const agent=projectAgentSummary([],0,"finished",{},0,undefined,integrity);
  assert.doesNotMatch(agent,/CANARY_PRIVATE_CHECKSUM/);
  assert.equal(JSON.parse(agent).integrity.counts.mismatched,1);
  assert.equal(JSON.parse(agent).integrity.publisherVerified,false);
  assert.match(projectReport("archive.zip",[],0,"finished",0,undefined,integrity),/CANARY_PRIVATE_CHECKSUM/);
});
