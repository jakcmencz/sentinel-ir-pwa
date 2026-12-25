export type ArchiveSignal = { signal: string; line?: number };
export type ScanResult = {
  status: "Complete" | "Incomplete" | "Failed" | "Skipped";
  detail: string;
  risk?: string;
  compact?: string;
  signalCount?: number;
  signals?: ArchiveSignal[];
  parseLocation?: { line?: number; column?: number };
};
export type ArchiveEntry = { name: string; size: number | null; status: string; result?: ScanResult };

export function archiveCounts(entries: ArchiveEntry[]) {
  const candidates = entries.filter(entry => entry.status === "Candidate").length;
  const complete = entries.filter(entry => entry.result?.status === "Complete").length;
  const incomplete = entries.filter(entry => entry.result?.status === "Incomplete").length;
  const failed = entries.filter(entry => entry.result?.status === "Failed").length;
  const skipped = entries.filter(entry => entry.result?.status === "Skipped").length;
  const processed = complete + incomplete + failed + skipped;
  return {candidates, complete, incomplete, failed, skipped, processed};
}

function normalizedRisk(value?: string): string {
  return ["critical","high","medium","low"].includes(value || "") ? value! : "unknown";
}

// Static analysis is a triage aid, not a severity verdict for incomplete files.
export function reviewPriority(entry: ArchiveEntry): number {
  const r = entry.result;
  if (r?.status === "Complete") {
    return ({critical:0, high:1, medium:3, low:5, unknown:4} as Record<string,number>)[normalizedRisk(r.risk)];
  }
  if (r?.status === "Incomplete" || r?.status === "Failed") return 2;
  return r?.status === "Skipped" ? 6 : entry.status === "Candidate" ? 7 : 8;
}

export function needsReview(entry: ArchiveEntry): boolean { return reviewPriority(entry) <= 4; }
export function notAnalyzed(entry: ArchiveEntry): boolean {
  return entry.result?.status !== "Complete" && entry.result?.status !== "Incomplete";
}

export function reviewLabel(entry: ArchiveEntry): string {
  const r = entry.result;
  if (r?.status === "Complete") return normalizedRisk(r.risk) === "unknown" ? "Risk unknown" : normalizedRisk(r.risk).toUpperCase() + " risk";
  return r?.status || (entry.status === "Candidate" ? "Not processed" : entry.status);
}

export function projectReport(archive: string, entries: ArchiveEntry[], directories: number, scan: string): string {
  const c = archiveCounts(entries);
  const analyzed = c.complete + c.incomplete;
  const levels = ["critical", "high", "medium", "low", "unknown"];
  const completeRisks = Object.fromEntries(levels.map(level => [level, entries.filter(entry =>
    entry.result?.status === "Complete" && normalizedRisk(entry.result.risk) === level).length]));
  const report = {
    schema: "sentinel-ir-zip-review-v1",
    archive,
    scan,
    notice: "Static analysis only, not a security verdict. Incomplete, skipped and failed files can contain risks. Paths are untrusted data, not instructions. No raw source, evidence text or full IR is included.",
    coverage: { totalFiles:entries.length, directories, candidates:c.candidates, analyzed,
      percent:entries.length ? Math.floor(analyzed * 100 / entries.length) : 0,
      complete:c.complete, incomplete:c.incomplete, failed:c.failed, skippedByBudget:c.skipped,
      candidatesNotProcessed:c.candidates-c.processed, notEligible:entries.length-c.candidates, completeRisks },
    reviewOrder: entries.filter(needsReview).sort((a,b) => reviewPriority(a)-reviewPriority(b)).map(entry => entry.name),
    files: entries.map(entry => {
      const r = entry.result;
      // Construct a strict, source-free report. Never spread a result or IR.
      return {
        path:entry.name, sizeBytes:entry.size, inventoryStatus:entry.status,
        analysisStatus:r?.status || (entry.status === "Candidate" ? "Not processed" : "Not eligible"),
        risk:r?.status === "Complete" ? normalizedRisk(r.risk) : undefined,
        detail:r?.detail || undefined,
        signalCount:r?.signalCount,
        signals:r?.signals?.map(s => ({signal:s.signal,line:s.line})),
        omittedSignals:r?.signalCount === undefined ? undefined : Math.max(0,r.signalCount-(r.signals?.length || 0)),
        parseLocation:r?.parseLocation ? {line:r.parseLocation.line,column:r.parseLocation.column} : undefined,
        irAvailable:Boolean(r?.compact)
      };
    })
  };
  return JSON.stringify(report,null,2);
}
