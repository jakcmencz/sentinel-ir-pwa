import { focusArchivePage } from "./archivePage";
import { isReloadRequired, RELOAD_REQUIRED_EVENT, RELOAD_REQUIRED_MESSAGE } from "./buildBoundary";
import { isZipFile } from "./archiveInventory";

type Status = "Added" | "Removed" | "Changed" | "Same bytes" | "Unknown";
type Member = { name: string; size: number | null };
type Row = { before: Member[]; after: Member[]; status: Status; reason?: string; diff?: {sign: "-" | "+"; number: number; text: string}[] };
type Reply = {type: "comparison-start"; total: number} | {type: "comparison-progress"; completed: number; total: number}
  | {type: "comparison-done"; rows: Row[]; roots: string[] | null; relative: boolean; beforeFolders: number; afterFolders: number} | {type: "comparison-error"; message: string};

const MAX_ZIP_BYTES = 16 * 1024 * 1024;
const PAGE_SIZE = 25;
const TIMEOUT_MS = 120_000;
const statuses: readonly Status[] = ["Changed", "Added", "Removed", "Unknown", "Same bytes"];
const displayFileName = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, "\uFFFD").slice(0, 512);

export function setupArchiveComparison(verifyReadyAfterFailure: () => void, reportChanged: (unsaved: boolean) => void): void {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $("compare-panel");
  const older = $<HTMLInputElement>("compare-before");
  const newer = $<HTMLInputElement>("compare-after");
  const compare = $<HTMLButtonElement>("compare-start");
  const swap = $<HTMLButtonElement>("compare-swap");
  const roots = $<HTMLButtonElement>("compare-roots");
  const all = $<HTMLButtonElement>("compare-all");
  let relative = false;
  const cancel = $<HTMLButtonElement>("compare-cancel");
  const clear = $<HTMLButtonElement>("compare-clear");
  const progress = $<HTMLProgressElement>("compare-progress");
  const detail = $<HTMLDetailsElement>("compare-results");
  const message = $("compare-status");
  const summary = $("compare-summary");
  const list = $("compare-list");
  const filter = $<HTMLSelectElement>("compare-filter");
  const search = $<HTMLInputElement>("compare-search");
  const prev = $<HTMLButtonElement>("compare-prev");
  const next = $<HTMLButtonElement>("compare-next");
  let files: [File | null, File | null] = [null, null];
  let rows: Row[] = [];
  let page = 0;
  let worker: Worker | null = null;
  let timer: number | undefined;
  // Another local archive operation takes precedence over a comparison. The
  // synchronous event stops our worker before that operation starts; observing
  // state also keeps the button disabled while an operation is in progress.
  const scanPanel = $("archive-panel");
  const archiveBusy = () => scanPanel.dataset.state === "running" || scanPanel.dataset.scan === "running" ||
    scanPanel.dataset.preview === "running" || document.getElementById("archive-integrity")?.dataset.verification === "running";
  function updateButton(): void {
    const busy = archiveBusy();
    older.disabled = newer.disabled = !!worker && !summary.hidden;
    compare.disabled = isReloadRequired() || !!worker || !files[0] || !files[1] || busy;
    swap.disabled = !!worker || isReloadRequired() || !files[0] || !files[1];
    roots.disabled = compare.disabled;
    $("compare-busy-note").hidden = !busy || !files[0] || !files[1];
  }
  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = null;
    cancel.hidden = true;
    progress.hidden = true;
    updateButton();
  }
  function discard(): void {
    relative = false;
    rows = [];
    page = 0;
    filter.value = "review";
    search.value = "";
    roots.hidden = true;
    summary.replaceChildren();
    summary.hidden = true;
    detail.open = false;
    detail.hidden = true;
    list.replaceChildren();
  }
  function render(): void {
    const query = search.value.toLowerCase();
    const matching = rows.filter(row => [...row.before, ...row.after].some(member => member.name.toLowerCase().includes(query)));
    const visible = matching.filter(row => (filter.value === "all" || (filter.value === "review" ? row.status !== "Same bytes" : row.status === filter.value)));
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    const fragment = document.createDocumentFragment();
    for (const row of visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const li = document.createElement("li");
      const heading = document.createElement("strong");
      heading.className = "archive-name";
      heading.textContent = row.status;
      li.append(heading);
      // Do not turn ZIP filenames into HTML, hyperlinks or agent instructions.
      // Large alias groups keep the list manageable without hiding their count.
      for (const [label, members] of [["Before", row.before], ["After", row.after]] as const) {
        if (!members.length) continue;
        const line = document.createElement("span");
        line.className = "archive-entry-meta";
        const displayed = query ? [...members].sort((a,b) => Number(b.name.toLowerCase().includes(query)) - Number(a.name.toLowerCase().includes(query))) : members;
        line.textContent = label + ": " + displayed.slice(0, 4).map(member => member.name + (member.size === null ? "" : " (" + member.size + " B)")).join(" · ")
          + (members.length > 4 ? " · +" + (members.length - 4) + " more aliased entries" : "");
        li.append(line);
      }
      if (row.reason) {
        const warning = document.createElement("span");
        warning.className = "archive-entry-meta";
        warning.textContent = row.reason;
        li.append(warning);
      }
      if (row.diff) {
        const preview = document.createElement("details");
        preview.className = "compare-diff";
        const title = document.createElement("summary");
        title.textContent = "Changed lines (− older / + newer)";
        preview.append(title);
        for (const change of row.diff) {
          const line = document.createElement("code");
          line.className = change.sign === "+" ? "added" : "removed";
          line.textContent = change.sign + " " + change.number + "  " + change.text;
          preview.append(line);
        }
        li.append(preview);
      } else if (row.status === "Changed") {
        const note = document.createElement("span");
        note.className = "archive-entry-meta";
        note.textContent = "No line preview (binary, unsupported text or preview limit).";
        li.append(note);
      }
      fragment.append(li);
    }
    list.replaceChildren(fragment);
    $("compare-page").textContent = `${visible.length} path groups · Page ${page + 1} of ${pages}`;
    prev.disabled = page === 0;
    next.disabled = page + 1 >= pages;
    const hidden = matching.length - visible.length;
    all.hidden = !hidden || (!query && !!visible.length);
    $("compare-empty").hidden = !!visible.length && all.hidden;
    $("compare-empty").textContent = !all.hidden
      ? hidden + " matching path group(s) hidden by the filter." : "No matching path groups.";
  }
  function selected(index: 0 | 1, input: HTMLInputElement): void {
    const candidate = input.files?.[0];
    // Reset so the same ZIP can be selected again. A canceled chooser is not
    // a new file selection and must not silently erase the current pair.
    input.value = "";
    if (!candidate) return;
    if (isReloadRequired()) return;
    const zip = isZipFile(candidate);
    const reject = (reason: string) => {
      const side = index === 0 ? "Older" : "Newer";
      const retained = !summary.hidden && files[0] && files[1]
        ? ` Results still compare “${displayFileName(files[0].name)}” with “${displayFileName(files[1].name)}”.`
        : " Current selection unchanged.";
      message.textContent = `${side} file rejected. ${reason}${retained}`;
      if (!files[0] && !files[1]) panel.dataset.comparison = "error";
    };
    if (!zip || candidate.size > MAX_ZIP_BYTES) {
      reject(!zip ? "Choose a ZIP archive." : "Each ZIP must be at most 16 MiB.");
      return;
    }
    stop();
    if (summary.hidden) { accept(index, candidate); return; }
    // Keep the entire old view until the replacement directory is readable.
    if (archiveBusy()) { reject("Wait for the other ZIP operation."); return; }
    const fail = (reason: string) => {
      stop();
      reject("“" + displayFileName(candidate.name) + "” " + reason);
    };
    try {
      const instance = createWorker();
      worker = instance;
      updateButton();
      message.textContent = "Checking replacement ZIP locally… Previous results still shown.";
      instance.onmessage = ({ data }) => {
        if (worker !== instance) return;
        if (data.type !== "valid") { fail(data.reason || "Cannot read this ZIP."); return; }
        stop();
        accept(index, candidate);
      };
      instance.onerror = instance.onmessageerror = () => { if (worker === instance) fail("Cannot check ZIP."); };
      timer = window.setTimeout(() => { if (worker === instance) fail("Check timed out."); }, TIMEOUT_MS);
      instance.postMessage({ type: "validate", file: candidate });
    } catch { fail("Cannot start ZIP check."); }
  }
  function accept(index: 0 | 1, candidate: File): void {
    discard();
    files[index] = candidate;
    const name = $(index === 0 ? "compare-before-name" : "compare-after-name");
    name.textContent = displayFileName(candidate.name) || "Selected ZIP";
    message.textContent = files[0] && files[1] ? "Ready to compare locally." : "Choose both ZIPs to compare.";
    panel.dataset.comparison = "idle";
    updateButton();
    clear.disabled = !files[0] && !files[1];
    reportChanged(!!(files[0] || files[1]));
  }
  function createWorker(): Worker {
    return new Worker(new URL("./archive-compare-worker.js", import.meta.url), {type: "module", name: "sentinel-ir-zip-comparison"});
  }
  function failed(reason: string): void {
    stop();
    discard();
    panel.dataset.comparison = "error";
    message.textContent = reason;
    verifyReadyAfterFailure();
  }
  function stopForArchive(): void {
    if (!worker) return;
    if (!summary.hidden) {
      stop();
      message.textContent = "Replacement stopped for another ZIP operation. Previous results retained.";
      return;
    }
    stop(); discard();
    panel.dataset.comparison = "idle";
    message.textContent = "Comparison stopped for another ZIP operation. Compare again when it finishes.";
  }
  document.addEventListener("sentinel-archive-operation", stopForArchive);
  document.addEventListener(RELOAD_REQUIRED_EVENT, () => {
    if (worker) { stop(); if (summary.hidden) panel.dataset.comparison = "idle"; }
    message.textContent = RELOAD_REQUIRED_MESSAGE;
    updateButton();
  });
  new MutationObserver(() => {
    if (archiveBusy()) stopForArchive();
    updateButton();
  }).observe(scanPanel, {attributes: true, subtree: true, attributeFilter: ["data-state", "data-scan", "data-preview", "data-verification"]});
  older.addEventListener("change", () => selected(0, older));
  newer.addEventListener("change", () => selected(1, newer));
  all.addEventListener("click", () => {
    filter.value = "all";
    page = 0;
    render();
    focusArchivePage(list);
  });
  roots.addEventListener("click", () => {
    if (compare.disabled) return;
    relative = !relative;
    compare.click();
    (compare.disabled ? cancel : compare).focus();
  });
  swap.addEventListener("click", () => {
    if (!files[0] || !files[1] || worker) return;
    const rerun = !summary.hidden && !archiveBusy();
    const previousMode = relative;
    files = [files[1], files[0]];
    const before = $("compare-before-name"), after = $("compare-after-name");
    [before.textContent, after.textContent] = [after.textContent, before.textContent];
    discard();
    panel.dataset.comparison = "idle";
    message.textContent = "ZIPs swapped. Ready to compare locally.";
    if (rerun) { relative = previousMode; compare.click(); }
  });
  clear.addEventListener("click", () => {
    files = [null, null];
    stop(); discard();
    reportChanged(false);
    clear.disabled = true;
    older.value = newer.value = "";
    $("compare-before-name").textContent = $("compare-after-name").textContent = "No file selected";
    panel.dataset.comparison = "idle";
    message.textContent = "Choose both ZIPs to compare.";
  });
  cancel.addEventListener("click", () => {
    stop(); discard();
    panel.dataset.comparison = "idle";
    message.textContent = "Comparison canceled. Selected ZIPs are unchanged; no partial result is shown.";
    (compare.disabled ? cancel : compare).focus();
  });
  compare.addEventListener("click", () => {
    if (isReloadRequired() || worker || !files[0] || !files[1] || archiveBusy()) return;
    reportChanged(true);
    const inside = relative;
    discard();
    compare.disabled = swap.disabled = true;
    cancel.hidden = false;
    progress.hidden = false;
    progress.removeAttribute("value");
    message.textContent = "Reading both ZIP directories locally…";
    panel.dataset.comparison = "running";
    let instance: Worker;
    try {
      instance = createWorker();
      worker = instance;
    } catch { failed("Could not start ZIP comparison. No result is available."); return; }
    instance.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (worker !== instance) return;
      if (data.type === "comparison-start") {
        progress.max = Math.max(1, data.total);
        progress.value = 0;
        message.textContent = "Checking actual entry bytes…";
      } else if (data.type === "comparison-progress") {
        progress.value = data.completed;
        message.textContent = `${data.completed}/${data.total} path groups processed locally.`;
      } else if (data.type === "comparison-done") {
        stop();
        rows = data.rows.sort((a,b) => statuses.indexOf(a.status) - statuses.indexOf(b.status));
        panel.dataset.comparison = "complete";
        reportChanged(true);
        const counts = Object.fromEntries(statuses.map(status => [status, rows.filter(row => row.status === status).length]));
        const heading = document.createElement("strong");
        heading.textContent = `${counts.Changed} changed · ${counts.Added} added · ${counts.Removed} removed`;
        const coverage = document.createElement("p");
        coverage.textContent = `${counts["Same bytes"]} same bytes · ${counts.Unknown} unknown · ${rows.length - counts.Unknown}/${rows.length} path groups verified`;
        const folders = document.createElement("p");
        folders.textContent = `${data.beforeFolders} before / ${data.afterFolders} after directory markers excluded. Same bytes does not mean same permissions, safety or publisher.`;
        summary.append(heading, coverage, folders);
        relative = data.relative;
        if (data.roots) {
          const note = document.createElement("p");
          note.textContent = (relative ? "Comparing inside " : "Different top folders included in paths: ") +
            data.roots.join(" and ") + (relative ? ". Original paths shown below." : ". Compare inside to ignore these folder names.");
          summary.append(note);
          roots.hidden = false;
          roots.textContent = relative ? "Compare full paths" : "Compare inside folders";
        }
        summary.hidden = false;
        detail.hidden = false;
        message.textContent = counts.Unknown ? "Comparison finished with unknown entries. Review limits and file details." : "Comparison finished. Results are local and separate from the analysis report.";
        render();
      } else if (data.type === "comparison-error") failed(data.message);
    };
    instance.onerror = event => { event.preventDefault(); if (worker === instance) failed("ZIP comparison worker failed. No result is available."); };
    instance.onmessageerror = () => { if (worker === instance) failed("Could not read the comparison result."); };
    timer = window.setTimeout(() => { if (worker === instance) failed("ZIP comparison timed out. No partial result is shown."); }, TIMEOUT_MS);
    try { instance.postMessage({ type: "compare", before: files[0], after: files[1], relative: inside }); }
    catch { failed("Could not read the selected ZIPs."); }
  });
  filter.addEventListener("change", () => { page = 0; render(); });
  search.addEventListener("input", () => { page = 0; render(); });
  prev.addEventListener("click", () => { page = Math.max(0, page - 1); render(); focusArchivePage(list); });
  next.addEventListener("click", () => { page++; render(); focusArchivePage(list); });
}
