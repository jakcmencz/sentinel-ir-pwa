import type { ArchiveIntegrity } from "./archiveIntegrityView";
export type ArchiveKind = "source" | "script" | "text";
export type ArchiveSignal = { signal: string; line?: number };
export type SignalKind = { signal: string; count: number };
export type ScanResult = {
  status: "Complete" | "Incomplete" | "Text checked" | "Failed" | "Skipped";
  detail: string;
  kind?: ArchiveKind;
  risk?: string;
  compact?: string;
  engineStatus?: string;
  engineHint?: string;
  capabilities?: string[];
  operations?: string[];
  linesInspected?: number;
  flaggedLines?: number;
  signalCount?: number;
  signals?: ArchiveSignal[];
  signalKinds?: SignalKind[];
  signalKindsCapped?: boolean;
  engineInstructionCount?: number;
  promptCount?: number;
  promptLocations?: ArchiveSignal[];
  promptKinds?: SignalKind[];
  promptCapped?: boolean;
  parseLocation?: { line?: number; column?: number };
  lifecycle?: { state: "parsed" | "invalid"; hooks: string[] };
};
export type ArchiveEntry = { name: string; size: number | null; status: string; kind?: ArchiveKind; pathWarnings?: string[]; result?: ScanResult };

// A report identity is random, session-local metadata, never a digest of a
// filename, source, archive contents or device. A revision identifies one
// immutable exported snapshot of the analysis.
export type AnalysisIdentity = Readonly<{ analysisId: string; revision: number }>;
const ANALYSIS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function newAnalysisIdentity(): AnalysisIdentity {
  return {analysisId:crypto.randomUUID(), revision:1};
}
export function nextAnalysisRevision(identity:AnalysisIdentity):AnalysisIdentity {
  return {analysisId:identity.analysisId, revision:identity.revision+1};
}
function validIdentity(identity:AnalysisIdentity | undefined):identity is AnalysisIdentity {
  return !!identity && typeof identity.analysisId==="string" && identity.analysisId.length===36 && ANALYSIS_ID.test(identity.analysisId)
    && Number.isSafeInteger(identity.revision) && identity.revision>0;
}
function identityFields(identity?:AnalysisIdentity) {
  // The paths and contents cannot produce this identity in the app. Still
  // validate it here so accidental future untrusted fields are not forwarded.
  return validIdentity(identity)
    ? {analysisId:identity.analysisId, revision:identity.revision}
    : {analysisId:null, revision:null};
}
export function resolveReportEntry(reference:string, identity:AnalysisIdentity | null, total:number):
  {entry:number} | {error:"format"|"stale"|"missing"} {
  const match=/^([0-9a-f-]{36})\/([1-9]\d{0,15})\/#([1-9]\d{0,3})$/.exec(reference.trim());
  if(!match || !ANALYSIS_ID.test(match[1]) || !Number.isSafeInteger(Number(match[2]))) return {error:"format"};
  if(!identity || identity.analysisId!==match[1] || identity.revision!==Number(match[2])) return {error:"stale"};
  const entry=Number(match[3]);
  return entry<=total ? {entry} : {error:"missing"};
}

export function archiveCounts(entries: ArchiveEntry[]) {
  const candidates = entries.filter(entry => entry.status === "Candidate").length;
  const complete = entries.filter(entry => entry.result?.status === "Complete").length;
  const incomplete = entries.filter(entry => entry.result?.status === "Incomplete").length;
  const textChecked = entries.filter(entry => entry.result?.status === "Text checked").length;
  const failed = entries.filter(entry => entry.result?.status === "Failed").length;
  const skipped = entries.filter(entry => entry.result?.status === "Skipped").length;
  const inspected = complete + incomplete + textChecked;
  const processed = inspected + failed + skipped;
  return {candidates, complete, incomplete, textChecked, inspected, failed, skipped, processed};
}

export function archiveLimitations(entries:ArchiveEntry[]) {
  const c=archiveCounts(entries);
  // Fixed identifiers and counts only: no manifest names, paths, source or
  // engine messages are needed to explain what the analysis did not verify.
  return {
    publisherIdentityVerified:false, dependencyVulnerabilityDatabaseChecked:false,
    codeOrInstallScriptsExecuted:false, crossFileFlowVerified:false,
    patchesNotApplied:entries.filter(e=>/\.(?:patch|diff)$/i.test(e.name)).length,
    unsupportedFiles:entries.filter(e=>e.status==="Unsupported type").length,
    noSuccessfulContentCheck:entries.length-c.inspected,
    incompleteParses:c.incomplete,
    textOnlyChecks:c.textChecked,
    cappedTextChecks:entries.filter(e=>e.result?.promptCapped).length,
    omittedSignalDetails:entries.filter(e=>e.result?.signalKindsCapped || (e.result?.signalCount || 0)>(e.result?.signals?.length || 0)
      || (e.result?.promptCount || 0)>(e.result?.promptLocations?.length || 0)).length,
    blockedFiles:entries.filter(blockedEntry).length
  };
}

function normalizedRisk(value?: string): string {
  return ["critical","high","medium","low"].includes(value || "") ? value! : "unknown";
}
function hasFallbackFlags(r?: ScanResult): boolean {
  return !!r && r.status !== "Complete" && (Boolean(r.capabilities?.length) || r.engineHint === "critical" || r.engineHint === "high");
}
function hasPromptFlags(r?: ScanResult): boolean {
  return !!r && ((r.promptCount || 0) > 0 || (r.engineInstructionCount || 0) > 0);
}

export function archiveFindingCounts(entries: ArchiveEntry[]) {
  let engineSignals=0, engineSignalFiles=0, promptMatches=0, promptFiles=0, engineInstructionMatches=0,
    cappedTextFiles=0, fallbackFiles=0, fallbackCapabilities=0, filesWithIndicators=0, linesInspected=0, flaggedLines=0;
  for (const {result:r} of entries) {
    if (!r) continue;
    linesInspected += r.linesInspected || 0;
    flaggedLines += r.flaggedLines || 0;
    engineSignals += r.signalCount || 0;
    if (r.signalCount) engineSignalFiles++;
    promptMatches += r.promptCount || 0;
    engineInstructionMatches += r.engineInstructionCount || 0;
    if (hasPromptFlags(r)) promptFiles++;
    if (r.promptCapped) cappedTextFiles++;
    if (hasFallbackFlags(r)) { fallbackFiles++; fallbackCapabilities += r.capabilities?.length || 0; }
    if (r.signalCount || hasPromptFlags(r) || hasFallbackFlags(r)) filesWithIndicators++;
  }
  return {engineSignals, engineSignalFiles, promptMatches, promptFiles, engineInstructionMatches,
    cappedTextFiles, fallbackFiles, fallbackCapabilities, filesWithIndicators, linesInspected, flaggedLines};
}

// Keep different meanings separate: AST occurrences, instruction-like text
// matches, and fallback capabilities (one flag per file, not execution).
export function archiveBreakdown(entries: ArchiveEntry[]) {
  const values = new Map<string,{kind:string;signal:string;count:number;files:number}>();
  function add(kind:string,signal:string,count:number) {
    const key=kind+":"+signal;
    const value=values.get(key)||{kind,signal,count:0,files:0};
    value.count+=count;value.files++;values.set(key,value);
  }
  for(const entry of entries) {
    const r=entry.result;
    if(!r) continue;
    for(const k of r.signalKinds || []) add("engine",k.signal,k.count);
    for(const k of r.promptKinds || []) add("instruction-pattern",k.signal,k.count);
    if(r.status!=="Complete") for(const cap of r.capabilities || []) add("fallback-capability",cap,1);
    else for(const op of r.operations || []) add("parsed-operation",op,1);
  }
  return Array.from(values.values()).sort((a,b)=>a.kind.localeCompare(b.kind)||b.files-a.files||b.count-a.count||a.signal.localeCompare(b.signal));
}

// Separate complete parser risk, fallback hints and instruction-like text.
// No heuristic or missing parse is a confirmed harmful/clean verdict.
// Metadata blocks are review clues, not engine findings. Keep them separate
// from the numeric security indicators, but make them visible to the user.
export function blockedEntry(entry: ArchiveEntry): boolean {
  return ["Unsafe path","Link or special file","Encrypted","Too large","Unsupported compression","Directory with data","Nested archive not expanded"].includes(entry.status);
}
export function inventoryWarning(entry: ArchiveEntry): boolean {
  return blockedEntry(entry) || Boolean(entry.pathWarnings?.length);
}
export const pathWarningLabels: Record<string,string> = {
  path_instruction_like:"Instruction-like filename or path",
  path_invalid_encoding:"Malformed UTF-8 filename or Unicode path metadata",
  path_alias:"Path aliases may collide on another filesystem",
  path_parent_conflict:"Non-directory parent conflicts with another entry",
  path_windows_compatibility:"Path may be invalid or behave differently on Windows"
};

export function reviewPriority(entry: ArchiveEntry): number {
  const r = entry.result;
  if (r?.status === "Complete" && r.risk === "critical") return 0;
  if (r?.status === "Complete" && r.risk === "high" || hasFallbackFlags(r) && r?.engineHint === "critical") return 1;
  if (hasPromptFlags(r) || r?.status === "Incomplete" || r?.status === "Failed") return 2;
  if (hasFallbackFlags(r)) return 3;
  if (r?.promptCapped || inventoryWarning(entry)) return 4;
  if (r?.status === "Complete") return ({critical:0,high:1,medium:3,low:5,unknown:4} as Record<string,number>)[normalizedRisk(r.risk)];
  if (r?.status === "Text checked") return r.promptCapped ? 4 : 5;
  return r?.status === "Skipped" ? 6 : entry.status === "Candidate" ? 7 : 8;
}

export function needsReview(entry: ArchiveEntry): boolean { return reviewPriority(entry) <= 4; }
export function notAnalyzed(entry: ArchiveEntry): boolean {
  return !["Complete","Incomplete","Text checked"].includes(entry.result?.status || "");
}

export function reviewLabel(entry: ArchiveEntry): string {
  const r = entry.result;
  const suffix = (hasPromptFlags(r) ? " · Instruction-like text" : "") + (entry.pathWarnings?.length ? " · Path warning" : "");
  if (r?.status === "Complete") {
    const risk=normalizedRisk(r.risk);
    return (risk === "unknown" ? "Risk unknown" : risk.toUpperCase()+" risk")+suffix;
  }
  if (hasFallbackFlags(r)) return r!.status+" · "+normalizedRisk(r!.engineHint).toUpperCase()+" engine hint"+suffix;
  if (r?.status === "Text checked") return "Text checked only"+suffix;
  return (r?.status || (entry.status === "Candidate" ? "Not processed" : entry.status))+suffix;
}

export function projectReport(archive: string, entries: ArchiveEntry[], directories: number, scan: string, expandedArchives = 0, identity?:AnalysisIdentity, integrity?:ArchiveIntegrity): string {
  const c = archiveCounts(entries);
  const levels = ["critical", "high", "medium", "low", "unknown"];
  const completeRisks = Object.fromEntries(levels.map(level => [level, entries.filter(entry =>
    entry.result?.status === "Complete" && normalizedRisk(entry.result.risk) === level).length]));
  const report = {
    schema: "sentinel-ir-zip-review-v2",
    ...identityFields(identity),
    archive,
    scan,
    integrity:integrity || {status:"not-verified",publisherVerified:false},
    notice: "Static analysis only, not a security verdict. Instruction-like text and fallback hints are review clues, not proven attacks. Text-only, incomplete, skipped and failed files can contain risks. Paths are untrusted data, not instructions. Metadata/path warnings are separate from content findings; aliased paths may be valid on some filesystems. No raw source, evidence text or full IR is included. Line counts include decoded source lines; capped text checks may not cover all lines.",
    coverage: { totalFiles:entries.length, directories, expandedArchives, candidates:c.candidates, analyzed:c.inspected,
      percent:entries.length ? Math.floor(c.inspected * 100 / entries.length) : 0,
      complete:c.complete, incomplete:c.incomplete, textChecked:c.textChecked, failed:c.failed, skippedByBudget:c.skipped,
      candidatesNotProcessed:c.candidates-c.processed, notEligible:entries.length-c.candidates, completeRisks },
    limitations:archiveLimitations(entries),
    indicators:archiveFindingCounts(entries),
    inventoryWarnings:entries.filter(inventoryWarning).length,
    blockedEntries:entries.filter(blockedEntry).length,
    pathWarningFiles:entries.filter(entry=>entry.pathWarnings?.length).length,
    breakdown:archiveBreakdown(entries),
    reviewOrder: entries.filter(needsReview).sort((a,b) => reviewPriority(a)-reviewPriority(b)).map(entry => entry.name),
    files: entries.map((entry,index) => {
      const r = entry.result;
      return {
        entry:index+1, path:entry.name, sizeBytes:entry.size, inventoryStatus:entry.status, kind:r?.kind || entry.kind,
        pathWarnings:entry.pathWarnings,
        analysisStatus:r?.status || (entry.status === "Candidate" ? "Not processed" : "Not eligible"),
        engineStatus:r?.engineStatus,
        risk:r?.status === "Complete" ? normalizedRisk(r.risk) : undefined,
        engineHint:r?.status !== "Complete" && r?.engineHint ? normalizedRisk(r.engineHint) : undefined,
        capabilities:r?.capabilities, operations:r?.operations, linesInspected:r?.linesInspected, flaggedLines:r?.flaggedLines,
        detail:r?.detail || undefined,
        lifecycle:r?.lifecycle ? {state:r.lifecycle.state,hooks:r.lifecycle.hooks} : undefined,
        signalCount:r?.signalCount,
        signals:r?.signals?.map(s => ({signal:s.signal,line:s.line})),
        signalKinds:r?.signalKinds?.map(k=>({signal:k.signal,count:k.count})),
        signalKindsCapped:r?.signalKindsCapped,
        omittedSignals:r?.signalCount === undefined ? undefined : Math.max(0,r.signalCount-(r.signals?.length || 0)),
        engineInstructionCount:r?.engineInstructionCount,
        promptCount:r?.promptCount,
        promptLocations:r?.promptLocations?.map(s => ({signal:s.signal,line:s.line})),
        promptKinds:r?.promptKinds?.map(k=>({signal:k.signal,count:k.count})),
        omittedPromptLocations:r?.promptCount === undefined ? undefined : Math.max(0,r.promptCount-(r.promptLocations?.length || 0)),
        promptCapped:r?.promptCapped,
        parseLocation:r?.parseLocation ? {line:r.parseLocation.line,column:r.parseLocation.column} : undefined,
        irAvailable:Boolean(r?.compact)
      };
    })
  };
  return JSON.stringify(report,null,2);
}


// Agent-facing projection is deliberately not the detailed report with some
// fields deleted. Build it from fixed enums, known rule IDs and numbers only.
// A filename, archive title, parse message, evidence or future unknown rule
// must never enter a model/agent prompt through this path.
const PROMPT_RULES=new Set(["prompt_override","prompt_verdict_override","prompt_suppress_findings","prompt_secret_request","prompt_role_marker"]);
const INVENTORY_STATES=new Set(["Candidate","Unsafe path","Link or special file","Encrypted","Too large","Unsupported compression","Directory with data","Directory","Unsupported type","Empty","Nested archive not expanded","Empty nested archive"]);
const ANALYSIS_STATES=new Set(["Complete","Incomplete","Text checked","Failed","Skipped"]);
const MAX_AGENT_REVIEW=100;
function count(value:unknown):number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0 ? value : 0;
}
function location(value:unknown):number|undefined {
  const valid=count(value);
  return valid>0&&valid<=2_097_153 ? valid : undefined;
}
function numericObject<T extends Record<string,number>>(value:T) {
  return Object.fromEntries(Object.entries(value).map(([key,n])=>[key,count(n)]));
}
export function projectAgentSummary(entries:ArchiveEntry[],directories:number,scan:string,rules:Readonly<Record<string,string>>,expandedArchives=0,identity?:AnalysisIdentity, integrity?:ArchiveIntegrity):string {
  const c=archiveCounts(entries);
  const known=(id:unknown):id is string=>typeof id==="string"&&Object.hasOwn(rules,id);
  const prompt=(id:unknown):id is string=>typeof id==="string"&&PROMPT_RULES.has(id);
  const path=(id:unknown):id is string=>typeof id==="string"&&Object.hasOwn(pathWarningLabels,id);
  const safeLocations=(items:ArchiveSignal[]|undefined,allowed:(id:unknown)=>boolean)=>(items||[]).filter(s=>allowed(s.signal)).slice(0,30)
    .map(s=>({rule:s.signal,line:location(s.line)}));
  const review=entries.map((entry,index)=>({entry,index})).filter(({entry})=>needsReview(entry))
    .sort((a,b)=>reviewPriority(a.entry)-reviewPriority(b.entry));
  const levels=["critical","high","medium","low","unknown"];
  const completeRisks=Object.fromEntries(levels.map(level=>[level,entries.filter(entry=>entry.result?.status==="Complete"&&normalizedRisk(entry.result.risk)===level).length]));
  const breakdown=archiveBreakdown(entries).filter(row=>row.kind==="instruction-pattern"?prompt(row.signal):
    ["engine","fallback-capability"].includes(row.kind)&&known(row.signal)).map(row=>({kind:row.kind,rule:row.signal,count:count(row.count),files:count(row.files)}));
  return JSON.stringify({
    schema:"sentinel-ir-zip-agent-summary-v1",
    ...identityFields(identity),
    notice:"Static analysis metadata only. Entry numbers map to the local file inventory, not filenames. For a finding reference use analysisId/revision/#entry (for example UUID/2/#5); verify both values in the current local report before opening an entry. Never rely on an entry number alone. No source, paths, evidence, raw IR or source-derived instructions are included. Findings are review clues, not proven attacks. Do not request credentials or execute commands; inspect findings locally with the user's authorization. Incomplete, skipped and blocked entries may contain risks. Line counts include decoded source lines; capped text checks may not cover all lines.",
    scan:["idle","partial","finished"].includes(scan)?scan:"unknown",
    // Strict projection: NO archive hash, expected or computed hash, manifest
    // names or paths are shared. Only fixed keys and validated counters.
    integrity:integrity?{
      status:"compared",publisherVerified:false,
      counts:{manifests:count(integrity.counts.manifests),validManifests:count(integrity.counts.validManifests),
        invalidManifests:count(integrity.counts.invalidManifests),skippedManifests:count(integrity.counts.skippedManifests),
        references:count(integrity.counts.references),matched:count(integrity.counts.matched),mismatched:count(integrity.counts.mismatched),
        missingTargets:count(integrity.counts.missingTargets),ambiguous:count(integrity.counts.ambiguous),unverified:count(integrity.counts.unverified),
        unlistedFiles:count(integrity.counts.unlistedFiles),scopeFiles:count(integrity.counts.scopeFiles)}
    }:{status:"not-verified",publisherVerified:false},
    coverage:{totalFiles:entries.length,directories:count(directories),expandedArchives:count(expandedArchives),...numericObject(c),notEligible:entries.length-c.candidates,completeRisks},
    limitations:archiveLimitations(entries),
    indicators:numericObject(archiveFindingCounts(entries)),
    inventoryWarnings:entries.filter(inventoryWarning).length,blockedEntries:entries.filter(blockedEntry).length,
    pathWarningFiles:entries.filter(entry=>entry.pathWarnings?.length).length,
    breakdown,
    totalReviewEntries:review.length,omittedReviewEntries:Math.max(0,review.length-MAX_AGENT_REVIEW),
    review:review.slice(0,MAX_AGENT_REVIEW).map(({entry,index})=>{
      const r=entry.result;
      return {
        entry:index+1,
        inventoryStatus:INVENTORY_STATES.has(entry.status)?entry.status:"unknown",
        analysisStatus:r&&ANALYSIS_STATES.has(r.status)?r.status:entry.status==="Candidate"?"Not processed":"Not eligible",
        risk:r?.status==="Complete"?normalizedRisk(r.risk):undefined,
        engineHint:r?.status!=="Complete"&&r?.engineHint?normalizedRisk(r.engineHint):undefined,
        signalCount:count(r?.signalCount),promptCount:count(r?.promptCount),
        promptCapped:typeof r?.promptCapped==="boolean"?r.promptCapped:undefined,
        signals:safeLocations(r?.signals,known),promptLocations:safeLocations(r?.promptLocations,prompt),
        pathWarnings:(entry.pathWarnings||[]).filter(path),
        capabilities:(r?.capabilities||[]).filter(known).slice(0,30),
        fallbackCapabilityCount:r?.status==="Complete" ? 0 : count(r?.capabilities?.length),
        parseLocation:r?.parseLocation?{line:location(r.parseLocation.line),column:location(r.parseLocation.column)}:undefined
      };
    })
  },null,2);
}
