import { archiveCounts, needsReview, notAnalyzed, projectReport, reviewLabel, reviewPriority } from "./archiveReport";
import type { ArchiveEntry as Entry, ScanResult } from "./archiveReport";
type InventoryReply = { type: "inventory"; files: Entry[]; directories: number } | { type: "error"; message: string };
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
const INVENTORY_TIMEOUT_MS = 20_000;
const BATCH_TIMEOUT_MS = 120_000;

// Never round partial coverage up to 100%, even with 999/1,000 files.
function coverage(count: number, total: number): string {
  const percent = total ? count * 100 / total : 0;
  return percent > 0 && percent < 1 ? "<1%" : Math.floor(percent) + "%";
}

export function setupArchiveInventory(baseUrl: string, reportChanged: (unsaved: boolean) => void,
  signalLabels: Readonly<Record<string, string>>, editorRevision: () => number,
  openEditor: (name: string, source: string, expectedRevision: number) => boolean):
  (file: File, navigate?: boolean) => void {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $("archive-panel");
  const input = $<HTMLInputElement>("archive-input");
  const clear = $<HTMLButtonElement>("archive-clear");
  const analyze = $<HTMLButtonElement>("archive-analyze");
  const progress = $<HTMLProgressElement>("archive-progress");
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
  let page = 0, directories = 0;
  let worker: Worker | null = null;
  let timer: number | undefined;
  let revision = 0;
  let selectedFile: File | null = null;
  let archiveName = "";
  let selectedView: HTMLButtonElement | null = null;
  let selectedEntry: Entry | null = null;
  let readWorker: Worker | null = null;
  let readTimer: number | undefined;
  let readToken = 0;
  const openSource = $<HTMLButtonElement>("archive-open-source");
  const sourceStatus = $("archive-source-status");

  function stopRead(): void {
    readToken++;
    window.clearTimeout(readTimer);
    readWorker?.terminate();
    readWorker = null;
    openSource.disabled = false;
  }
  function sourceMessage(text: string): void {
    sourceStatus.textContent = text;
    sourceStatus.hidden = false;
  }

  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }

  function hideIR(): void {
    stopRead();
    selectedEntry = null;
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
    stop();
    entries = [];
    selectedFile = null;
    page = 0;
    directories = 0;
    filter.value = "all";
    search.value = "";
    review.hidden = true;
    reviewList.replaceChildren();
    $("archive-report-status").hidden = true;
    detail.open = false;
    detail.hidden = true;
    summary.hidden = true;
    summary.replaceChildren();
    list.replaceChildren();
    pageLabel.textContent = "";
    clear.hidden = true;
    analyze.hidden = true;
    analyze.disabled = false;
    analyze.textContent = "Analyze candidates";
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

  function counts() { return archiveCounts(entries); }

  function showFile(entry: Entry, trigger: HTMLButtonElement): void {
    const r = entry.result;
    if (!r) return;
    stopRead();
    selectedEntry = entry;
    sourceStatus.hidden = true;
    sourceStatus.textContent = "";
    openSource.hidden = r.status !== "Complete" && r.status !== "Incomplete";
    detail.open = true;
    $("archive-ir-title").textContent = entry.name;
    const signalText = r.signalCount === undefined ? "" : " · " + r.signalCount + " signals reported";
    $("archive-file-result").dataset.priority = String(reviewPriority(entry));
    $("archive-file-result").textContent = reviewLabel(entry) + signalText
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
    const c = counts();
    if (scan !== "finished" && scan !== "partial") {
      review.hidden = true;
      $("archive-report-status").hidden = true;
      return;
    }
    review.hidden = false;
    const prioritized = entries.filter(needsReview).sort((a,b) => reviewPriority(a)-reviewPriority(b));
    $("archive-review-count").textContent = prioritized.length + " files to review";
    $("archive-review-note").textContent = prioritized.length
      ? "Start here: highest reported risks, then incomplete or failed files. Open a file for rule locations and IR."
      : "No review-priority findings in processed files. Unanalyzed files and zero signals do not prove safety.";
    reviewList.replaceChildren();
    for (const entry of prioritized.slice(0,3)) {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button-quiet archive-priority-item";
      button.dataset.priority = String(reviewPriority(entry));
      const name = document.createElement("strong");
      name.textContent = entry.name;
      const meta = document.createElement("span");
      meta.textContent = reviewLabel(entry) + (entry.result?.signalCount !== undefined ? " · " + entry.result.signalCount + " signals" : "");
      button.append(name,meta);
      button.addEventListener("click", () => showFile(entry,button));
      row.append(button);
      reviewList.append(row);
    }
    ($("archive-view-review") as HTMLButtonElement).disabled = !prioritized.length;
    // Allow exporting an interrupted report with processed coverage including
    // pending entries. A canceled report with zero attempts has no findings.
    ($("archive-copy-report") as HTMLButtonElement).disabled = c.processed === 0;
    ($("archive-download-report") as HTMLButtonElement).disabled = c.processed === 0;
  }

  function filteredEntries(): Entry[] {
    const q = search.value.trim().toLowerCase();
    const matches = entries.filter(entry => (!q || entry.name.toLowerCase().includes(q))
      && (filter.value === "review" ? needsReview(entry)
        : filter.value === "not-analyzed" ? notAnalyzed(entry)
        : filter.value === "analyzed" ? !notAnalyzed(entry) : true));
    return filter.value === "review" ? matches.sort((a,b) => reviewPriority(a)-reviewPriority(b)) : matches;
  }

  function renderSummary(): void {
    const c = counts();
    const analyzed = c.complete + c.incomplete;
    const headline = document.createElement("strong");
    const candidateText = c.candidates + "/" + entries.length + " files are analysis candidates"
      + (entries.length ? " (" + coverage(c.candidates, entries.length) + ")" : "");
    const analyzedText = (analyzed ? analyzed + "/" + entries.length : "0") + " files analyzed"
      + (entries.length ? " (" + coverage(analyzed, entries.length) + ")" : "");
    const inventoryOnly = panel.dataset.scan === "idle";
    // On a completed project the real coverage, not the initial estimate,
    // is the primary headline the user needs to act on.
    headline.textContent = inventoryOnly ? candidateText : analyzedText;
    const hint = document.createElement("p");
    hint.textContent = (inventoryOnly ? analyzedText : candidateText)
      + " · " + (entries.length - c.candidates) + " not eligible · " + directories + (directories === 1 ? " folder" : " folders");
    const result = document.createElement("p");
    result.textContent = c.complete + " complete · " + c.incomplete + " incomplete · " + c.failed + " failed · "
      + c.skipped + " skipped by budget · " + (c.candidates - c.processed) + " candidates not processed";
    const excluded = document.createElement("p");
    const reasons = new Map<string, number>();
    for (const entry of entries) {
      if (entry.status !== "Candidate") reasons.set(entry.status, (reasons.get(entry.status) || 0) + 1);
    }
    excluded.textContent = "Not eligible: " + Array.from(reasons, ([reason, count]) => count + " " + reason.toLowerCase()).join(" · ");
    excluded.hidden = reasons.size === 0;
    const risks = document.createElement("p");
    const completeRisks = entries.filter(entry => entry.result?.status === "Complete");
    const levels = ["critical", "high", "medium", "low", "unknown"];
    risks.textContent = "Risk levels (complete parses only): " + levels.map(level =>
      level + " " + completeRisks.filter(entry => (entry.result?.risk || "unknown") === level).length).join(" · ");
    risks.hidden = !c.complete;
    const caution = document.createElement("p");
    caution.textContent = panel.dataset.scan === "idle"
      ? "This is an inventory of declared ZIP metadata, not a security analysis. Entry contents have not been opened."
      : "Coverage is not a security verdict. Incomplete, skipped and failed files can contain risks. Results are not saved automatically.";
    summary.replaceChildren(headline, hint, result, excluded, risks, caution);
    summary.hidden = false;
    progress.max = Math.max(1, c.candidates);
    progress.value = c.processed;
    analyze.hidden = c.candidates === 0;
    analyze.disabled = panel.dataset.scan === "running";
    renderReview();
  }

  function renderPage(): void {
    hideIR();
    selectedView = null;
    list.replaceChildren();
    const shown = filteredEntries();
    const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    for (const entry of shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.className = "archive-name";
      name.textContent = entry.name;
      const meta = document.createElement("span");
      meta.className = "archive-entry-meta";
      meta.textContent = (entry.size === null ? "Unknown size" : entry.size.toLocaleString() + " B") + " · "
        + (entry.result ? entry.result.status + (entry.result.risk ? " · " + entry.result.risk : "")
           + (entry.result.detail ? " · " + entry.result.detail : "") : entry.status);
      row.append(name, meta);
      if (entry.result) {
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

  function showInventory(files: Entry[], folderCount: number): void {
    entries = files;
    directories = folderCount;
    detail.hidden = entries.length === 0;
    $("archive-detail-title").textContent = "View file inventory (" + entries.length + ")";
    state.textContent = !entries.length ? "No files in " + archiveName + "."
      : counts().candidates === 0
        ? "No supported source files in " + archiveName + ". Open file inventory to see why. JavaScript, TypeScript, TSX, Python and Rust only."
        : "Inventory complete: " + archiveName + ". Select Analyze candidates to inspect supported code.";
    clear.textContent = "Clear inventory";
    panel.dataset.state = "done";
    renderSummary();
    renderPage();
  }

  function confirmDiscard(): boolean {
    return !entries.some(entry => entry.result) || window.confirm("Discard the current ZIP analysis results? They are not saved automatically.");
  }

  function openArchive(file: File, navigate = false): void {
    if (!confirmDiscard()) { input.value = ""; return; }
    if (selectedFile) reportChanged(false);
    reset();
    if (navigate) $("archive-title").scrollIntoView({ block: "start" });
    if (!isZipFile(file)) { error("Choose a .zip file. RAR and other archives are not supported yet."); return; }
    if (file.size > ARCHIVE_MAX_BYTES) { error("ZIP exceeds the 16 MiB inventory limit. Create a smaller source-only ZIP (exclude dependencies and build output)."); return; }
    selectedFile = file;
    const token = revision;
    archiveName = file.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "\uFFFD").slice(0, 160);
    state.textContent = "Reading ZIP directory locally…";
    clear.hidden = false;
    clear.textContent = "Cancel inventory";
    panel.dataset.state = "running";
    try {
      const instance = worker = new Worker(new URL(baseUrl + "archive-worker.js", window.location.origin), { name: "sentinel-ir-archive" });
      timer = window.setTimeout(() => {
        if (token === revision) error("ZIP inventory timed out. Try a smaller archive.");
      }, INVENTORY_TIMEOUT_MS);
      instance.onmessage = (event: MessageEvent<InventoryReply>) => {
        if (token !== revision) return;
        stop();
        if (event.data.type === "inventory") showInventory(event.data.files, event.data.directories);
        else error(event.data.message);
      };
      instance.onerror = event => {
        event.preventDefault();
        if (token === revision) error("Could not start the ZIP inventory. Verify the offline cache and try again.");
      };
      instance.onmessageerror = () => {
        if (token === revision) error("Could not read the inventory response. Try again.");
      };
      instance.postMessage({ type: "inventory", file });
    } catch { error("Could not start the ZIP inventory. Verify the offline cache and try again."); }
  }

  function finishScan(message: string, interrupted = false): void {
    revision++;
    stop();
    const c = counts();
    panel.dataset.scan = interrupted || c.processed !== c.candidates ? "partial" : "finished";
    $("archive-detail-title").textContent = "View file results (" + entries.length + ")";
    state.textContent = !interrupted && c.complete + c.incomplete === 0
      ? "No source files were analyzed successfully. Review the failure or skip reasons in the file inventory."
      : message;
    clear.textContent = "Clear inventory";
    analyze.textContent = "Analyze again";
    reportChanged(c.processed > 0);
    renderSummary();
    renderPage();
  }

  function startScan(): void {
    if (!selectedFile || panel.dataset.state !== "done" || !counts().candidates || panel.dataset.scan === "running") return;
    if (!confirmDiscard()) return;
    revision++;
    stop();
    const token = revision;
    for (const entry of entries) delete entry.result;
    filter.value = "all";
    search.value = "";
    page = 0;
    panel.dataset.scan = "running";
    progress.hidden = false;
    clear.textContent = "Cancel analysis";
    state.textContent = "Analyzing ZIP locally…";
    reportChanged(true);
    // Keep details stable while the live summary changes; refresh on finish
    // or when the user explicitly opens/pages through the list.
    renderSummary();
    renderPage();
    try {
      const instance = worker = new Worker(new URL(baseUrl + "archive-analysis-worker.js", window.location.origin), { name: "sentinel-ir-archive-analysis" });
      timer = window.setTimeout(() => {
        if (token === revision) finishScan("Analysis timed out. Completed results are kept; remaining files were not analyzed.", true);
      }, BATCH_TIMEOUT_MS);
      instance.onmessage = (event: MessageEvent<BatchReply>) => {
        if (token !== revision || panel.dataset.scan !== "running") return;
        const message = event.data;
        if (message.type === "batch-start") {
          if (message.total !== entries.length || message.candidates !== counts().candidates)
            finishScan("ZIP inventory did not match the scan. Reopen the archive.", true);
        } else if (message.type === "batch-entry") {
          const entry = entries[message.index];
          if (!entry || entry.status !== "Candidate" || entry.result || !["Complete", "Incomplete", "Failed", "Skipped"].includes(message.status)) {
            finishScan("Unexpected analysis response. Completed results are kept.", true);
            return;
          }
          entry.result = {status: message.status, detail: message.detail, risk: message.risk, compact: message.compact,
            signals:message.signals, signalCount:message.signalCount, parseLocation:message.parseLocation};
          const c = counts();
          state.textContent = "Analyzing ZIP locally… " + c.processed + "/" + c.candidates + " candidates processed";
          reportChanged(true);
          renderSummary();
        } else if (message.type === "batch-done") {
          finishScan("ZIP analysis finished. Review coverage and per-file results.");
        } else if (message.type === "batch-error") {
          finishScan(message.message + " Completed results are kept.", true);
        }
      };
      instance.onerror = event => {
        event.preventDefault();
        if (token === revision) finishScan("ZIP analysis worker stopped. Completed results are kept.", true);
      };
      instance.onmessageerror = () => {
        if (token === revision) finishScan("Could not read an analysis response. Completed results are kept.", true);
      };
      instance.postMessage({ type: "analyze-archive", file: selectedFile });
    } catch { finishScan("Could not start ZIP analysis. Verify offline cache and retry.", true); }
  }

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) openArchive(file);
  });
  analyze.addEventListener("click", startScan);
  clear.addEventListener("click", () => {
    if (panel.dataset.scan === "running") { finishScan("ZIP analysis canceled. Completed results are kept.", true); return; }
    if (!confirmDiscard()) return;
    reportChanged(false);
    reset();
    state.textContent = "Choose a ZIP to list its files locally.";
  });
  openSource.addEventListener("click", () => {
    const entry = selectedEntry;
    const file = selectedFile;
    if (!entry || !file || !entry.result || !["Complete","Incomplete"].includes(entry.result.status) || readWorker) return;
    const index = entries.indexOf(entry);
    if (index < 0) return;
    const expectedEditorRevision = editorRevision();
    const token = ++readToken;
    openSource.disabled = true;
    sourceMessage("Reading this source file locally…");
    const fail = () => {
      if (token !== readToken) return;
      stopRead();
      sourceMessage("Could not read this source file safely. Your editor and ZIP report are unchanged.");
    };
    try {
      const instance = readWorker = new Worker(new URL(baseUrl + "archive-analysis-worker.js",window.location.origin),{name:"sentinel-ir-archive-source"});
      readTimer = window.setTimeout(fail, INVENTORY_TIMEOUT_MS);
      instance.onmessage = event => {
        if (token !== readToken || selectedEntry !== entry) return;
        const message = event.data;
        if (message?.type !== "source" || message.name !== entry.name || typeof message.source !== "string"
          || new TextEncoder().encode(message.source).length > 2 * 1024 * 1024) { fail(); return; }
        stopRead();
        if (openEditor(entry.name,message.source,expectedEditorRevision))
          sourceMessage("Opened in source editor. The ZIP report is unchanged.");
        else sourceMessage("Editor unchanged. Open the source again if you want to replace the current code.");
      };
      instance.onerror = event => { event.preventDefault(); fail(); };
      instance.onmessageerror = fail;
      instance.postMessage({type:"read-source",file,index,name:entry.name});
    } catch { fail(); }
  });
  $("archive-back-to-list").addEventListener("click", () => {
    hideIR();
    selectedView?.focus({preventScroll:true});
    selectedView?.scrollIntoView({block:"nearest"});
  });
  $("archive-copy-ir").addEventListener("click", async () => {
    const text = $("archive-ir-output").textContent || "";
    const status = $("archive-copy-status");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if ($("archive-ir-output").textContent !== text) return;
      status.textContent = "Copied IR.";
    } catch {
      if ($("archive-ir-output").textContent !== text) return;
      status.textContent = "Clipboard access denied. Select and copy the JSON manually.";
    }
    status.hidden = false;
  });
  detail.addEventListener("toggle", () => { if (!detail.open) hideIR(); else if ($("archive-ir-detail").hidden) renderPage(); });
  for (const control of [filter,search]) {
    control.addEventListener(control === filter ? "change" : "input", () => { page = 0; renderPage(); });
  }
  $("archive-view-review").addEventListener("click", () => {
    filter.value = "review"; search.value = ""; page = 0;
    detail.open = true; renderPage();
    detail.scrollIntoView({block:"start"});
    filter.focus({preventScroll:true});
  });
  const reportStatus = $("archive-report-status");
  function reportMessage(text: string) { reportStatus.textContent = text; reportStatus.hidden = false; }
  $("archive-copy-report").addEventListener("click", async () => {
    if (review.hidden || counts().processed === 0) return;
    const token = revision;
    const json = projectReport(archiveName,entries,directories,panel.dataset.scan || "unknown");
    try {
      await navigator.clipboard.writeText(json);
      if (token === revision) reportMessage("Project report copied. Review private file paths before sharing.");
    } catch { if (token === revision) reportMessage("Clipboard unavailable. Use Download report JSON instead."); }
  });
  $("archive-download-report").addEventListener("click", () => {
    if (review.hidden || counts().processed === 0) return;
    const json = projectReport(archiveName,entries,directories,panel.dataset.scan || "unknown");
    const url = URL.createObjectURL(new Blob([json+"\n"],{type:"application/json"}));
    const link = document.createElement("a");
    link.href = url; link.download = "sentinel-ir-zip-report.json";
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
    reportMessage("Project report download requested. No raw source or evidence included.");
  });
  previous.addEventListener("click", () => { page--; renderPage(); });
  next.addEventListener("click", () => { page++; renderPage(); });
  return openArchive;
}
