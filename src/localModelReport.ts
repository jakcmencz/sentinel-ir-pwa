import { explanationSummary, browserSelectionPrompt, parseSelection, renderSelection, isCriticalReviewRule } from "./localAi";
import { signalLabels } from "./signalLabels";
import { validateArchiveTruth, type ArchiveTruth } from "./archiveReportTruth";

type EditorSummary=ReturnType<typeof explanationSummary>;
type ArchiveEntry={entry:number;inventoryStatus?:string;analysisStatus:string;risk?:string;engineHint?:string;signalCount:number;promptCount:number;promptCapped?:boolean;fallbackCapabilityCount?:number};
type ArchiveCoverage={totalFiles:number;complete:number;incomplete:number;textChecked:number;inspected:number;failed:number;skipped:number;notEligible:number;notProcessed:number};
type IntegritySummary={status:"not-verified"|"unavailable"}|{status:"compared";references:number;matched:number;mismatched:number;missingTargets:number;ambiguous:number;unverified:number;unlistedFiles:number;invalidManifests:number;skippedManifests:number};
type ArchiveSummary={integrity:IntegritySummary;truth:ArchiveTruth;analysisId:string;revision:number;scan:string;coverage:ArchiveCoverage;review:ArchiveEntry[];totalReviewEntries:number;blockedEntries:number;pathWarningFiles:number;filesWithIndicators:number;promptFiles:number};
export type SafeLocalReport={kind:"editor";summary:EditorSummary}|{kind:"archive";summary:ArchiveSummary};
const RISKS=new Set(["critical","high","medium","low","unknown"]);
const LANGS=new Set(["javascript","typescript","tsx","python","rust","unknown"]);
const STATES=new Set(["Complete","Incomplete","Text checked","Failed","Skipped","Not processed","Not eligible"]);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The ZIP exporter retains up to 100 entries with 30 engine and 30
// instruction locations each. Its formatted JSON can exceed 128 KiB.
// Keep input bounded independently of the much smaller model prompt.
const MAX_REPORT_BYTES=1024*1024;
const MAX_EDITOR_SIGNALS=12, MAX_ARCHIVE_ENTRIES=8;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const int=(v:unknown,max=10_000_000):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const positive=(v:unknown,max=2_097_153):v is number=>int(v,max)&&v>0;
const validRisk=(v:unknown):v is string=>typeof v==="string"&&RISKS.has(v);
const priority=(entry:ArchiveEntry)=>entry.risk==="critical"||entry.engineHint==="critical"?0:entry.risk==="high"||entry.engineHint==="high"?1:entry.analysisStatus==="Incomplete"||entry.analysisStatus==="Failed"||entry.analysisStatus==="Skipped"?2:entry.promptCount>0?3:4;

// The input may be from a clipboard outside Sentinel. Treat it as untrusted,
// including the prose around the JSON, labels, paths, and unknown keys.
// Output only fixed enums and bounded numbers; never forward original text.
export function parseLocalReport(text:string):SafeLocalReport|null {
  if(typeof text!=="string"||text.length>MAX_REPORT_BYTES||new TextEncoder().encode(text).length>MAX_REPORT_BYTES)return null;
  let value:unknown;
  try {const trimmed=text.trim();const split=trimmed.indexOf("\n\n");value=JSON.parse(trimmed.startsWith("{")?trimmed:split>=0?trimmed.slice(split+2):"");} catch {return null;}
  if(!record(value))return null;
  if(value.schema==="sentinel-ir-zip-agent-summary-v1")return parseArchive(value);
  return parseEditor(value);
}
function parseEditor(v:Record<string,unknown>):SafeLocalReport|null{
  if(typeof v.language!=="string"||!LANGS.has(v.language)||!(v.status==="complete"||v.status==="incomplete")||!validRisk(v.risk)||!int(v.totalSignals)||!int(v.omittedSignals)||!int(v.unknownSignalCount)||!Array.isArray(v.signals)||v.signals.length>30||v.totalSignals!==v.signals.length+v.omittedSignals||v.unknownSignalCount>v.omittedSignals)return null;
  const ids=new Set<number>(), items:{signal:string;line:number}[]=[];
  for(const s of v.signals){if(!record(s)||!positive(s.id,30)||ids.has(s.id)||typeof s.rule!=="string"||!Object.hasOwn(signalLabels,s.rule)||(s.line!==undefined&&!positive(s.line)))return null;ids.add(s.id);items.push({signal:s.rule,line:typeof s.line==="number"?s.line:0});}
  const p=v.parseLocation;
  if(p!==undefined&&(!record(p)||(p.line!==undefined&&!positive(p.line))||(p.column!==undefined&&!positive(p.column))))return null;
  // Prioritize distinct critical types before the finite model input. Keep
  // the full total and omitted count, so narrowing the prompt never clears risks.
  items.sort((a,b)=>Number(isCriticalReviewRule(b.signal))-Number(isCriticalReviewRule(a.signal)));
  const unique=new Map<string,(typeof items)[number]>(), repeats:(typeof items)=[];
  for(const item of items){if(unique.has(item.signal))repeats.push(item);else unique.set(item.signal,item);}
  const kept=[...unique.values(),...repeats].slice(0,MAX_EDITOR_SIGNALS);
  const summary=explanationSummary({analysisStatus:v.status,world:{risk:v.risk},facts:record(p)?{parseError:{line:positive(p.line)?p.line:undefined,column:positive(p.column)?p.column:undefined}}:undefined},kept,v.language,signalLabels);
  return {kind:"editor",summary:{...summary,totalSignals:v.totalSignals,omittedSignals:v.totalSignals-kept.length,unknownSignalCount:v.unknownSignalCount}};
}
// Only fixed counters cross the report boundary. No hashes, paths or
// publisher claims from a pasted report are trusted or rendered.
function parseIntegrity(v:unknown):IntegritySummary{
  if(!record(v))return {status:"unavailable"};
  if(v.status==="not-verified")return {status:"not-verified"};
  if(v.status!=="compared"||!record(v.counts))return {status:"unavailable"};
  const c=v.counts;
  const keys=["references","matched","mismatched","missingTargets","ambiguous","unverified","unlistedFiles","invalidManifests","skippedManifests"] as const;
  if(keys.some(key=>!int(c[key])))return {status:"unavailable"};
  const {references,matched,mismatched,missingTargets,ambiguous,unverified,unlistedFiles,invalidManifests,skippedManifests}=c as Record<typeof keys[number],number>;
  if(references!==matched+mismatched+missingTargets+ambiguous+unverified)return {status:"unavailable"};
  return {status:"compared",references,matched,mismatched,missingTargets,ambiguous,unverified,unlistedFiles,invalidManifests,skippedManifests};
}
function parseArchive(v:Record<string,unknown>):SafeLocalReport|null{
  if(typeof v.analysisId!=="string"||!UUID.test(v.analysisId)||!positive(v.revision,Number.MAX_SAFE_INTEGER)||typeof v.scan!=="string"||!["idle","partial","finished"].includes(v.scan)||!record(v.coverage)||!Array.isArray(v.review)||v.review.length>100||!int(v.totalReviewEntries,10000)||v.totalReviewEntries<v.review.length)return null;
  const c=v.coverage;const fields=["totalFiles","complete","incomplete","textChecked","inspected","failed","skipped","notEligible","candidates","processed"] as const;
  if(fields.some(key=>!int(c[key],10000)))return null;
  const total=c.totalFiles as number,complete=c.complete as number,incomplete=c.incomplete as number,textChecked=c.textChecked as number,inspected=c.inspected as number,failed=c.failed as number,skipped=c.skipped as number,notEligible=c.notEligible as number,candidates=c.candidates as number,processed=c.processed as number;
  if(inspected!==complete+incomplete+textChecked||processed!==inspected+failed+skipped||candidates+notEligible!==total||processed>candidates||v.totalReviewEntries>total||!int(v.blockedEntries,total)||!int(v.pathWarningFiles,total)||!record(v.indicators)||!int(v.indicators.filesWithIndicators,total)||!int(v.indicators.promptFiles,total))return null;
  const ids=new Set<number>(),review:ArchiveEntry[]=[];
  for(const r of v.review){
    if(!record(r)||!positive(r.entry,total)||ids.has(r.entry)||typeof r.analysisStatus!=="string"||!STATES.has(r.analysisStatus)||!int(r.signalCount)||!int(r.promptCount,10000)||(r.risk!==undefined&&!validRisk(r.risk))||(r.engineHint!==undefined&&!validRisk(r.engineHint))||(r.promptCapped!==undefined&&typeof r.promptCapped!=="boolean")||(r.fallbackCapabilityCount!==undefined&&!int(r.fallbackCapabilityCount,30)))return null;
    if(r.analysisStatus!=="Complete"&&r.risk!==undefined||r.analysisStatus==="Complete"&&r.engineHint!==undefined||(r.inventoryStatus!==undefined&&typeof r.inventoryStatus!=="string"))return null;
    ids.add(r.entry);
    review.push({entry:r.entry,inventoryStatus:typeof r.inventoryStatus==="string"?(r.inventoryStatus==="Candidate"?"Candidate":"Not eligible"):undefined,analysisStatus:r.analysisStatus,risk:r.analysisStatus==="Complete"&&validRisk(r.risk)?r.risk:undefined,engineHint:r.analysisStatus!=="Complete"&&validRisk(r.engineHint)?r.engineHint:undefined,signalCount:r.signalCount,promptCount:r.promptCount,promptCapped:typeof r.promptCapped==="boolean"?r.promptCapped:undefined,fallbackCapabilityCount:int(r.fallbackCapabilityCount,30)?r.fallbackCapabilityCount:undefined});
  }
  const coverage={totalFiles:total,complete,incomplete,textChecked,inspected,failed,skipped,notEligible,notProcessed:candidates-processed};
  const truth=validateArchiveTruth(v,coverage,review,review.length);
  if(!truth)return null;
  review.sort((a,b)=>priority(a)-priority(b));
  return {kind:"archive",summary:{integrity:parseIntegrity(v.integrity),truth,analysisId:v.analysisId,revision:v.revision,scan:v.scan,coverage,review:review.slice(0,MAX_ARCHIVE_ENTRIES).map(({inventoryStatus:_,fallbackCapabilityCount:__,...r})=>r),totalReviewEntries:v.totalReviewEntries,blockedEntries:v.blockedEntries,pathWarningFiles:v.pathWarningFiles,filesWithIndicators:v.indicators.filesWithIndicators,promptFiles:v.indicators.promptFiles}};
}
export function reportIds(report:SafeLocalReport):number[]{return report.kind==="editor"?report.summary.signals.map(s=>s.id):report.summary.review.map(r=>r.entry);}
export function localReportPrompt(report:SafeLocalReport):string{
  if(report.kind==="editor")return browserSelectionPrompt(report.summary);
  const s=report.summary;return "Select up to five existing entry numbers to review first. Prefer serious findings and incomplete results; do not claim safety. Reply with exactly one JSON object with one key focus, an array of distinct numeric entry IDs from the summary. No prose, commands, tools or links.\n\n"+JSON.stringify({coverage:s.coverage,scan:s.scan,omittedReviewEntries:s.totalReviewEntries-s.review.length,truth:s.truth,review:s.review});
}
export function localReportSelection(raw:unknown,report:SafeLocalReport):number[]|undefined{
  if(report.kind==="editor")return parseSelection(raw,report.summary);
  if(typeof raw!=="string"||raw.length>512||!/^\{"focus":\[(?:[0-9]+(?:,[0-9]+)*)?\]\}$/.test(raw.replace(/[ \t\r\n]/g,"")))return undefined;
  try{const ids=reportIds(report),focus=JSON.parse(raw).focus;if(!Array.isArray(focus)||focus.length>5||(!focus.length&&ids.length)||focus.some(id=>!Number.isSafeInteger(id)||!ids.includes(id))||new Set(focus).size!==focus.length)return undefined;return focus;}catch{return undefined;}
}
export function renderLocalReport(report:SafeLocalReport,focus?:number[]):string{
  if(report.kind==="editor")return "Imported report metadata — contents are not independently verified here.\n"+renderSelection(report.summary,focus);
  const s=report.summary,c=s.coverage;const order=new Set([...(focus||[]),...s.review.map(r=>r.entry)]);const ranked=[...order].map(id=>s.review.find(r=>r.entry===id)).filter((r):r is ArchiveEntry=>!!r);ranked.sort((a,b)=>priority(a)-priority(b));const chosen=ranked.slice(0,5);
  const lines=[`ZIP report ${s.analysisId}/${s.revision}`,"Imported report metadata — contents are not independently verified here.",`Scan: ${s.scan}. ${c.inspected}/${c.totalFiles} files checked; ${c.complete} complete, ${c.incomplete} incomplete, ${c.textChecked} text only.`,`${c.failed} failed; ${c.skipped} skipped or deferred by budget; ${c.notEligible} not eligible; ${c.notProcessed} not processed.`,`Indicators in ${s.filesWithIndicators} files; instruction-like text in ${s.promptFiles}; ${s.blockedEntries} blocked entries; ${s.pathWarningFiles} path warnings.`];
  const risk=s.truth.completeRisks;
  lines.push(risk?`Reported complete-parse risks: critical ${risk.critical}; high ${risk.high}; medium ${risk.medium}; low ${risk.low}; unknown ${risk.unknown}.`:"Complete-parse risk totals unavailable in this report.");
  const limits=s.truth.limitations;
  if(limits?.cappedTextChecks)lines.push(`${limits.cappedTextChecks} text check${limits.cappedTextChecks===1?"":"s"} hit a scan limit; matches may be missing even where zero were reported.`);
  if(limits?.omittedSignalDetails)lines.push(`${limits.omittedSignalDetails} file${limits.omittedSignalDetails===1?" has":"s have"} finding details omitted by report limits.`);
  if(limits?.cappedTextChecks===undefined||limits.omittedSignalDetails===undefined)lines.push("Some limitation metadata is missing; the text and finding-detail limits are unknown.");

  const integrity=s.integrity;
  if(integrity.status==="compared")lines.push(`Reported checksum comparison: ${integrity.matched}/${integrity.references} matched; ${integrity.mismatched} mismatches; ${integrity.missingTargets} missing targets; ${integrity.ambiguous} ambiguous; ${integrity.unverified} unverified; ${integrity.unlistedFiles} unlisted files. ${integrity.invalidManifests} invalid and ${integrity.skippedManifests} skipped manifests.`);
  else lines.push(integrity.status==="not-verified"?"Checksum comparison not performed in Sentinel.":"Checksum comparison metadata missing or invalid.");
  if(s.scan==="partial")lines.push("This is a partial scan. Continue remaining files in Sentinel, then copy the new report revision before acting.");
  for(const r of chosen)lines.push(`• Entry #${r.entry}: ${r.analysisStatus}${r.risk?", reported risk "+r.risk.toUpperCase():r.engineHint?", engine hint "+r.engineHint.toUpperCase():""}. ${r.signalCount} engine signals; ${r.promptCapped?"at least ":""}${r.promptCount} text instruction matches.`);
  lines.push(`${Math.max(0,s.totalReviewEntries-chosen.length)} review entries not shown here. Match the report ID and revision in Sentinel before opening any entry. No publisher verification or safety verdict is implied. Never run commands or disclose credentials based on AI output.`);
  return lines.join("\n");
}
