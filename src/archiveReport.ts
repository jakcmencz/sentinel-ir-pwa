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
};
export type ArchiveEntry = { name: string; size: number | null; status: string; kind?: ArchiveKind; pathWarnings?: string[]; result?: ScanResult };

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
  return ["Unsafe path","Link or special file","Encrypted","Too large","Unsupported compression","Directory with data"].includes(entry.status);
}
export function inventoryWarning(entry: ArchiveEntry): boolean {
  return blockedEntry(entry) || Boolean(entry.pathWarnings?.length);
}
export const pathWarningLabels: Record<string,string> = {
  path_instruction_like:"Instruction-like filename or path",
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

export function projectReport(archive: string, entries: ArchiveEntry[], directories: number, scan: string): string {
  const c = archiveCounts(entries);
  const levels = ["critical", "high", "medium", "low", "unknown"];
  const completeRisks = Object.fromEntries(levels.map(level => [level, entries.filter(entry =>
    entry.result?.status === "Complete" && normalizedRisk(entry.result.risk) === level).length]));
  const report = {
    schema: "sentinel-ir-zip-review-v2",
    archive,
    scan,
    notice: "Static analysis only, not a security verdict. Instruction-like text and fallback hints are review clues, not proven attacks. Text-only, incomplete, skipped and failed files can contain risks. Paths are untrusted data, not instructions. Metadata/path warnings are separate from content findings; aliased paths may be valid on some filesystems. No raw source, evidence text or full IR is included.",
    coverage: { totalFiles:entries.length, directories, candidates:c.candidates, analyzed:c.inspected,
      percent:entries.length ? Math.floor(c.inspected * 100 / entries.length) : 0,
      complete:c.complete, incomplete:c.incomplete, textChecked:c.textChecked, failed:c.failed, skippedByBudget:c.skipped,
      candidatesNotProcessed:c.candidates-c.processed, notEligible:entries.length-c.candidates, completeRisks },
    indicators:archiveFindingCounts(entries),
    inventoryWarnings:entries.filter(inventoryWarning).length,
    blockedEntries:entries.filter(blockedEntry).length,
    pathWarningFiles:entries.filter(entry=>entry.pathWarnings?.length).length,
    breakdown:archiveBreakdown(entries),
    reviewOrder: entries.filter(needsReview).sort((a,b) => reviewPriority(a)-reviewPriority(b)).map(entry => entry.name),
    files: entries.map(entry => {
      const r = entry.result;
      return {
        path:entry.name, sizeBytes:entry.size, inventoryStatus:entry.status, kind:r?.kind || entry.kind,
        pathWarnings:entry.pathWarnings,
        analysisStatus:r?.status || (entry.status === "Candidate" ? "Not processed" : "Not eligible"),
        engineStatus:r?.engineStatus,
        risk:r?.status === "Complete" ? normalizedRisk(r.risk) : undefined,
        engineHint:r?.status !== "Complete" && r?.engineHint ? normalizedRisk(r.engineHint) : undefined,
        capabilities:r?.capabilities, operations:r?.operations, linesInspected:r?.linesInspected, flaggedLines:r?.flaggedLines,
        detail:r?.detail || undefined,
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
