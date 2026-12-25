type ScanResult = { status: "Complete" | "Incomplete" | "Failed" | "Skipped"; detail: string; risk?: string; compact?: string };
type Entry = { name: string; size: number | null; status: string; result?: ScanResult };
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

export function setupArchiveInventory(baseUrl: string, reportChanged: (unsaved: boolean) => void):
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
  let entries: Entry[] = [];
  let page = 0, directories = 0;
  let worker: Worker | null = null;
  let timer: number | undefined;
  let revision = 0;
  let selectedFile: File | null = null;
  let archiveName = "";
  let selectedView: HTMLButtonElement | null = null;

  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }

  function hideIR(): void {
    $("archive-ir-detail").hidden = true;
    $("archive-list-panel").hidden = false;
    $("archive-copy-status").hidden = true;
    $("archive-copy-status").textContent = "";
    $("archive-ir-title").textContent = "";
    $("archive-ir-output").textContent = "";
  }

  function reset(): void {
    revision++;
    stop();
    entries = [];
    selectedFile = null;
    page = 0;
    directories = 0;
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

  function counts() {
    const candidates = entries.filter(entry => entry.status === "Candidate").length;
    const complete = entries.filter(entry => entry.result?.status === "Complete").length;
    const incomplete = entries.filter(entry => entry.result?.status === "Incomplete").length;
    const failed = entries.filter(entry => entry.result?.status === "Failed").length;
    const skipped = entries.filter(entry => entry.result?.status === "Skipped").length;
    const processed = complete + incomplete + failed + skipped;
    return {candidates, complete, incomplete, failed, skipped, processed};
  }

  function renderSummary(): void {
    const c = counts();
    const analyzed = c.complete + c.incomplete;
    const headline = document.createElement("strong");
    headline.textContent = c.candidates + "/" + entries.length + " files are analysis candidates"
      + (entries.length ? " (" + coverage(c.candidates, entries.length) + ")" : "");
    const hint = document.createElement("p");
    hint.textContent = (analyzed ? analyzed + "/" + entries.length : "0") + " files analyzed"
      + (entries.length ? " (" + coverage(analyzed, entries.length) + ")" : "")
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
  }

  function renderPage(): void {
    hideIR();
    selectedView = null;
    list.replaceChildren();
    const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    for (const entry of entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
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
      if (entry.result?.compact) {
        const view = document.createElement("button");
        view.type = "button";
        view.className = "button button-quiet archive-view-ir";
        view.textContent = "View IR";
        view.addEventListener("click", () => {
          $("archive-ir-title").textContent = entry.name;
          $("archive-ir-output").textContent = JSON.stringify(JSON.parse(entry.result!.compact!), null, 2);
          selectedView = view;
          $("archive-list-panel").hidden = true;
          $("archive-copy-status").hidden = true;
          $("archive-ir-detail").hidden = false;
          $("archive-ir-title").focus({preventScroll: true});
          $("archive-ir-detail").scrollIntoView({block: "start"});
        });
        row.append(view);
      }
      list.append(row);
    }
    pageLabel.textContent = "Page " + (page + 1) + " of " + pages;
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
          entry.result = {status: message.status, detail: message.detail, risk: message.risk, compact: message.compact};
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
  detail.addEventListener("toggle", () => { if (detail.open) renderPage(); });
  previous.addEventListener("click", () => { page--; renderPage(); });
  next.addEventListener("click", () => { page++; renderPage(); });
  return openArchive;
}
