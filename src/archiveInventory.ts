import { MAX_PARSER_REQUESTS } from "./parserLifetime";
import { permitted } from "./permission";
import { focusArchivePage } from "./archivePage";
import { isReloadRequired, RELOAD_REQUIRED_EVENT, RELOAD_REQUIRED_MESSAGE } from "./buildBoundary";
import { writeClipboardText, clipboardFailure } from "./clipboard";
import { setupArchiveIntegrity } from "./archiveIntegrityView";
import { archiveCounts, archiveFindingCounts, archiveBreakdown, needsReview, notAnalyzed, projectReport, projectAgentSummary, reviewLabel, reviewPriority, inventoryWarning, blockedEntry, pathWarningLabels, archiveLimitations, newAnalysisIdentity, nextAnalysisRevision, resolveReportEntry } from "./archiveReport";
import type { ArchiveEntry as Entry, ScanResult, AnalysisIdentity } from "./archiveReport";
import { installationRole } from "./installReview.js";
type InventoryReply = { type: "inventory"; files: Entry[]; directories: number; expandedArchives?: number } | { type: "error"; message: string };
type BatchReply = { type: "batch-start"; total: number; candidates: number } | ({ type: "batch-entry"; index: number } & ScanResult)
  | { type: "batch-done" } | { type: "batch-error"; message: string };

const ZIP_MIME = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);

// Android document providers sometimes supply a MIME type but omit the
// filename extension. The worker still validates the bytes as a ZIP.
export function isZipFile(file: File): boolean {
  return /\.zip$/i.test(file.name) || (!/\.[^./\\]+$/.test(file.name) && ZIP_MIME.has(file.type.toLowerCase()));
}

const ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
const PAGE_SIZE = 25;
const SUMMARY_INTERVAL_MS = 200;
const INVENTORY_TIMEOUT_MS = 20_000;
const BATCH_TIMEOUT_MS = 120_000;

// Never round partial coverage up to 100%, even with 999/1,000 files.
function coverage(count: number, total: number): string {
  const percent = total ? count * 100 / total : 0;
  return percent > 0 && percent < 1 ? "<1%" : Math.floor(percent) + "%";
}

export function setupArchiveInventory(baseUrl: string, reportChanged: (unsaved: boolean) => void,
  signalLabels: Readonly<Record<string, string>>, editorRevision: () => number,
  openEditor: (name: string, source: string, expectedRevision: number) => boolean,
  verifyReadyAfterFailure: () => void) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $("archive-panel");
  const input = $<HTMLInputElement>("archive-input");
  const clear = $<HTMLButtonElement>("archive-clear");
  const analyze = $<HTMLButtonElement>("archive-analyze");
  const resume = $<HTMLButtonElement>("archive-resume");
  const progress = $<HTMLProgressElement>("archive-progress");
  const auto = $<HTMLInputElement>("archive-auto");
  const state = $("archive-status");
  const summary = $("archive-summary");
  const detail = $<HTMLDetailsElement>("archive-detail");
  const list = $("archive-list");
  const previous = $<HTMLButtonElement>("archive-prev");
  const next = $<HTMLButtonElement>("archive-next");
  const pageLabel = $("archive-page");
  const filter = $<HTMLSelectElement>("archive-filter");
  const search = $<HTMLInputElement>("archive-search");
  const review = $("archive-review");
  const reviewList = $("archive-priority-list");
  let entries: Entry[] = [];
  let page = 0, directories = 0, expandedArchives = 0;
  let worker: Worker | null = null;
  let progressFrame: number | undefined;
  let summaryTimer: number | undefined;
  let timer: number | undefined;
  let revision = 0;
  let analysisIdentity: AnalysisIdentity | null = null;
  let clipboardBusy = false;
  const reportReference = $<HTMLInputElement>("archive-report-reference");
  const lookupStatus = $("archive-lookup-status");
  const reportStatus = $("archive-report-status");
  const limitations = $<HTMLDetailsElement>("archive-limitations");
  function clearReportMessages():void {
    reportStatus.hidden = lookupStatus.hidden = true;
    reportStatus.textContent = lookupStatus.textContent = "";
    reportReference.value = "";
  }
  function newReportIdentity():void {
    analysisIdentity = newAnalysisIdentity();
    clearReportMessages();
  }
  function advanceReportRevision():void {
    if (analysisIdentity) analysisIdentity = nextAnalysisRevision(analysisIdentity);
    clearReportMessages();
  }
  function lookupMessage(text:string):void { lookupStatus.textContent=text; lookupStatus.hidden=false; }
  function canExport():boolean {
    return !!analysisIdentity && !review.hidden && hasReport() && !integrity.isRunning();
  }
  function updateExportControls():void {
    const disabled = !canExport();
    ($("archive-copy-agent") as HTMLButtonElement).disabled = disabled || clipboardBusy;
    ($("archive-copy-report") as HTMLButtonElement).disabled = disabled || clipboardBusy;
    ($("archive-download-agent") as HTMLButtonElement).disabled = disabled;
    ($("archive-download-report") as HTMLButtonElement).disabled = disabled;
    ($("archive-report-open") as HTMLButtonElement).disabled = disabled;
  }
  let selectedFile: File | null = null;
  let archiveName = "";
  let selectedView: HTMLButtonElement | null = null;
  let selectedEntry: Entry | null = null;
  let readWorker: Worker | null = null;
  let scheduledRead: number | undefined;
  let readTimer: number | undefined;
  let readToken = 0;
  let previewSource: string | null = null;
  let previewLine = 1;
  const openSource = $<HTMLButtonElement>("archive-open-source");
  const sourceStatus = $("archive-source-status");
  const integrity = setupArchiveIntegrity(baseUrl,()=>selectedFile,()=>{
    // Checksum state is part of each immutable export snapshot.
    revision++;
    advanceReportRevision();
    reportChanged(counts().processed>0 || Boolean(integrity.result()) || integrity.isRunning());
    $("archive-report-status").hidden=true;
    stopRead();
    renderLimitations();
    renderSummary();
  },verifyReadyAfterFailure);
  function hasReport():boolean {
    return counts().processed>0 || entries.some(inventoryWarning) || Boolean(integrity.result());
  }


  function stopRead(success = false): void {
    readToken++;
    window.clearTimeout(readTimer);
    window.clearTimeout(scheduledRead);
    scheduledRead = undefined;
    if (readWorker) previews.release(readWorker, success);
    readWorker = null;
    panel.dataset.preview = "idle";
    openSource.disabled = isReloadRequired();
  }
  document.addEventListener("sentinel-archive-operation", () => { if (readWorker || scheduledRead !== undefined) stopRead(); });
  function sourceMessage(text: string): void {
    sourceStatus.textContent = text;
    sourceStatus.hidden = false;
  }

  // Three isolated roles. Retain at most one idle worker per role after a
  // validated terminal reply. Never retain the File or a request handler.
  let pageActive = true;
  function role(script: string, name: string) {
    let uses = 0, deadline = 0;
    let idle: Worker | undefined, alarm: number | undefined;
    function drop() {
      window.clearTimeout(alarm);
      if (!idle) return;
      idle.onerror = idle.onmessageerror = null;
      idle.terminate();
      idle = undefined;
    }
    function expireAfter(ms: number) {
      window.clearTimeout(alarm);
      deadline = performance.now() + ms;
      alarm = window.setTimeout(drop, ms);
    }
    function take() {
      if (idle && performance.now() >= deadline) drop();
      if (!idle) {
        uses = 1;
        return new Worker(new URL(baseUrl + script, window.location.origin), { name });
      }
      window.clearTimeout(alarm);
      const current = idle;
      idle = undefined;
      current.onerror = current.onmessageerror = null;
      uses++;
      return current;
    }
    function release(current: Worker, success: boolean) {
      current.onmessage = current.onerror = current.onmessageerror = null;
      if (!success || uses >= MAX_PARSER_REQUESTS || !pageActive || document.hidden || isReloadRequired()) {
        current.terminate();
        return;
      }
      idle = current;
      current.onerror = current.onmessageerror = () => {
        if (idle === current) drop();
      };
      expireAfter(15_000);
    }
    function shorten() {
      if (idle && deadline - performance.now() > 3_000) expireAfter(3_000);
    }
    return { take, release, drop, shorten };
  }
  const batches = role("archive-analysis-worker.js", "sentinel-ir-archive-analysis");
  const inventories = role("archive-worker.js", "sentinel-ir-archive");
  const previews = role("archive-worker.js", "sentinel-ir-archive-source");
  const roles = [batches, inventories, previews];
  function dropIdle() { for (const pool of roles) pool.drop(); }
  window.addEventListener("pagehide", () => { pageActive = false; dropIdle(); });
  window.addEventListener("pageshow", () => { pageActive = true; });
  window.addEventListener("offline", dropIdle);
  window.addEventListener("online", dropIdle);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) dropIdle();
  });
  document.addEventListener(RELOAD_REQUIRED_EVENT, dropIdle);
  function stop(completed?: typeof batches): void {
    if (progressFrame !== undefined) cancelAnimationFrame(progressFrame);
    progressFrame = undefined;
    window.clearTimeout(summaryTimer);
    summaryTimer = undefined;
    window.clearTimeout(timer);
    if (worker) {
      if (completed) completed.release(worker, true);
      else worker.terminate();
      worker = null;
    }
  }
  function hideIR(): void {
    stopRead();
    selectedEntry = null;
    previewSource = null; previewLine = 1;
    $("archive-text-view").hidden = true;
    $("archive-text-preview").textContent = "";
    sourceStatus.hidden = true;
    sourceStatus.textContent = "";
    openSource.hidden = true;
    $("archive-ir-detail").hidden = true;
    $("archive-list-panel").hidden = false;
    $("archive-copy-status").hidden = true;
    $("archive-copy-status").textContent = "";
    $("archive-ir-title").textContent = "";
    $("archive-ir-output").textContent = "";
    $("archive-file-findings").replaceChildren();
    $("archive-file-result").textContent = "";
  }

  function reset(): void {
    revision++;
    analysisIdentity = null;
    clearReportMessages();
    $("archive-report-identity").textContent = "";
    ($("archive-report-lookup") as HTMLDetailsElement).open = false;
    limitations.open = false;
    limitations.hidden = true;
    $("archive-limitations-list").replaceChildren();
    stop();
    integrity.reset();
    entries = [];
    selectedFile = null;
    archiveName = "";
    selectedView = null;
    page = 0;
    directories = 0;
    expandedArchives = 0;
    filter.value = "all";
    search.value = "";
    review.hidden = true;
    $("archive-installation").hidden = true;
    $("archive-installation-list").replaceChildren();
    reviewList.replaceChildren();
    $("archive-report-status").hidden = true;
    detail.open = false;
    detail.hidden = true;
    summary.hidden = true;
    summary.replaceChildren();
    summaryView = undefined;
    list.replaceChildren();
    pageLabel.textContent = "";
    clear.hidden = true;
    analyze.hidden = true;
    resume.hidden = true;
    analyze.disabled = false;
    analyze.textContent = "Analyze candidates";
    auto.disabled = false;
    progress.hidden = true;
    hideIR();
    panel.dataset.state = "idle";
    panel.dataset.scan = "idle";
    input.value = "";
  }

  function error(message: string): void {
    reset();
    panel.dataset.state = "error";
    state.textContent = message;
  }

  function inventoryFailure(message: string): void {
    error(message);
    verifyReadyAfterFailure();
  }

  function counts() { return archiveCounts(entries); }

  const promptLabels: Record<string,string> = {
    prompt_override: "Possible instruction override", prompt_verdict_override: "Possible risk-verdict override",
    prompt_suppress_findings: "Possible suppression of findings", prompt_secret_request: "Possible request for secrets",
    prompt_role_marker: "Instruction role marker"
  };
  function showFile(entry: Entry, trigger: HTMLButtonElement): void {
    if (!entries.includes(entry)) return;
    const r: ScanResult | undefined = entry.result || (inventoryWarning(entry) ? {
      status: "Skipped" as const, detail: "Not analyzed: " + entry.status + ". No contents were opened."
    } : undefined);
    if (!r) return;
    // A priority link can be opened before the inventory was ever expanded.
    // Prepare the list for Back before switching to the detail view.
    if (!detail.open) {
      detail.open = true;
      renderPage();
    }
    stopRead();
    selectedEntry = entry;
    previewSource = null;
    previewLine = r.promptLocations?.[0]?.line || 1;
    $("archive-text-view").hidden = true;
    $("archive-text-preview").textContent = "";
    sourceStatus.hidden = true;
    sourceStatus.textContent = "";
    openSource.hidden = !["Complete","Incomplete","Text checked"].includes(r.status) && !(r.status === "Failed" && (r.linesInspected || 0) > 0);
    openSource.textContent = r.status !== "Failed" && (entry.kind || r.kind || "source") === "source" ? "Open source in editor" : "View text locally";
    $("archive-ir-title").textContent = entry.name;
    const signalText = r.signalCount === undefined ? "" : " · " + r.signalCount + " engine signals";
    const promptText = r.promptCount === undefined ? "" : " · " + r.promptCount + (r.promptCapped ? "+" : "") + " instruction-like matches"
      + (r.flaggedLines !== undefined && r.linesInspected !== undefined ? " · " + r.flaggedLines + (r.promptCapped ? "+" : "") + " flagged lines / " + r.linesInspected + (r.promptCapped ? " source lines in opened file; text check limited" : " inspected") : "");
    $("archive-file-result").dataset.priority = String(reviewPriority(entry));
    $("archive-file-result").textContent = "Entry #"+(entries.indexOf(entry)+1)+" · "+reviewLabel(entry) + signalText + promptText
      + (r.detail ? " · " + r.detail : "")
      + (r.status === "Incomplete" ? " · Analysis incomplete; risks may be missing." : "");
    const findings = $("archive-file-findings");
    findings.replaceChildren();
    function item(text: string) {
      const row = document.createElement("li");
      row.textContent = text;
      findings.append(row);
    }
    if (r.parseLocation?.line) {
      item("Parser stopped near line " + r.parseLocation.line + (r.parseLocation.column ? ", column " + r.parseLocation.column : "") + ". Check syntax here.");
    }
    for (const signal of r.signals || []) {
      const label = Object.hasOwn(signalLabels, signal.signal) ? signalLabels[signal.signal] : signal.signal;
      item((signal.line ? "Line " + signal.line + " · " : "") + label + " (" + signal.signal + ")");
    }
    if (r.signalCount !== undefined && r.signalCount > (r.signals?.length || 0))
      item((r.signalCount - (r.signals?.length || 0)) + " additional signal locations omitted by detail limit.");
    if (r.engineStatus === "incomplete" && r.engineHint)
      item("Engine fallback hint: " + r.engineHint.toUpperCase() + ". Text heuristics, not a parsed security verdict.");
    if (r.capabilities?.length) item("Engine-reported capabilities (file-level): " + r.capabilities.join(", "));
    for (const signal of r.promptLocations || []) {
      const row = document.createElement("li");
      const text = (signal.line ? "Line " + signal.line + " · " : "") + (promptLabels[signal.signal] || signal.signal) + " (text pattern)";
      if ((r.status === "Failed" || (entry.kind || r.kind || "source") !== "source") && signal.line) {
        const button = document.createElement("button");
        button.className = "archive-text-line";
        button.type = "button";
        button.textContent = text;
        button.addEventListener("click", () => { previewLine = signal.line!; openSource.click(); });
        row.append(button);
      } else row.textContent = text;
      findings.append(row);
    }
    if (r.promptCount !== undefined && r.promptCount > (r.promptLocations?.length || 0))
      item((r.promptCount - (r.promptLocations?.length || 0)) + " additional instruction-like locations omitted by detail limit.");
    if (r.promptCapped) item("Text pattern limit reached; additional matches may exist.");
    if (entry.result?.lifecycle) {
      const lifecycle = entry.result.lifecycle;
      item(lifecycle.state === "parsed" ? (lifecycle.hooks.length ? "Declared npm lifecycle hooks: " + lifecycle.hooks.join(", ") : "No selected npm lifecycle hook declarations found.")
        : "npm lifecycle declaration inspection incomplete (invalid JSON or hook value).");
      item("Declarations only; not evidence of execution. Commands and dependency lifecycle hooks are not resolved.");
    }
    if (r.promptCount) item("Instruction-like text is a review clue, not proof of malicious intent. Quoted examples can match.");
    if (r.status === "Text checked" && !findings.childElementCount) item("No instruction-like patterns reported. Text checks cannot establish safety.");

    for(const warning of entry.pathWarnings || [])
      item((Object.hasOwn(pathWarningLabels,warning) ? pathWarningLabels[warning] : warning) + " (metadata warning, not a content finding).");
    if (!entry.result) item("Archive metadata only. This entry was not reviewed for content risks.");
    if (!findings.childElementCount && r.status === "Complete") item("No signal locations reported. This does not prove safety.");
    const irOutput = $("archive-ir-output");
    irOutput.textContent = r.compact ? JSON.stringify(JSON.parse(r.compact), null, 2) : "";
    irOutput.hidden = !r.compact;
    $("archive-ir-note").hidden = !r.compact;
    $("archive-copy-ir").hidden = !r.compact;
    selectedView = trigger;
    $("archive-list-panel").hidden = true;
    $("archive-copy-status").hidden = true;
    $("archive-ir-detail").hidden = false;
    $("archive-ir-title").focus({preventScroll:true});
    $("archive-ir-detail").scrollIntoView({block:"start"});
  }

  function renderReview(): void {
    const scan = panel.dataset.scan;
    if (scan !== "finished" && scan !== "partial" && !(scan === "idle" && (entries.some(inventoryWarning) || Boolean(integrity.result())))) {
      review.hidden = true;
      $("archive-report-status").hidden = true;
      updateExportControls();
      return;
    }
    review.hidden = false;
    const prioritized = entries.filter(needsReview).sort((a,b) => reviewPriority(a)-reviewPriority(b));
    $("archive-review-count").textContent = prioritized.length + " files to review";
    $("archive-review-note").textContent = prioritized.length
      ? "Start here: reported risks, incomplete or failed files, and blocked archive entries. Open a file for details."
      : "No review-priority findings in processed files. Unanalyzed files and zero signals do not prove safety.";
    reviewList.replaceChildren();
    for (const entry of prioritized.slice(0,3)) {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button-quiet archive-priority-item";
      button.dataset.priority = String(reviewPriority(entry));
      const name = document.createElement("strong");
      name.textContent = "Entry #"+(entries.indexOf(entry)+1)+" · "+entry.name;
      const meta = document.createElement("span");
      meta.textContent = reviewLabel(entry) + (entry.result?.signalCount !== undefined ? " · " + entry.result.signalCount + " engine signals" : "")
        + (entry.result?.promptCount ? " · " + entry.result.promptCount + (entry.result.promptCapped ? "+" : "") + " text matches" : "");
      button.append(name,meta);
      button.addEventListener("click", () => showFile(entry,button));
      row.append(button);
      reviewList.append(row);
    }
    ($("archive-view-review") as HTMLButtonElement).disabled = !prioritized.length;
    // Allow exporting partial coverage or metadata blocks even when no
    // entry was eligible. A report never implies unopened contents were analyzed.
    $("archive-report-identity").textContent = analysisIdentity
      ? "Analysis ID: " + analysisIdentity.analysisId + " · Revision " + analysisIdentity.revision : "";
    updateExportControls();
  }

  function filteredEntries(): Entry[] {
    const q = search.value.trim().toLowerCase();
    const entryNumber=/^#([1-9]\d{0,3})$/.exec(q);
    const matches = entries.filter((entry,index) => (!q || (entryNumber ? index+1===Number(entryNumber[1]) : entry.name.toLowerCase().includes(q)))
      && (filter.value === "review" ? needsReview(entry)
        : filter.value === "prompt" ? Boolean(entry.result?.promptCount || entry.result?.engineInstructionCount)
        : filter.value === "path-warning" ? Boolean(entry.pathWarnings?.length)
        : filter.value === "blocked" ? blockedEntry(entry)
        : filter.value === "text-checked" ? entry.result?.status === "Text checked"
        : filter.value === "not-analyzed" ? notAnalyzed(entry)
        : filter.value === "analyzed" ? !notAnalyzed(entry)
        : filter.value === "installation" ? Boolean(installationRole(entry.name)) : true));
    return filter.value === "review" ? matches.sort((a,b) => reviewPriority(a)-reviewPriority(b)) : matches;
  }

  function renderLimitations():void {
    const limits = archiveLimitations(entries);
    const explanations = [
      "Publisher identity and signature were not verified.",
      "Dependencies were not checked against a vulnerability database.",
      "Neither code nor installation scripts were executed.",
      "Complete data flow between different files was not verified.",
      integrity.result() ? "SHA-256 comparison is separate from source checks; embedded matching checksums do not establish origin." : "Embedded checksum lists have not been compared."
    ];
    if (limits.patchesNotApplied) explanations.push(limits.patchesNotApplied + (limits.patchesNotApplied===1 ? " patch/diff file was" : " patch/diff files were") + " not applied; the resulting program was not analyzed.");
    if (limits.noSuccessfulContentCheck) explanations.push(limits.noSuccessfulContentCheck + (limits.noSuccessfulContentCheck===1 ? " file has" : " files have") + " no successful content check (unsupported, blocked, failed, skipped or pending).");
    if (limits.unsupportedFiles) explanations.push(limits.unsupportedFiles + (limits.unsupportedFiles===1 ? " file has an unsupported type" : " files have unsupported types") + "; risks may remain.");
    if (limits.blockedFiles) explanations.push(limits.blockedFiles + (limits.blockedFiles===1 ? " file was blocked" : " files were blocked") + " on archive metadata; their content was not analyzed.");
    if (limits.incompleteParses) explanations.push(limits.incompleteParses + (limits.incompleteParses===1 ? " incomplete parse" : " incomplete parses") + " may miss additional risks.");
    if (limits.textOnlyChecks) explanations.push(limits.textOnlyChecks + (limits.textOnlyChecks===1 ? " text-only check" : " text-only checks") + " did not fully parse program behavior.");
    if (limits.cappedTextChecks) explanations.push(limits.cappedTextChecks + (limits.cappedTextChecks===1 ? " text check" : " text checks") + " hit a text scan limit; further signals may exist.");
    if (limits.omittedSignalDetails) explanations.push(limits.omittedSignalDetails + (limits.omittedSignalDetails===1 ? " file has" : " files have") + " additional finding details omitted by report limits.");
    const items=explanations.map(text=>{const li=document.createElement("li");li.textContent=text;return li;});
    $("archive-limitations-list").replaceChildren(...items);
    limitations.hidden=false;
  }

  // A deferred file has a worker result ("Skipped") but still needs a check.
  function remainingChecks(c: ReturnType<typeof counts>) {
    return c.candidates - c.processed + c.skipped;
  }

  // Keep the summary shell for this inventory only. Repeated scans update
  // counters in place, without keeping any File, entry or report snapshots.
  function createSummaryView() {
    const headline = document.createElement("strong");
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "button archive-review-jump";
    jump.addEventListener("click", () => review.scrollIntoView({block:"start"}));
    const hint = document.createElement("p");
    const result = document.createElement("p");
    const indicators = document.createElement("div");
    indicators.className = "archive-indicators";
    const note = document.createElement("p");
    note.textContent = "Indicators are not confirmed attacks or a percentage of malicious code.";
    indicators.append(note);
    const inventoryNote = document.createElement("p");
    const breakdown = document.createElement("details");
    breakdown.className = "archive-breakdown";
    const breakdownTitle = document.createElement("summary");
    breakdown.append(breakdownTitle);
    const excluded = document.createElement("p");
    const risks = document.createElement("p");
    const caution = document.createElement("p");
    summary.replaceChildren(headline, jump, hint, result, indicators, inventoryNote, breakdown, excluded, risks, caution);

    const cells = new Map<string, HTMLSpanElement>();
    function indicator(label: string, value: string) {
      let cell = cells.get(label);
      if (!cell) {
        const group = document.createElement("div");
        const key = document.createElement("strong");
        key.textContent = label;
        cell = document.createElement("span");
        group.append(key, cell);
        indicators.insertBefore(group, note);
        cells.set(label, cell);
      }
      if (cell.textContent !== value) cell.textContent = value;
    }
    return { headline, jump, hint, result, indicators, indicator, inventoryNote, breakdown,
      breakdownTitle, excluded, risks, caution };
  }
  let summaryView: ReturnType<typeof createSummaryView> | undefined;

  function renderSummary(): void {
    const { headline, jump, hint, result, indicators, indicator, inventoryNote,
      breakdown, breakdownTitle, excluded, risks, caution } = summaryView ??= createSummaryView();
    const c = counts();
    const remaining = remainingChecks(c);
    const analyzed = c.inspected;
    const candidateText = c.candidates + "/" + entries.length + " files are analysis candidates"
      + (entries.length ? " (" + coverage(c.candidates, entries.length) + ")" : "");
    const checkedText = (analyzed ? analyzed + "/" + entries.length : "0") + " files checked"
      + (entries.length ? " (" + coverage(analyzed, entries.length) + ")" : "");
    const inventoryOnly = panel.dataset.scan === "idle";
    // Coverage includes text checks and incomplete parses. Put the narrower
    // number first so even a text-only project cannot imply a full parse.
    headline.textContent = inventoryOnly ? candidateText : c.complete + "/" + entries.length + " files fully parsed";
    hint.textContent = checkedText + (inventoryOnly ? "" : " across all check types · " + candidateText)
      + " · " + (entries.length - c.candidates) + " not eligible · " + directories + (directories === 1 ? " folder" : " folders")
      + (expandedArchives ? " · " + expandedArchives + " nested TGZ expanded (coverage counts contained files)" : "");
    result.textContent = c.complete + " complete · " + c.incomplete + " incomplete · " + c.failed + " failed · "
      + remaining + " awaiting checks"
      + (c.skipped ? " (" + c.skipped + " deferred by batch limits)" : "")
      + (c.textChecked ? " · " + c.textChecked + (c.textChecked === 1 ? " text-only check" : " text-only checks") : "");
    const reasons = new Map<string, number>();
    for (const entry of entries) {
      if (entry.status !== "Candidate") reasons.set(entry.status, (reasons.get(entry.status) || 0) + 1);
    }
    excluded.textContent = "Not eligible: " + Array.from(reasons, ([reason, count]) => count + " " + reason.toLowerCase()).join(" · ");
    excluded.hidden = reasons.size === 0;
    const completeRisks = entries.filter(entry => entry.result?.status === "Complete");
    const levels = ["critical", "high", "medium", "low", "unknown"];
    risks.textContent = "Risk levels (complete parses only): " + levels.map(level =>
      level + " " + completeRisks.filter(entry => (entry.result?.risk || "unknown") === level).length).join(" · ");
    risks.hidden = !c.complete;
    const facts = archiveFindingCounts(entries);
    indicators.hidden = panel.dataset.scan === "idle";
    const indicatorRows = [
      ["Files with indicators", String(facts.filesWithIndicators)],
      ["Engine signals", String(facts.engineSignals)+" in "+facts.engineSignalFiles+(facts.engineSignalFiles===1?" file":" files")],
      ["Flagged line locations",String(facts.flaggedLines)+(facts.cappedTextFiles ? "+" : "")+" across "+facts.linesInspected+(facts.cappedTextFiles ? " source lines in opened files; some text checks were limited" : " inspected lines")],
      ["Possible prompt injection", String(facts.promptFiles)+" files · "+facts.promptMatches+(facts.cappedTextFiles ? "+" : "")+" text-pattern matches · "+facts.engineInstructionMatches+" engine instruction-name signals"],
      ["Engine fallback warnings", String(facts.fallbackFiles)+(facts.fallbackFiles===1?" file":" files")+" · "+facts.fallbackCapabilities+(facts.fallbackCapabilities===1?" capability flag":" capability flags")]
    ];
    for (const [label,value] of indicatorRows) indicator(label,value);
    // These two counts are fixed by the inventory, independent of scan progress.
    const metadataWarnings = entries.filter(blockedEntry).length;
    if (metadataWarnings) indicator("Blocked archive entries", metadataWarnings + " · metadata only, not analyzed");
    const pathWarnings = entries.filter(entry=>entry.pathWarnings?.length).length;
    if (pathWarnings) indicator("Path warnings", pathWarnings + " entries · metadata only");
    caution.textContent = panel.dataset.scan === "idle"
      ? "Inventory only, not a security analysis. Nested TGZ bodies may be decompressed to read bounded TAR headers; source content has not been analyzed."
      : "Coverage is not a security verdict. Incomplete, skipped and failed files can contain risks. Results are not saved automatically.";
    breakdown.open = false;
    while (breakdown.lastChild && breakdown.lastChild !== breakdownTitle) breakdown.lastChild.remove();
    const categories = ["finished","partial"].includes(panel.dataset.scan || "") ? archiveBreakdown(entries) : [];
    breakdown.hidden = !categories.length || !["finished","partial"].includes(panel.dataset.scan || "");
    breakdownTitle.textContent = "View indicator types ("+categories.length+")";
    for (const [kind,label] of [["engine","Engine signals"],["instruction-pattern","Instruction-like text"],["fallback-capability","Engine fallback capabilities"],["parsed-operation","Parsed capabilities"]]) {
      const group = categories.filter(item=>item.kind===kind);
      if (!group.length) continue;
      const title=document.createElement("h4");title.textContent=label;breakdown.append(title);
      const rows=document.createElement("ul");
      for(const row of group) {
        const name = kind === "instruction-pattern" ? promptLabels[row.signal] || row.signal
          : Object.hasOwn(signalLabels,row.signal) ? signalLabels[row.signal] : row.signal;
        const item=document.createElement("li");item.textContent=name+" · "+row.files+(row.files===1?" file":" files")
          +(["engine","instruction-pattern"].includes(kind) ? " · "+row.count+(row.count===1?" match":" matches"):"");
        rows.append(item);
      }
      breakdown.append(rows);
    }
    const priority = (["finished","partial"].includes(panel.dataset.scan || "") || (panel.dataset.scan === "idle" && (entries.some(inventoryWarning) || Boolean(integrity.result())))) ? entries.filter(needsReview).sort((a,b)=>reviewPriority(a)-reviewPriority(b)) : [];
    jump.hidden = !priority.length;
    jump.textContent = priority.length ? "Review first: "+priority.length+(priority.length===1?" file":" files")+" ↓ · "+reviewLabel(priority[0]) : "";
    jump.dataset.priority=priority.length ? String(reviewPriority(priority[0])) : "";
    inventoryNote.hidden=!inventoryOnly || !(metadataWarnings || pathWarnings);
    inventoryNote.textContent="Archive metadata only: " + metadataWarnings + " blocked entries · " + pathWarnings + " path warnings (may overlap).";
    summary.hidden = false;
    progress.max = Math.max(1, c.candidates);
    progress.value = c.processed - c.skipped;
    analyze.hidden = c.candidates === 0;
    analyze.disabled = isReloadRequired() || panel.dataset.scan === "running" || integrity.isRunning();
    resume.disabled = isReloadRequired() || integrity.isRunning();
    integrity.setAvailable(!isReloadRequired()&&panel.dataset.state==="done"&&panel.dataset.scan!=="running",panel.dataset.state==="done");
    resume.hidden = panel.dataset.scan !== "partial" || remaining === 0;
    resume.textContent = "Continue remaining (" + remaining + ")";
    analyze.classList.toggle("button-primary", resume.hidden);
    analyze.classList.toggle("button-quiet", !resume.hidden);
    auto.disabled = panel.dataset.scan === "running" || panel.dataset.state === "running";
    renderReview();
    if (panel.dataset.scan !== "running") renderInstallation();
  }

  function renderInstallation(): void {
    const section = $<HTMLDetailsElement>("archive-installation");
    const rows = entries.map((entry,index) => ({entry,index,role:installationRole(entry.name)})).filter(row=>row.role);
    section.hidden = !rows.length;
    $("archive-installation-title").textContent = "Installation & build review (" + rows.length + ")";
    const checked = rows.filter(({entry})=>!notAnalyzed(entry)).length;
    const manifests = rows.filter(({entry})=>entry.result?.lifecycle?.state==="parsed").length;
    const hooks = rows.reduce((total,{entry})=>total+(entry.result?.lifecycle?.hooks.length||0),0);
    $("archive-installation-counts").textContent = checked + "/" + rows.length + " checked · " + manifests + " npm manifests inspected for lifecycle declarations · " + hooks + " hook declarations";
    const list = $("archive-installation-list");
    list.replaceChildren();
    // List at most 5 priority items. The existing bounded paginated inventory
    // opens all matches without flooding a narrow screen.
    rows.sort((a,b)=>reviewPriority(a.entry)-reviewPriority(b.entry)||a.index-b.index);
    for(const {entry,index,role} of rows.slice(0,5)) {
      const row=document.createElement("li"),label=document.createElement("strong"),status=document.createElement("p");
      label.textContent="Entry #" + (index+1) + " · " + entry.name;
      const r=entry.result;
      status.textContent=role + " · " + reviewLabel(entry) +
        (r?.lifecycle ? " · " + (r.lifecycle.state === "invalid" ? "npm declaration inspection incomplete" : r.lifecycle.hooks.length ? r.lifecycle.hooks.join(", ") : "No selected hooks declared") : "") +
        (r?.capabilities?.length ? " · Engine hints: " + r.capabilities.map(cap=>Object.hasOwn(signalLabels,cap)?signalLabels[cap]:cap).join(", ") : "");
      row.append(label,status);list.append(row);
    }
    $("archive-installation-more").textContent=rows.length>5 ? "Showing 5 of "+rows.length+" files. Use the filtered inventory for all files." : "";
  }

  function renderPage(): void {
    hideIR();
    selectedView = null;
    list.replaceChildren();
    // Build rows on demand when the inventory opens.
    if (!detail.open) return;
    const shown = filteredEntries();
    const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    for (const entry of shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.className = "archive-name";
      name.textContent = "Entry #"+(entries.indexOf(entry)+1)+" · "+entry.name;
      const meta = document.createElement("span");
      meta.className = "archive-entry-meta";
      meta.textContent = (entry.size === null ? "Unknown size" : entry.size.toLocaleString() + " B") + " · "
        + (entry.result ? reviewLabel(entry) + (entry.result.promptCount ? " · " + entry.result.promptCount + " text matches" : "")
           + (entry.result.detail ? " · " + entry.result.detail : "") : entry.status + (entry.kind ? " · " + entry.kind : "") + (entry.pathWarnings?.length ? " · Path warning" : ""));
      row.append(name, meta);
      if (entry.result || inventoryWarning(entry)) {
        const view = document.createElement("button");
        view.type = "button";
        view.className = "button button-quiet archive-view-ir";
        view.textContent = "View findings";
        view.addEventListener("click", () => showFile(entry,view));
        row.append(view);
      }
      list.append(row);
    }
    pageLabel.textContent = shown.length ? "Page " + (page + 1) + " of " + pages + (filter.value !== "all" || search.value.trim() ? " · " + shown.length + " matching" : "") : "No matching files";
    previous.disabled = page === 0;
    next.disabled = page + 1 === pages;
  }

  function showInventory(files: Entry[], folderCount: number, expandedCount = 0): void {
    entries = files;
    directories = folderCount;
    expandedArchives = expandedCount;
    detail.hidden = entries.length === 0;
    $("archive-detail-title").textContent = "View file inventory (" + entries.length + ")";
    state.textContent = !entries.length ? "No files in " + archiveName + "."
      : counts().candidates === 0
        ? "No supported source or text files in " + archiveName + ". Open file inventory to see why."
        : "Inventory complete: " + archiveName + ". Select Analyze candidates to inspect eligible files.";
    clear.textContent = "Clear inventory";
    panel.dataset.state = "done";
    renderLimitations();
    renderSummary();
    renderPage();
    if (auto.checked && counts().candidates > 0) startScan();
  }

  function confirmDiscard(): boolean {
    return !(entries.some(entry => entry.result) || integrity.result()) || window.confirm("Discard the current ZIP analysis results? They are not saved automatically.");
  }

  function openArchive(file: File, navigate = false): void {
    if (isReloadRequired()) { input.value = ""; state.textContent = RELOAD_REQUIRED_MESSAGE; return; }
    if (!confirmDiscard()) { input.value = ""; return; }
    document.dispatchEvent(new Event("sentinel-archive-operation"));
    if (selectedFile) reportChanged(false);
    reset();
    if (navigate) $("archive-title").scrollIntoView({ block: "start" });
    if (!isZipFile(file)) { error("Choose a .zip file. RAR and other archives are not supported yet."); return; }
    if (file.size > ARCHIVE_MAX_BYTES) { error("ZIP exceeds the 16 MiB inventory limit. Create a smaller source-only ZIP (exclude dependencies and build output)."); return; }
    selectedFile = file;
    newReportIdentity();
    const token = revision;
    archiveName = file.name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, "\uFFFD").slice(0, 160);
    state.textContent = "Reading ZIP directory locally…";
    clear.hidden = false;
    clear.textContent = "Cancel inventory";
    panel.dataset.state = "running";
    auto.disabled = true;
    try {
      const instance = worker = inventories.take();
      timer = window.setTimeout(() => {
        if (token === revision) inventoryFailure("ZIP inventory timed out. Try a smaller archive.");
      }, INVENTORY_TIMEOUT_MS);
      instance.onmessage = (event: MessageEvent<InventoryReply & { requestId: number }>) => {
        if (token !== revision || instance !== worker || event.data?.requestId !== token) return;
        stop(event.data.type === "inventory" ? inventories : undefined);
        if (event.data.type === "inventory") showInventory(event.data.files, event.data.directories, event.data.expandedArchives);
        else error(event.data.message);
      };
      instance.onerror = event => {
        event.preventDefault();
        if (token !== revision) return;
        inventoryFailure("Could not start the ZIP inventory. Verify the offline cache and try again.");
      };
      instance.onmessageerror = () => {
        if (token === revision) inventoryFailure("Could not read the inventory response. Try again.");
      };
      instance.postMessage({ type: "inventory", requestId: token, file });
    } catch { inventoryFailure("Could not start the ZIP inventory. Verify the offline cache and try again."); }
  }

  function finishScan(message: string, interrupted = false): void {
    revision++;
    const c = counts();
    stop(!interrupted && !c.failed && c.processed === c.candidates ? batches : undefined);
    panel.dataset.scan = interrupted || c.processed !== c.candidates || c.skipped > 0 ? "partial" : "finished";
    $("archive-detail-title").textContent = "View file results (" + entries.length + ")";
    state.textContent = !interrupted && c.inspected === 0
      ? "No eligible files were inspected successfully. Review the failure or skip reasons in the file inventory."
      : message;
    if (!interrupted && c.skipped && c.inspected) {
      const remaining = remainingChecks(c);
      state.textContent = "Batch limit reached. " + remaining + (remaining === 1 ? " file still needs" : " files still need")
        + " checking. Continue without repeating earlier checks.";
    }
    clear.textContent = "Clear inventory";
    analyze.textContent = "Analyze again";
    reportChanged(c.processed > 0 || Boolean(integrity.result()));
    if (c.failed > 0) verifyReadyAfterFailure();
    renderLimitations();
    renderSummary();
    renderPage();
  }

  function scanFailure(message: string): void {
    finishScan(message,true);
    verifyReadyAfterFailure();
  }

  function startScan(continuing = false): void {
    if (isReloadRequired()) { state.textContent = RELOAD_REQUIRED_MESSAGE; return; }
    if (integrity.isRunning() || !selectedFile || panel.dataset.state !== "done" || !counts().candidates || panel.dataset.scan === "running") return;
    if (!continuing && entries.some(entry=>entry.result) && !window.confirm("Discard the current ZIP analysis results? Checksum comparisons will be kept.")) return;
    if (continuing && panel.dataset.scan !== "partial") return;
    document.dispatchEvent(new Event("sentinel-archive-operation"));
    if (continuing) advanceReportRevision();
    else newReportIdentity();
    limitations.hidden=true;
    revision++;
    stop();
    const token = revision;
    const completedIndices: number[] = [];
    let retainedBytes = 0;
    entries.forEach((entry,index) => {
      if (continuing && entry.result && entry.result.status !== "Skipped") {
        completedIndices.push(index);
        if (entry.result.compact) retainedBytes += new TextEncoder().encode(entry.result.compact).length;
      } else delete entry.result;
    });
    // A continuation updates the same inventory. renderPage clamps the page
    // if fewer entries match after a batch, e.g. the Not checked filter.
    if (!continuing) {
      filter.value = "all";
      search.value = "";
      page = 0;
    }
    let nextSummary = 0;
    function refreshSummary(): void {
      summaryTimer = undefined;
      if (token !== revision || panel.dataset.scan !== "running") return;
      renderSummary();
      nextSummary = performance.now() + SUMMARY_INTERVAL_MS;
    }
    panel.dataset.scan = "running";
    $("archive-installation").hidden = true;
    analyze.textContent = "Analyzing…";
    progress.hidden = false;
    clear.textContent = "Cancel analysis";
    state.textContent = "Analyzing ZIP locally…";
    reportChanged(true);
    // Keep details stable while the live summary changes; refresh on finish
    // or when the user explicitly opens/pages through the list.
    renderSummary();
    renderPage();
    try {
      const instance = worker = batches.take();
      timer = window.setTimeout(() => {
        if (token === revision) scanFailure("Analysis timed out. Completed results are kept; remaining files were not analyzed.");
      }, BATCH_TIMEOUT_MS);
      instance.onmessage = (event: MessageEvent<BatchReply & { batchId: number }>) => {
        if (token !== revision || panel.dataset.scan !== "running") return;
        const message = event.data;
        if (message.batchId !== token) return;
        if (message.type === "batch-start") {
          if (message.total !== entries.length || message.candidates !== counts().candidates)
            scanFailure("ZIP inventory did not match the scan. Reopen the archive.");
        } else if (message.type === "batch-entry") {
          const entry = entries[message.index];
          if (!entry || entry.status !== "Candidate" || entry.result || !["Complete", "Incomplete", "Text checked", "Failed", "Skipped"].includes(message.status)) {
            scanFailure("Unexpected analysis response. Completed results are kept.");
            return;
          }
          entry.result = {status: message.status, detail: message.detail, risk: message.risk, compact: message.compact,
            signals:message.signals, signalCount:message.signalCount, signalKinds:message.signalKinds, signalKindsCapped:message.signalKindsCapped, parseLocation:message.parseLocation, kind:message.kind,
            engineStatus:message.engineStatus, engineHint:message.engineHint, capabilities:message.capabilities, operations:message.operations, engineInstructionCount:message.engineInstructionCount,
            linesInspected:message.linesInspected, flaggedLines:message.flaggedLines,
            promptCount:message.promptCount, promptLocations:message.promptLocations, promptKinds:message.promptKinds, promptCapped:message.promptCapped, lifecycle:message.lifecycle};
          reportChanged(true);
          // Keep the result immediately, including when a user cancels or
          // backgrounds the tab. Only the live DOM update can wait a frame.
          // Deferred files do not advance progress. Finish renders all counts.
          if (message.status !== "Skipped" && progressFrame === undefined) {
            progressFrame = requestAnimationFrame(() => {
              progressFrame = undefined;
              if (token !== revision || panel.dataset.scan !== "running") return;
              const c = counts();
              state.textContent = "Analyzing ZIP locally… " + (c.processed - c.skipped) + "/" + c.candidates + " candidates processed";
              progress.value = c.processed - c.skipped;
              // Only throttle the detailed breakdown. finishScan always renders
              // synchronously on completion, cancellation or failure.
              // Flush the last update even if the worker stops responding.
              if (summaryTimer === undefined) {
                const delay = nextSummary - performance.now();
                if (delay <= 0) refreshSummary();
                else summaryTimer = window.setTimeout(refreshSummary, delay);
              }
            });
          }
        } else if (message.type === "batch-done") {
          finishScan("ZIP analysis finished. Review coverage and per-file results.");
        } else if (message.type === "batch-error") {
          scanFailure(message.message + " Completed results are kept.");
        }
      };
      instance.onerror = event => {
        event.preventDefault();
        if (token !== revision) return;
        scanFailure("ZIP analysis worker stopped. Completed results are kept.");
      };
      instance.onmessageerror = () => {
        if (token === revision) scanFailure("Could not read an analysis response. Completed results are kept.");
      };
      instance.postMessage({ type: "analyze-archive", batchId: token, file: selectedFile, completedIndices, remainingDetailBytes: Math.max(0, 2 * 1024 * 1024 - retainedBytes) });
    } catch { scanFailure("Could not start ZIP analysis. Verify offline cache and retry."); }
  }

  document.addEventListener(RELOAD_REQUIRED_EVENT, () => {
    input.disabled = true;
    stopRead();
    if (panel.dataset.scan === "running") {
      finishScan("Analysis stopped for app update. Completed results are kept; reload to continue.", true);
    } else if (panel.dataset.state === "running") {
      error("Inventory stopped for app update. Reload before opening a ZIP.");
    } else {
      state.textContent = RELOAD_REQUIRED_MESSAGE;
      if (panel.dataset.state === "done") renderSummary();
    }
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) openArchive(file);
  });
  analyze.addEventListener("click", () => startScan());
  resume.addEventListener("click", () => startScan(true));
  clear.addEventListener("click", () => {
    if (panel.dataset.scan === "running") { finishScan("ZIP analysis canceled. Completed results are kept.", true); return; }
    if (!confirmDiscard()) return;
    reportChanged(false);
    reset();
    for (const pool of roles) pool.shorten();
    state.textContent = "Choose a ZIP to inspect it locally.";
  });
  function showTextPreview(source: string): void {
    const lines = source.split(/\r\n?|\n/);
    const line = Math.min(Math.max(1,previewLine),lines.length);
    const from = Math.max(0,line-11), to = Math.min(lines.length,from+30);
    $("archive-text-note").textContent = "Read-only local preview · lines "+(from+1)+"–"+to+" of "+lines.length+". Long lines may be truncated.";
    $("archive-text-preview").textContent = lines.slice(from,to).map((text,index) =>
      String(from+index+1).padStart(4," ")+"  "+(text.length > 300 ? text.slice(0,300)+"…" : text)).join("\n");
    $("archive-text-view").hidden = false;
    $("archive-text-view").scrollIntoView({block:"start"});
  }
  openSource.addEventListener("click", () => {
    if (isReloadRequired()) { sourceMessage(RELOAD_REQUIRED_MESSAGE); return; }
    const entry = selectedEntry;
    const file = selectedFile;
    if (!entry || !file || !entry.result || readWorker || scheduledRead !== undefined || openSource.hidden) return;
    if (integrity.isRunning() || panel.dataset.scan === "running") { sourceMessage("Wait for the current archive operation to finish before opening source."); return; }
    const isText = entry.result.status === "Failed" || (entry.kind || entry.result.kind || "source") !== "source";
    if (isText && previewSource !== null) { showTextPreview(previewSource); return; }
    const index = entries.indexOf(entry);
    if (index < 0) return;
    const expectedEditorRevision = editorRevision();
    const token = ++readToken;
    document.dispatchEvent(new Event("sentinel-archive-operation"));
    panel.dataset.preview = "running";
    openSource.disabled = true;
    sourceMessage("Reading this source file locally…");
    const fail = () => {
      if (token !== readToken) return;
      stopRead();
      sourceMessage("Could not read this source file safely. Your editor and ZIP report are unchanged.");
      verifyReadyAfterFailure();
    };
    // A replacement may already be queued. Give it a chance to cancel
    // this selection before starting a worker or sending the previous ZIP.
    readTimer = window.setTimeout(fail, INVENTORY_TIMEOUT_MS);
    scheduledRead = window.setTimeout(() => {
      scheduledRead = undefined;
      if (token !== readToken || selectedEntry !== entry || selectedFile !== file) return;
      try {
        const instance = readWorker = previews.take();
        instance.onmessage = event => {
          if (token !== readToken || selectedEntry !== entry || instance !== readWorker || event.data?.requestId !== token) return;
          const message = event.data;
          if (message?.type !== "source" || message.name !== entry.name || typeof message.source !== "string"
            || new TextEncoder().encode(message.source).length > 2 * 1024 * 1024) { fail(); return; }
          stopRead(true);
          if (isText) { previewSource = message.source; showTextPreview(message.source); sourceMessage("Local text preview opened. No source was sent or executed."); }
          else if (openEditor(entry.name,message.source,expectedEditorRevision))
            sourceMessage("Opened in source editor. The ZIP report is unchanged.");
          else sourceMessage("Editor unchanged. Open the source again if you want to replace the current code.");
        };
        instance.onerror = event => { event.preventDefault(); fail(); };
        instance.onmessageerror = fail;
        instance.postMessage({type:"read-source",requestId:token,file,index,name:entry.name});
      } catch { fail(); }
    }, 0);
  });
  $("archive-back-to-list").addEventListener("click", () => {
    hideIR();
    selectedView?.focus({preventScroll:true});
    selectedView?.scrollIntoView({block:"nearest"});
  });
  $("archive-copy-ir").addEventListener("click", async () => {
    const text = $("archive-ir-output").textContent || "";
    const status = $("archive-copy-status");
    const entry = selectedEntry, token = readToken;
    if (!text || !entry || clipboardBusy) return;
    clipboardBusy = true;
    updateExportControls();
    try {
      await writeClipboardText(text);
      if (selectedEntry!==entry || token!==readToken || $("archive-ir-output").textContent !== text) return;
      status.textContent = "Copied IR.";
    } catch (error) {
      if (selectedEntry!==entry || token!==readToken || $("archive-ir-output").textContent !== text) return;
      status.textContent = clipboardFailure(error, "Clipboard access denied. Select and copy the JSON manually.");
    } finally { clipboardBusy = false; updateExportControls(); }
    status.hidden = false;
  });
  // The native toggle event runs in a later task. Populate before the next
  // paint, without replacing an already opened priority entry or its list.
  new MutationObserver(() => {
    if (!detail.open || (!list.hasChildNodes() && $("archive-ir-detail").hidden)) renderPage();
  }).observe(detail, {attributes:true, attributeFilter:["open"]});
  for (const control of [filter,search]) {
    control.addEventListener(control === filter ? "change" : "input", () => { page = 0; renderPage(); });
  }
  $("archive-view-installation").addEventListener("click", () => {
    filter.value = "installation"; search.value = ""; page = 0;
    detail.open = true; renderPage();
    detail.scrollIntoView({block:"start"}); filter.focus({preventScroll:true});
  });
  $("archive-view-review").addEventListener("click", () => {
    filter.value = "review"; search.value = ""; page = 0;
    detail.open = true; renderPage();
    detail.scrollIntoView({block:"start"});
    filter.focus({preventScroll:true});
  });
  let messageVersion = 0;
  function reportMessage(text: string, reveal = true) {
    reportStatus.textContent = text;
    reportStatus.hidden = false;
    if (reveal && !document.hidden && !document.querySelector("dialog[open]")) {
      reportStatus.scrollIntoView({block:"nearest",behavior:"instant"});
    }
    return ++messageVersion;
  }
  function readyForAgentExport(action: "copy" | "download"): boolean {
    if (!canExport()) return false;
    if (permitted("ai")) return true;
    // The dialog can only grant permission. Do not retain or replay an
    // export, even if the user accepts. Replace any previous success now.
    const message = reportMessage(action === "copy"
      ? "No agent copy made. Your clipboard may still contain private paths. After enabling AI, select Copy path-free agent summary again."
      : "No agent download started. After enabling AI, select Download agent JSON again. Detailed JSON may include private paths.");
    const width = window.innerWidth;
    $("enable-ai").click();
    // Rotation may have moved the underlying controls while the dialog
    // owned focus. Restore only this receipt, never an old export action.
    document.getElementById("permission-dialog")?.addEventListener("close", () => {
      const rotatedWidth = window.innerWidth;
      if (width === rotatedWidth) return;
      const current = () => message === messageVersion && !reportStatus.hidden && canExport()
        && !document.hidden && !document.querySelector("dialog[open]");
      if (!current()) return;
      reportStatus.scrollIntoView({block:"end",behavior:"instant"});

      // WebKit and Firefox can reflow the receipt out of view on rotating
      // back. Keep it anchored for that turn only, until the reader moves on.
      const turn = new AbortController();
      const stop = () => turn.abort();
      for (const event of ["pointerdown","keydown","wheel","touchstart","pagehide"]) {
        window.addEventListener(event,stop,{signal:turn.signal,passive:true,capture:true});
      }
      window.addEventListener("scroll",()=>{
        if (window.innerWidth !== rotatedWidth) return;
        const box = reportStatus.getBoundingClientRect();
        if (box.bottom <= 0 || box.top >= window.innerHeight) stop();
      },{signal:turn.signal,passive:true});
      window.addEventListener("resize",()=>{
        if (window.innerWidth === rotatedWidth) return;
        stop();
        if (current()) reportStatus.scrollIntoView({block:"nearest",behavior:"instant"});
      },{signal:turn.signal});
    }, {once:true});
    return false;
  }
  function agentJson():string {
    return projectAgentSummary(entries,directories,panel.dataset.scan||"unknown",signalLabels,expandedArchives,analysisIdentity||undefined,integrity.result());
  }
  function detailedJson():string {
    return projectReport(archiveName,entries,directories,panel.dataset.scan||"unknown",expandedArchives,analysisIdentity||undefined,integrity.result());
  }
  // Serialize clipboard writes from this archive panel. Changing the report
  // cannot cancel a platform clipboard operation already in flight; its old
  // identity still lets users reject the stale reference. Never show success
  // for a different snapshot or overwrite a newer copy from this panel.
  async function copyReport(json:string,success:string,failed:string):Promise<void> {
    if (!canExport() || clipboardBusy) return;
    const token = revision, identity = analysisIdentity;
    clipboardBusy = true;
    updateExportControls();
    const message = reportMessage("Copy in progress. Wait for confirmation before pasting.");
    // Finishing a slow write must not pull the user back to an old position.
    const scrollY = window.scrollY;
    const stayed = () => Math.abs(window.scrollY-scrollY) < 1;
    try {
      await writeClipboardText(json);
      // A newer download or permission prompt owns the status now.
      if (message !== messageVersion) return;
      if(token===revision && identity===analysisIdentity) reportMessage(success,stayed());
      else if(canExport()) reportMessage("An earlier copy finished after the report changed. Copy the current report again.",false);
    } catch (error) {
      if(message===messageVersion && token===revision && identity===analysisIdentity) reportMessage(clipboardFailure(error, failed),stayed());
    } finally {
      clipboardBusy = false;
      updateExportControls();
    }
  }
  $("archive-copy-agent").addEventListener("click",()=>{
    if (!readyForAgentExport("copy")) return;
    void copyReport(agentJson(),"Path-free agent summary copied. Match analysis ID and revision before using entry numbers.","Clipboard unavailable. Use Download agent JSON instead.");
  });
  function downloadJson(json:string, filename:string):void {
    const url=URL.createObjectURL(new Blob([json+"\n"],{type:"application/json"}));
    const link=document.createElement("a");
    link.href=url;link.download=filename;
    document.body.append(link);link.click();link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  $("archive-download-agent").addEventListener("click",()=>{
    if (!readyForAgentExport("download")) return;
    downloadJson(agentJson(),"sentinel-ir-zip-agent-summary.json");
    reportMessage("Path-free agent summary download requested.");
  });
  $("archive-copy-report").addEventListener("click", () => {
    if(!canExport())return;
    void copyReport(detailedJson(),"Project report copied. Review private file paths and checksum values before sharing.","Clipboard unavailable. Use Download report JSON instead.");
  });
  $("archive-download-report").addEventListener("click", () => {
    if(!canExport())return;
    downloadJson(detailedJson(),"sentinel-ir-zip-report.json");
    reportMessage("Project report download requested. No raw source or evidence included.");
  });
  $("archive-report-lookup-form").addEventListener("submit",event=>{
    event.preventDefault();
    if(!canExport()) return;
    const resolved = resolveReportEntry(reportReference.value,analysisIdentity,entries.length);
    if ("error" in resolved) {
      lookupMessage(resolved.error==="stale" ? "This reference belongs to a different analysis or revision. Use the current report."
        : resolved.error==="missing" ? "Entry number does not exist in this report." : "Enter analysisId/revision/#entry exactly as shown in the report.");
      return;
    }
    filter.value="all"; search.value="#"+resolved.entry; page=0;
    detail.open=true; renderPage();
    lookupMessage("Analysis and revision match. Showing entry #"+resolved.entry+" in the current inventory.");
    const target=list.querySelector<HTMLButtonElement>(".archive-view-ir");
    if (target) showFile(entries[resolved.entry-1],target);
    else detail.scrollIntoView({block:"start"});
  });
  previous.addEventListener("click", () => { page--; renderPage(); focusArchivePage(list); });
  next.addEventListener("click", () => { page++; renderPage(); focusArchivePage(list); });
  function snapshot() {
    const c = counts();
    const { candidates, inspected, complete, incomplete, textChecked, failed } = c;
    return { state: panel.dataset.state, scan: panel.dataset.scan, total: entries.length,
      candidates, inspected, complete, incomplete, textChecked, failed, remaining: remainingChecks(c) };
  }
  return { openArchive, snapshot };
}
