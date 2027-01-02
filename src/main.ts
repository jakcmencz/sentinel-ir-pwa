import { MAX_PARSER_REQUESTS } from "./parserLifetime";
import { workerReply } from "./modelCache";
import { LOCAL_MODEL_PROFILES, modelProfile } from "./localModelProfiles";
import { signalLabels } from "./signalLabels";
import { isReloadRequired, requireReload, RELOAD_REQUIRED_EVENT, RELOAD_REQUIRED_MESSAGE } from "./buildBoundary";
import "./style.css";
import "./assistant.css";
import "./permission.css";
import { permitted, requestPermission } from "./permission";
import { setupAssistant } from "./assistant";
import { writeClipboardText, clipboardFailure, ClipboardBusyError } from "./clipboard";
import { decodeSource } from "./sourceText.js";
import type { ParseError } from "sentinel-ir";
import { examples } from "./examples";
import { registerSW } from "virtual:pwa-register";
import { attemptServiceWorkerUpdate } from "./update.js";
import { setupLocalAi } from "./localAi";
import { setupArchiveInventory, isZipFile } from "./archiveInventory";
import { setupArchiveComparison } from "./archiveCompareUi";
import { OFFLINE_MCP_INSTALL_COMMAND, buildOfflineMcpConfig } from "./offlineMcp";

type RiskSignal = { signal: string; line: number; evidence?: string };
type CompactIr = {
  analysisStatus?: string;
  world?: { risk?: string };
  facts?: Record<string, unknown> & { parseError?: ParseError; calls?: Record<string, string[]> };
  forbidden?: string[];
};
type AnalysisResult = {
  full: { facts?: { riskSignals?: RiskSignal[] } };
  compact: CompactIr;
};
type WorkerReply = {
  type: string;
  id?: number;
  full?: AnalysisResult["full"];
  compact?: CompactIr;
  error?: string;
  version?: string;
};
type PendingRequest = {
  resolve: (value: AnalysisResult) => void;
  reject: (error: Error) => void;
  timeout: number;
};
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
// Leave ample room for slow mobile devices while preventing an endless spinner.
const ANALYSIS_TIMEOUT_MS = 120_000;
const MCP_SETUP_COMMAND = "npx -y sentinel-ir-mcp@stable-0.5 setup";
const BASE_URL = import.meta.env.BASE_URL;
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error("Missing UI element: " + id);
  return element as T;
};

const sourceArea = $("source") as HTMLTextAreaElement;
const languageSelect = $("language-select") as HTMLSelectElement;
const exampleSelect = $("example-select") as HTMLSelectElement;
const analyzeButton = $("analyze-button") as HTMLButtonElement;
const resultPanel = $("result-panel");
const resultsJump = $("view-results") as HTMLButtonElement;
const quickExamples = document.querySelectorAll<HTMLButtonElement>("[data-example]");
const errorMessage = $("error-message");
const pending = new Map<number, PendingRequest>();

let worker: Worker | null = null;
let sequence = 0;
let activeRun = 0;
let sourceRevision = 0;
let fileName: string | null = null;
let currentCompact: CompactIr | null = null;
let compactCopyRevision = 0;
let localAi: ReturnType<typeof setupLocalAi> | undefined;
let hasUserSource = false;
let hasUnsavedChanges = false;
let archiveUnsaved = false;
let comparisonUnsaved = false;
let configUnsaved = false;
let configRevision = 0;
let archiveRevision = 0;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let openArchive: ((file: File, navigate?: boolean) => void) | undefined;
let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | null = null;



function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function rejectPending(message: string): void {
  for (const request of pending.values()) {
    window.clearTimeout(request.timeout);
    request.reject(new Error(message));
  }
  pending.clear();
}

// Retire only a quiescent worker. A background transition must never
// cancel an analysis or change the editor, its result or the draft flag.
function releaseIdleEditor(): void {
  if (!worker || pending.size) return;
  const previous = worker;
  worker = null;
  previous.onmessage = previous.onerror = previous.onmessageerror = null;
  previous.terminate();
  document.documentElement.dataset.engine = "idle";
}
window.addEventListener("pagehide", releaseIdleEditor);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseIdleEditor();
});

function createWorker(): Worker {
  let replies = 0;
  const url = new URL(BASE_URL + "worker.js", window.location.origin);
  const instance = new Worker(url, { name: "sentinel-ir-analysis" });
  document.documentElement.dataset.engine = "loading";

  instance.onmessage = (event: MessageEvent<WorkerReply>) => {
    if (worker !== instance) return;
    const message = event.data;
    if (message.type === "worker-started" && message.version) {
      $("engine-version").textContent = "v" + message.version;
      return;
    }
    if (message.type === "engine-ready") {
      document.documentElement.dataset.engine = "ready";
      return;
    }
    if (message.type === "engine-error") {
      document.documentElement.dataset.engine = "error";
      const startupError = "The WebAssembly parser could not start: " + (message.error || "unknown error");
      instance.terminate();
      if (worker === instance) worker = null;
      if (pending.size > 0) rejectPending(startupError);
      else showError(startupError);
      return;
    }
    if (typeof message.id !== "number") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    window.clearTimeout(request.timeout);
    if (++replies >= MAX_PARSER_REQUESTS || document.hidden) releaseIdleEditor();
    if (message.type === "analysis-error") {
      request.reject(new Error(message.error || "Analysis failed."));
    } else if (message.full && message.compact) {
      request.resolve({ full: message.full, compact: message.compact });
    } else {
      request.reject(new Error("The analysis worker returned an incomplete response."));
    }
  };

  instance.onerror = event => {
    event.preventDefault();
    if (worker !== instance) return;
    document.documentElement.dataset.engine = "error";
    rejectPending(event.message || "The analysis worker stopped.");
    instance.terminate();
    if (worker === instance) worker = null;
    showError(event.message || "The analysis worker stopped.");
  };
  instance.onmessageerror = () => {
    if (worker !== instance) return;
    document.documentElement.dataset.engine = "error";
    instance.terminate();
    worker = null;
    rejectPending("The analysis worker returned an unreadable response. Try again.");
  };
  return instance;
}

function cancelPreviousAnalysis(): void {
  // A completed worker can keep its initialized WASM parser for the next run.
  // Replace it only when an analysis request is still in flight.
  if (!worker || pending.size === 0) return;
  worker.terminate();
  worker = null;
  document.documentElement.dataset.engine = "idle";
  rejectPending("Analysis was replaced by a newer request.");
}

function analyzeInWorker(source: string, language: string, target?: string): Promise<AnalysisResult> {
  const activeWorker = worker || (worker = createWorker());
  const id = ++sequence;
  const options: Record<string, string> = { language };
  if (target) options.target = target;

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      if (worker !== activeWorker || !pending.has(id)) return;
      activeWorker.terminate();
      worker = null;
      document.documentElement.dataset.engine = "error";
      rejectPending("Analysis timed out. Your source is unchanged. Try again or use a smaller file.");
    }, ANALYSIS_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timeout });
    try {
      activeWorker.postMessage({ type: "analyze", id, source, options });
    } catch (error) {
      activeWorker.terminate();
      worker = null;
      document.documentElement.dataset.engine = "error";
      rejectPending(error instanceof Error ? error.message : String(error));
    }
  });
}

function languageFromFileName(name: string | null): string | null {
  if (!name) return null;
  const extension = name.toLowerCase().match(/\.[^./\\]+$/)?.[0];
  const extensions: Record<string, string> = {
    ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
    ".ts": "typescript", ".mts": "typescript", ".cts": "typescript",
    ".tsx": "tsx", ".py": "python", ".pyi": "python", ".rs": "rust"
  };
  return extension ? extensions[extension] || null : null;
}

function detectLanguage(source: string): string {
  const trimmed = source.trim();
  const pythonImport = /^import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*\s*$/m;
  if (/^\s*(?:from\s+[\w.]+\s+import|def\s+\w+\s*\(|class\s+\w+\s*:|if\s+__name__\s*==)/m.test(source)
    || pythonImport.test(trimmed)) return "python";
  if (/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use\s+[\w:]+|(?:(?:async|unsafe|const)\s+)*fn\s+\w+\s*(?:<|\())/m.test(source)) return "rust";
  // An opening angle bracket alone is ambiguous: comparisons, TypeScript
  // assertions and generic parameters can all look like an opening JSX tag.
  // Prefer positive JSX evidence (closing/self-closing tags or fragments).
  if (/<\/(?:[A-Za-z][\w.:-]*)?\s*>/.test(source) || /<[A-Za-z][\w.:-]*(?:\s[^<>]*)?\s*\/>/.test(source)) return "tsx";
  if (/(?:^|[=(:,;]|\breturn\b)\s*<[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\s*>/m.test(source)
    || /\bfunction\s+[\w$]+\s*<[^<>]+>\s*\(/.test(source)) return "typescript";
  if (/\b(?:interface|type)\s+\w+\s*(?:=|{)|:\s*(?:string|number|boolean|unknown|any|void|Promise|Record)\b/.test(source)) return "typescript";
  return "javascript";
}

function chooseLanguage(): string {
  if (languageSelect.value !== "auto") return languageSelect.value;
  return languageFromFileName(fileName) || detectLanguage(sourceArea.value);
}

function sourceByteLength(source = sourceArea.value): number {
  return new TextEncoder().encode(source).length;
}

function updateSourceMeta(): void {
  const source = sourceArea.value;
  const lineCount = source.length ? source.split("\n").length : 0;
  const bytes = sourceByteLength(source);
  const tooLarge = bytes > MAX_FILE_BYTES;
  $("source-count").textContent = sourceStats(lineCount, bytes);
  $("editor-language").textContent = chooseLanguage().toUpperCase();

  const limitWarning = $("source-limit-warning");
  limitWarning.hidden = !tooLarge;
  limitWarning.textContent = tooLarge
    ? "This source is " + bytes.toLocaleString() + " bytes. The analysis limit is 2 MiB. Shorten the source before analyzing."
    : "";

  const blank = !source.trim();
  if (!analyzeButton.classList.contains("is-busy")) {
    analyzeButton.disabled = tooLarge || blank || isReloadRequired();
  }

  // Keep the mobile shortcut in place so the editor never shifts under a finger.
  if (resultPanel.dataset.state !== "done") {
    resultsJump.disabled = analyzeButton.disabled;
    resultsJump.textContent = tooLarge ? "Source too large"
      : blank ? "Add code below"
      : isReloadRequired() ? "Reload to analyze"
      : analyzeButton.disabled ? "Analyzing locally…"
      : "Analyze changes ↓";
  }
}

function sourceStats(lines: number, bytes: number): string {
  return lines.toLocaleString() + (lines === 1 ? " line · " : " lines · ")
    + bytes.toLocaleString() + (bytes === 1 ? " byte" : " bytes");
}

function setEmptyState(mark: string, title: string, detail: string): void {
  const box = $("no-signals");
  box.hidden = false;
  box.querySelector(".empty-mark")!.textContent = mark;
  box.querySelector("strong")!.textContent = title;
  box.querySelector("p")!.textContent = detail;
}

function resetOutput(): void {
  $("cancel-analysis").hidden = true;
  currentCompact = null;
  compactCopyRevision++;
  $("copy-ir").textContent = "Copy JSON";
  localAi?.reset();
  delete document.documentElement.dataset.analysis;
  ($("copy-ir") as HTMLButtonElement).disabled = true;
  delete resultsJump.dataset.risk;
  $("result-title").textContent = "Analysis result";
  $("incomplete-warning").hidden = true;
  $("incomplete-warning").replaceChildren();
  $("review-guide").hidden = true;
  $("signal-help").hidden = true;
  $("signals-list").replaceChildren();
  $("signal-pages").replaceChildren();
  $("signal-pages-end").replaceChildren();
  $("signal-count").textContent = "0";
  $("facts-list").replaceChildren(element("div", "empty-facts", "Facts appear after analysis."));
  $("ir-output").textContent = "Run an analysis to see the compact IR.";
  $("source-bytes").textContent = "—";
  $("ir-bytes").textContent = "—";
  $("size-note").textContent = "Size comparison appears after analysis.";
}

function markAnalysisStale(): void {
  const previous = resultPanel.dataset.state;
  if (previous === "running") {
    activeRun++;
    cancelPreviousAnalysis();
    analyzeButton.classList.remove("is-busy");
    analyzeButton.querySelector("span:first-child")!.textContent = "Analyze locally";
  }
  const empty = !sourceArea.value.trim();
  const next = empty ? "idle" : "stale";
  if (previous !== next) {
    resetOutput();
    $("stale-warning").hidden = empty;
    $("result-meta").textContent = empty ? "Waiting for source code" : "Source changed";
    const pill = $("risk-pill");
    pill.textContent = empty ? "Waiting" : "Out of date";
    pill.className = "risk-pill risk-idle";
    resultPanel.dataset.state = next;
    setEmptyState("–", empty ? "No code to analyze" : "Results cleared",
      empty ? "Choose an example, paste code or open a file." : "Select Analyze locally to review this version.");
  }
  updateSourceMeta();
}

function showError(message: string): void {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
}

function clearError(): void {
  errorMessage.textContent = "";
  errorMessage.hidden = true;
}

function setFileName(name: string | null): void {
  fileName = name;
  $("file-name").textContent = name || "untitled";
  updateSourceMeta();
}

function displaySignalName(signal: string): string {
  return signalLabels[signal] || signal.replace(/[_-]+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
}

function renderSignals(signals: RiskSignal[], incomplete: boolean): void {
  const list = $("signals-list") as HTMLOListElement;
  $("signal-count").textContent = String(signals.length);
  if (!signals.length) {
    if (incomplete) {
      setEmptyState("!", "Signals unavailable", "Check the syntax and the selected language, then analyze again.");
    } else {
      setEmptyState("–", "No risk signals reported", "This check covers selected patterns. It cannot prove the code is safe.");
    }
    return;
  }
  $("no-signals").hidden = true;
  $("signal-help").hidden = false;
  const sourceLines = sourceArea.value.split("\n");
  // Bound DOM work for repetitive files while keeping the full IR and real lines.
  const pageSize = 10;
  const last = Math.floor((signals.length - 1) / pageSize);
  const showPage = (page: number): void => {
    const start = page * pageSize;
    const batch = signals.slice(start, start + pageSize);
    list.start = start + 1;
    list.replaceChildren(...batch.map(signal => signalRow(signal, sourceLines)));
    if (!last) return;
    for (const controls of [$("signal-pages"), $("signal-pages-end")]) {
      const go = (text: string, label: string, target: number) => {
        const button = element("button", "button", text);
        button.type = "button";
        button.setAttribute("aria-label", label + " page of signals");
        button.disabled = target === page || target < 0 || target > last;
        button.addEventListener("click", () => {
          showPage(target);
          $("signal-pages").scrollIntoView({ block: "start" });
          list.querySelector("button")?.focus({ preventScroll: true });
        });
        return button;
      };
      controls.replaceChildren(
        go("«", "First", 0), go("‹", "Previous", page - 1),
        element("span", "", (start + 1) + "–" + (start + batch.length) + " of " + signals.length),
        go("›", "Next", page + 1), go("»", "Last", last)
      );
    }
  };
  showPage(0);
}

function signalRow(signal: RiskSignal, sourceLines: string[]): HTMLLIElement {
  const line = signal.line;
  const located = Number.isInteger(line) && line > 0 && line <= sourceLines.length;
  const item = element("li", "signal-item");
  const button = element("button", "signal-button");
  button.type = "button";
  const label = displaySignalName(signal.signal);
  const heading = element("span", "signal-heading");
  heading.append(
    element("strong", "signal-label", label),
    element("span", "signal-line", located ? "Line " + line : "No line")
  );
  button.append(heading, element("code", "signal-evidence", signal.evidence || signal.signal));
  if (located) {
    const excerpt = sourceLines[line - 1].trim();
    button.append(element("span", "signal-snippet", excerpt.length > 200 ? excerpt.slice(0, 200) + "…" : excerpt));
    button.setAttribute("aria-describedby", "signal-help");
    button.addEventListener("click", () => jumpToLine(line));
  } else {
    button.disabled = true;
  }
  item.append(button);
  return item;
}

function renderGuidance(compact: CompactIr, signals: RiskSignal[], language: string): void {
  const incomplete = compact.analysisStatus !== "complete";
  const sample = examples.find(item => item.id === exampleSelect.value);
  const guide = $("review-guide");
  if (incomplete) {
    const warning = $("incomplete-warning");
    warning.hidden = false;
    const problem = compact.facts?.parseError;
    const reason = compact.facts?.reason;
    warning.append(element("strong", "", "Incomplete analysis. "));
    if (problem && problem.line > 0 && problem.line <= sourceArea.value.split("\n").length) {
      const jump = element("button", "parse-location",
        "Line " + problem.line + (problem.column > 0 ? ", column " + problem.column : ""));
      jump.type = "button";
      jump.addEventListener("click", () => jumpToLine(problem.line, problem.column));
      warning.append(jump, problem.expected ? " Expected “" + problem.expected + "”." : " Check the syntax here.");
    } else {
      warning.append(typeof reason === "string" ? reason : "The parser could not read the entire file.");
    }
    warning.append(" Some risks may be missing.");
  }
  // An example's explanation must never describe a user's edits or another grammar.
  if (sample && language === languageFromFileName(sample.fileName) && incomplete === (sample.id === "broken")) {
    guide.textContent = sample.guide;
  } else if (signals.length && !incomplete) {
    const rules = new Set(signals.map(signal => signal.signal));
    const advice = [
      ["credential_exfiltration", "Check whether private data could leave the device and who controls its destination."],
      ["unsafe_deserialization", "Loading a file or object can run code. Check who created it before opening it."],
      ["dynamic_code", "This code may run text as instructions. Trace where the text comes from."],
      ["destructive_fs", "Check which files could be removed and who sets the path."],
      ["process_spawn", "Check which program starts and who controls its arguments."],
      ["native_code", "The code can call a native library. Verify its origin and the data passed to it."],
      ["outbound_http", "Check where the request goes and what data it may send."],
      ["disk_write", "Check the destination path and which files could be overwritten."]
    ].find(([rule]) => rules.has(rule));
    guide.textContent = advice?.[1] || "Review each highlighted operation and decide whether the program needs it.";
  } else return;
  guide.hidden = false;
}

function renderFacts(compact: CompactIr, signals: RiskSignal[]): void {
  const list = $("facts-list");
  list.replaceChildren();
  const facts = compact.facts || {};
  const rows: Array<[string, unknown]> = [
    ["Routes", facts.routes],
    ["Imports", facts.imports],
    ["Exports", facts.exports],
    ["Environment variables", facts.env],
    ["Operations", Array.isArray(facts.operations) && facts.operations.includes("outboundNetwork")
      ? facts.operations.filter(name => name !== "outboundHttp") : facts.operations],
    ["Signal IDs", [...new Set(signals.map(signal => signal.signal))]],
    ["Network calls", facts.calls?.network],
    ["File calls", facts.calls?.filesystem],
    ["Process calls", facts.calls?.process],
    ["Dynamic calls", facts.calls?.dynamic],
    ["Cryptography calls", facts.calls?.crypto],
    ["Forbidden capabilities", compact.forbidden]
  ];

  for (const [label, raw] of rows) {
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const group = element("div", "fact-group");
    group.append(element("dt", "", label));
    const values = element("dd", "fact-values");
    for (const item of raw) values.append(element("span", "fact-chip", String(item)));
    group.append(values);
    list.append(group);
  }

  if (!list.childElementCount) list.append(element("div", "empty-facts", compact.analysisStatus === "complete"
    ? "No facts were extracted from this source." : "Facts are unavailable for this incomplete check."));
}

function renderSize(source: string, compactJson: string): void {
  const sourceBytes = new TextEncoder().encode(source).length;
  const irBytes = new TextEncoder().encode(compactJson).length;
  $("source-bytes").textContent = sourceBytes.toLocaleString() + " bytes";
  $("ir-bytes").textContent = irBytes.toLocaleString() + " bytes";
  const note = $("size-note");
  if (sourceBytes === 0) note.textContent = "The source is empty.";
  else if (irBytes < sourceBytes) {
    const reduction = Math.round((1 - irBytes / sourceBytes) * 100);
    note.textContent = "The compact IR is " + reduction + "% smaller for this input. The reduction depends on the source.";
  } else note.textContent = "For small snippets the fixed IR structure can be larger than the original source.";
  note.append(" Size uses minified JSON. Copy JSON includes formatting.");
}

function jumpToLine(line: number, column?: number): void {
  const rows = sourceArea.value.split("\n");
  if (line < 1 || line > rows.length) return;
  let start = 0;
  for (let index = 0; index < line - 1; index++) start += rows[index].length + 1;
  sourceArea.focus({ preventScroll: true });
  sourceArea.scrollIntoView({ block: "center" });
  const length = rows[line - 1].length;
  if (column === undefined) {
    sourceArea.setSelectionRange(start, start + length);
  } else {
    const caret = start + Math.min(length, Math.max(0, column - 1));
    sourceArea.setSelectionRange(caret, caret);
  }
  const lineHeight = Number.parseFloat(getComputedStyle(sourceArea).lineHeight) || 22;
  sourceArea.scrollTop = Math.max(0, (line - 3) * lineHeight);
  if (column === undefined) sourceArea.scrollLeft = 0;
}

function showResults(): void {
  $("result-title").focus({ preventScroll: true });
  resultPanel.scrollIntoView({ block: "start" });
}

async function runAnalysis(navigate = false): Promise<void> {
  if (isReloadRequired()) { showError(RELOAD_REQUIRED_MESSAGE); return; }
  const source = sourceArea.value;
  const bytes = sourceByteLength(source);
  clearError();
  if (!source.trim()) {
    markAnalysisStale();
    showError("Add some code or choose an example before analyzing.");
    return;
  }

  if (bytes > MAX_FILE_BYTES) {
    showError("Analysis not started. The source exceeds the 2 MiB limit (" + bytes.toLocaleString() + " bytes).");
    $("result-meta").textContent = "Source is too large. Reduce it below 2 MiB to analyze.";
    resultPanel.dataset.state = currentCompact || !$("stale-warning").hidden ? "stale" : "error";
    analyzeButton.disabled = true;
    return;
  }

  const token = ++activeRun;
  cancelPreviousAnalysis();
  resetOutput();
  $("stale-warning").hidden = true;
  analyzeButton.disabled = true;
  analyzeButton.classList.add("is-busy");
  analyzeButton.querySelector("span:first-child")!.textContent = "Analyzing locally…";
  resultPanel.dataset.state = "running";
  $("cancel-analysis").hidden = false;
  $("result-meta").textContent = "Parsing source with WebAssembly…";
  const riskPill = $("risk-pill");
  riskPill.textContent = "Analyzing";
  riskPill.className = "risk-pill risk-idle";
  setEmptyState("…", "Analysis in progress", "Your browser is checking the code locally.");
  $("facts-list").replaceChildren(element("div", "empty-facts", "Extracting facts…"));
  $("ir-output").textContent = "Analysis in progress…";
  $("source-bytes").textContent = bytes.toLocaleString() + " bytes";
  $("size-note").textContent = "The compact representation will appear when analysis finishes.";
  if (navigate) showResults();

  const language = chooseLanguage();
  updateSourceMeta();

  try {
    const result = await analyzeInWorker(source, language, fileName || undefined);
    if (token !== activeRun) return;
    currentCompact = result.compact;
    const reportedRisk = result.compact.world?.risk;
    const risk = reportedRisk && ["low", "medium", "high", "critical"].includes(reportedRisk)
      ? reportedRisk
      : "unknown";
    const incomplete = result.compact.analysisStatus !== "complete";
    const pill = $("risk-pill");
    pill.textContent = incomplete ? "Incomplete" : risk;
    pill.className = "risk-pill " + (incomplete ? "risk-incomplete" : risk === "unknown" ? "risk-idle" : "risk-" + risk);

    const signals = result.full.facts?.riskSignals || [];
    renderSignals(signals, incomplete);
    renderGuidance(result.compact, signals, language);
    renderFacts(result.compact, signals);
    localAi?.setReport(result.compact, signals, language, signalLabels);

    const compactJson = JSON.stringify(result.compact, null, 2);
    $("ir-output").textContent = compactJson;
    ($("copy-ir") as HTMLButtonElement).disabled = false;
    renderSize(source, JSON.stringify(result.compact));

    const lineCount = source.length ? source.split("\n").length : 0;
    const summary = incomplete ? "Incomplete analysis"
      : (risk === "unknown" ? "Risk unknown" : risk + " risk")
        + " · " + signals.length + (signals.length === 1 ? " signal" : " signals");
    $("result-meta").replaceChildren(language.toUpperCase() + " · " + sourceStats(lineCount, bytes),
      element("span", "sr-only", " · " + summary));
    // The editor and ZIP reports coexist. Keep the scope visible when scrolling back.
    const scope = hasUserSource ? "Editor" : "Example";
    $("result-title").textContent = scope + " result";
    resultsJump.textContent = scope + " result · " + summary + " ↓";
    resultsJump.dataset.risk = incomplete ? "incomplete" : risk;
    resultsJump.disabled = false;
    resultPanel.dataset.state = "done";
    document.documentElement.dataset.analysis = "done";
  } catch (error) {
    if (token !== activeRun) return;
    resetOutput();
    resultPanel.dataset.state = "error";
    verifyReadyAfterFailure();
    const failedPill = $("risk-pill");
    failedPill.textContent = "Unknown";
    failedPill.className = "risk-pill risk-idle";
    resultsJump.disabled = false;
    resultsJump.textContent = "Retry analysis ↓";
    setEmptyState("!", "Analysis did not finish", "The parser failed. Try analyzing again.");
    $("facts-list").replaceChildren(element("div", "empty-facts", "Facts are unavailable."));
    $("ir-output").textContent = "No compact IR is available because analysis did not finish.";
    $("ir-bytes").textContent = "—";
    $("incomplete-warning").hidden = true;
    showError("Analysis failed: " + (error instanceof Error ? error.message : String(error)));
    $("result-meta").textContent = error instanceof Error && error.message.startsWith("Analysis timed out")
      ? "Analysis timed out. Your source is unchanged." : "The analysis did not complete.";
  } finally {
    if (token === activeRun) {
      $("cancel-analysis").hidden = true;
      analyzeButton.disabled = isReloadRequired() || sourceByteLength() > MAX_FILE_BYTES;
      analyzeButton.classList.remove("is-busy");
      analyzeButton.querySelector("span:first-child")!.textContent = "Analyze locally";
    }
  }
}

function confirmSourceReplacement(): boolean {
  if (!hasUserSource || sourceArea.value.length === 0) return true;
  return window.confirm("Replace the source currently in the editor? Unsaved changes will be lost.");
}

function selectExample(id: string): void {
  exampleSelect.value = id;
  for (const button of quickExamples) {
    if (button.dataset.example === id) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
}

// Programmatic textarea replacements put the caret at the end of new
// text. Start new documents at the beginning, so opening the IME does
// not immediately scroll a freshly loaded, long source to an unseen caret.
// Identical text keeps the user's existing selection and scroll position.
function replaceSourceText(contents: string): void {
  sourceArea.dispatchEvent(new Event("sentinel-source-replaced"));
  if (sourceArea.value === contents) return;
  sourceArea.value = contents;
  sourceArea.setSelectionRange(0, 0);
  sourceArea.scrollTop = 0;
  sourceArea.scrollLeft = 0;
}

function loadExample(id: string, navigate = false): void {
  const sample = examples.find(item => item.id === id);
  if (!sample) return;
  if (!confirmSourceReplacement()) {
    selectExample("");
    return;
  }
  sourceRevision++;
  clearPasteStatus();
  selectExample(id);
  replaceSourceText(sample.source);
  hasUserSource = false;
  hasUnsavedChanges = false;
  languageSelect.value = "auto";
  setFileName(sample.fileName);
  $("tab-button-signals").click();
  void runAnalysis(navigate);
}

async function loadFile(file?: File): Promise<void> {
  if (!file) return;
  // A later file choice, example or edit wins over a slow asynchronous read.
  const revision = ++sourceRevision;
  if (isZipFile(file) || /\.rar$/i.test(file.name)) {
    openArchive?.(file, true);
    return;
  }
  clearPasteStatus();
  if (!languageFromFileName(file.name)) {
    showError("Unsupported file extension. Choose JavaScript, TypeScript, TSX, Python or Rust source.");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    showError(file.name + " is larger than 2 MiB. Choose one smaller source file.");
    return;
  }
  if (!confirmSourceReplacement()) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (revision !== sourceRevision) return;
    let contents: string;
    try {
      contents = decodeSource(bytes);
    } catch {
      showError("File not opened. Use UTF-8 or UTF-16 with a byte order mark, without binary data. The editor is unchanged.");
      return;
    }
    if (sourceByteLength(contents) > MAX_FILE_BYTES) {
      showError("Decoded source exceeds 2 MiB. The editor is unchanged.");
      return;
    }
    if (!contents.trim()) {
      showError("This file is empty. Choose a file containing code.");
      return;
    }
    commitOpenedSource(file.name, contents);
  } catch {
    if (revision === sourceRevision) showError("The selected file could not be read.");
  }
}

function commitOpenedSource(name: string, contents: string): void {
  clearPasteStatus();
  replaceSourceText(contents);
  hasUserSource = true;
  hasUnsavedChanges = false;
  selectExample("");
  languageSelect.value = "auto";
  setFileName(name);
  clearError();
  void runAnalysis();
}

function openArchiveSource(name: string, contents: string, expectedRevision: number): boolean {
  if (expectedRevision !== sourceRevision || !confirmSourceReplacement()) return false;
  sourceRevision++;
  commitOpenedSource(name,contents);
  $("source-title").focus({preventScroll:true});
  $("source-title").scrollIntoView({block:"start"});
  return true;
}

function clearPasteStatus(): void {
  $("paste-status").hidden = true;
  $("paste-status").textContent = "";
  $("fullscreen-paste-status").hidden = true;
  $("fullscreen-paste-status").textContent = "";
}

function showPasteStatus(message: string): void {
  $("paste-status").textContent = message;
  $("paste-status").hidden = false;
  $("fullscreen-paste-status").textContent = message;
  $("fullscreen-paste-status").hidden = false;
}

// Native long-press/keyboard paste had bypassed the explicit Paste code
// byte guard. Check the resulting editor text before the browser replaces
// a selection, so oversized paste cannot destroy a useful draft. Do not
// truncate text or interfere with ordinary typing/undo/IME composition.
function guardNativePaste(event: ClipboardEvent): void {
  if (!event.cancelable || !event.clipboardData) return;
  const pasted = event.clipboardData.getData("text/plain");
  if (!pasted) return;
  // A textarea normalizes CRLF/CR to LF. Even in the longest possible CRLF
  // case, more than twice the byte limit cannot fit. Avoid encoding or
  // allocating a gigantic projected buffer merely to reject it.
  const current = sourceArea.value;
  const start = sourceArea.selectionStart, end = sourceArea.selectionEnd;
  const tooLarge = () => {
    if (pasted.length > 2 * MAX_FILE_BYTES) return true;
    const normalized = pasted.replace(/\r\n?/g, "\n");
    if (current.length - (end - start) + normalized.length > MAX_FILE_BYTES) return true;
    return sourceByteLength(current.slice(0,start) + normalized + current.slice(end)) > MAX_FILE_BYTES;
  };
  if (!tooLarge()) return;
  event.preventDefault();
  showPasteStatus("Paste would exceed the 2 MiB limit. Your current code is unchanged.");
}

async function pasteCode(): Promise<void> {
  const revision = ++sourceRevision;
  clearPasteStatus();
  let contents: string;
  try {
    // Read only in the button's user gesture, never on page load. Browsers can
    // require explicit permission or decline access (including in PWA mode).
    contents = await navigator.clipboard.readText();
  } catch {
    if (revision !== sourceRevision) return;
    showPasteStatus("Clipboard access unavailable. Tap and hold in the editor and select Paste, or use Ctrl / ⌘ + V.");
    sourceArea.focus({ preventScroll: true });
    return;
  }
  if (revision !== sourceRevision) return;
  if (!contents.trim()) {
    showPasteStatus("The clipboard does not contain code text.");
    return;
  }
  if (contents.length > MAX_FILE_BYTES || sourceByteLength(contents) > MAX_FILE_BYTES) {
    showPasteStatus("Clipboard text exceeds the 2 MiB limit. Your current code is unchanged.");
    return;
  }
  if (contents === sourceArea.value) {
    showPasteStatus("This code is already in the editor.");
    return;
  }
  // Prompt only after a successful read/validation, and only if needed.
  // Never replace a newer edit when a permission prompt took a long time.
  if (!confirmSourceReplacement() || revision !== sourceRevision) return;
  replaceSourceText(contents);
  hasUserSource = true;
  hasUnsavedChanges = true;
  selectExample("");
  languageSelect.value = "auto";
  setFileName(null);
  clearError();
  void runAnalysis();
}

function setupTabs(): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab-button"));
  const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-panel]"));

  buttons.forEach(button => { button.tabIndex = button.getAttribute("aria-selected") === "true" ? 0 : -1; });
  const activate = (button: HTMLButtonElement, moveFocus = false): void => {
    const selected = button.dataset.tab;
    for (const candidate of buttons) {
      const active = candidate === button;
      candidate.classList.toggle("is-active", active);
      candidate.setAttribute("aria-selected", String(active));
      candidate.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.panel !== selected;
    if (moveFocus) button.focus();
  };

  for (const button of buttons) {
    button.addEventListener("click", () => activate(button));
    button.addEventListener("keydown", event => {
      const current = buttons.indexOf(button);
      let next = current;
      if (event.key === "ArrowRight") next = (current + 1) % buttons.length;
      else if (event.key === "ArrowLeft") next = (current - 1 + buttons.length) % buttons.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = buttons.length - 1;
      else return;

      event.preventDefault();
      activate(buttons[next], true);
    });
  }
}

async function copyCompactIr(): Promise<void> {
  if (!currentCompact) return;
  const snapshot = currentCompact;
  const revision = ++compactCopyRevision;
  const button = $("copy-ir") as HTMLButtonElement;
  const current = () => revision === compactCopyRevision && snapshot === currentCompact;
  try {
    await writeClipboardText(JSON.stringify(snapshot, null, 2));
    if (!current()) return;
    button.textContent = "Copied";
  } catch (error) {
    if (!current()) return;
    if (error instanceof ClipboardBusyError) {
      button.textContent = "Copy pending";
    } else {
      const range = document.createRange();
      range.selectNodeContents($("ir-output"));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      button.textContent = "Selected";
    }
  }
  window.setTimeout(() => { if (current()) button.textContent = "Copy JSON"; }, 1400);
}

function setupFileLoading(): void {
  const input = $("file-input") as HTMLInputElement;
  input.addEventListener("change", () => {
    void loadFile(input.files?.[0]);
    input.value = "";
  });

  const editor = $("editor-wrap");
  const overlay = $("drop-overlay");
  editor.addEventListener("dragover", event => {
    event.preventDefault();
    editor.classList.add("is-dragging");
    overlay.hidden = false;
  });
  editor.addEventListener("dragleave", event => {
    if (event.relatedTarget instanceof Node && editor.contains(event.relatedTarget)) return;
    editor.classList.remove("is-dragging");
    overlay.hidden = true;
  });
  editor.addEventListener("drop", event => {
    event.preventDefault();
    editor.classList.remove("is-dragging");
    overlay.hidden = true;
    void loadFile((event as DragEvent).dataTransfer?.files[0]);
  });
}

function setupInstallExperience(): void {
  const button = $("install-button") as HTMLButtonElement;
  const dialog = $("install-dialog") as HTMLDialogElement;
  const intro = $("install-intro");
  const steps = $("install-steps");
  const footnote = $("install-footnote");
  const isAppleTouch = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isFirefoxWindows = /Firefox\//i.test(navigator.userAgent) && /Windows NT/i.test(navigator.userAgent);
  const isFirefoxDesktop = /Firefox\//i.test(navigator.userAgent)
    && !/Android|Mobile/i.test(navigator.userAgent) && !isAppleTouch && !isFirefoxWindows;
  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;

  const refreshVisibility = () => { button.hidden = isStandalone(); };
  const showGuide = (heading: string, instructions: string[], note: string) => {
    $("install-title").textContent = heading;
    intro.textContent = "This browser does not expose a one-click install prompt here. Use its built-in installation controls instead.";
    steps.replaceChildren();
    for (const instruction of instructions) steps.append(element("li", "", instruction));
    footnote.textContent = note;
    if (!dialog.open) dialog.showModal();
  };

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    button.textContent = "Install app";
    refreshVisibility();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    $("install-status").textContent = "Sentinel-IR was installed.";
    $("install-status").focus();
    button.hidden = true;
  });

  button.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      const promptEvent = deferredInstallPrompt;
      deferredInstallPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        button.textContent = choice.outcome === "accepted" ? "Installed" : "Install app";
      } catch {
        button.textContent = "Install options";
        showGuide("Install from your browser", [
          "Open the browser menu.",
          "Choose Install app or Add to Home Screen if it is available.",
          "Confirm the browser's installation prompt."
        ], "The browser did not open its in-page installation prompt.");
      }
      refreshVisibility();
      return;
    }

    if (isAppleTouch) {
      showGuide("Add to your Home Screen", [
        "Open this page in Safari or a browser that supports Home Screen installation.",
        "Tap the Share button in the browser toolbar.",
        "Choose Add to Home Screen, then confirm Add."
      ], "Apple controls this final step. A website cannot force an iOS installation dialog.");
    } else if (isFirefoxWindows) {
      showGuide("Install this site as a Firefox web app", [
        "Use Firefox 143 or later, or Firefox 150 or later if it was installed from the Microsoft Store.",
        "Select the Web apps button in the Firefox address bar to install this site.",
        "Pin the app to your Windows taskbar if Firefox offers that option."
      ], "Firefox for Windows uses its own web-app feature. This is separate from the standard manifest-based install prompt. Sentinel-IR also works in a normal Firefox tab.");
    } else if (isFirefoxDesktop) {
      showGuide("Open in an installable browser", [
        "Firefox desktop does not currently install web apps from a manifest.",
        "Open this page in Chrome or Edge to use its Install app option.",
        "You can keep using Sentinel-IR in this Firefox tab without installing it."
      ], "Your code analysis still runs locally in the browser.");
    } else {
      showGuide("Install from your browser", [
        "Open the browser menu (usually ⋮ or the Share menu).",
        "Choose Install app, Install this site as an app, or Add to Home Screen if available.",
        "Confirm the browser's installation prompt."
      ], "Chromium browsers can show a native prompt here when the app is installable. Safari on macOS provides Add to Dock from its File menu.");
    }
  });

  $("install-done").addEventListener("click", () => dialog.close());
  if (isAppleTouch) button.textContent = "Add to Home Screen";
  else if (isFirefoxWindows) button.textContent = "Firefox web app help";
  else if (isFirefoxDesktop) button.textContent = "Install help";
  else button.textContent = "Install options";
  refreshVisibility();
  window.matchMedia("(display-mode: standalone)").addEventListener("change", refreshVisibility);
}

type OfflineStatusReply = { build: string; total: number; missing: number };
let offlineCheckRevision = 0;
let offlineRegistrationFailed = false;

function checkActiveWorkerCache(controller: ServiceWorker, repair: boolean, peerCheck = false): Promise<OfflineStatusReply> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error("Offline cache check timed out"));
    }, 12000);
    channel.port1.onmessage = event => {
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data as OfflineStatusReply);
    };
    controller.postMessage({ type: "SENTINEL_OFFLINE_STATUS", repair, peerCheck }, [channel.port2]);
  });
}

async function refreshOfflineStatus(peerCheck = false): Promise<void> {
  const revision = ++offlineCheckRevision;
  const badge = $("offline-status");
  const label = badge.lastElementChild!;
  const retry = $<HTMLButtonElement>("retry-offline");
  retry.hidden = true;
  if (isReloadRequired()) {
    badge.dataset.cache = "checking";
    label.textContent = "Reload to verify offline cache";
    return;
  }
  if (!("serviceWorker" in navigator) || !("caches" in window)) {
    badge.dataset.cache = "unsupported";
    label.textContent = "Offline cache unavailable";
    return;
  }
  const controller = navigator.serviceWorker.controller;
  if (!controller) {
    badge.dataset.cache = "checking";
    label.textContent = offlineRegistrationFailed ? "Offline setup interrupted" :
      navigator.onLine ? "Preparing offline cache" : "Offline setup incomplete";
    retry.hidden = !offlineRegistrationFailed || !navigator.onLine;
    return;
  }

  badge.dataset.cache = "checking";
  label.textContent = "Verifying offline cache";
  try {
    // Check the active worker's exact revision keys and bytes; a complete cache
    // needs no network. A connected browser can restore missing assets,
    // with an integrity check inside the worker.
    let result = await checkActiveWorkerCache(controller, false, peerCheck);
    if (revision !== offlineCheckRevision) return;
    const build = import.meta.env.VITE_APP_BUILD_SHA || "local";
    if (result.build !== build || controller !== navigator.serviceWorker.controller) {
      badge.dataset.cache = "checking";
      label.textContent = "Reload to verify offline cache";
      if (result.build !== build && controller === navigator.serviceWorker.controller) requireReload();
      return;
    }
    if (result.missing > 0 && navigator.onLine && !peerCheck) {
      badge.dataset.cache = "checking";
      label.textContent = "Repairing offline cache";
      result = await checkActiveWorkerCache(controller, true);
    }
    if (revision !== offlineCheckRevision) return;
    const ready = result.build === build && result.total > 0 && result.missing === 0
      && controller === navigator.serviceWorker.controller;
    badge.dataset.cache = ready ? "ready" : "checking";
    label.textContent = ready ? "Offline ready" : "Offline cache incomplete";
    retry.textContent = "Retry offline setup";
    retry.hidden = ready || !navigator.onLine;
  } catch {
    if (revision !== offlineCheckRevision) return;
    badge.dataset.cache = "checking";
    label.textContent = "Offline cache not verified";
    retry.hidden = !navigator.onLine;
  }
}

// Cache eviction can happen while a tab stays visible and offline. Check
// the active worker once after a failed operation, never once per ZIP file.
function verifyReadyAfterFailure(): void {
  if ($("offline-status").dataset.cache === "ready") void refreshOfflineStatus();
}

// The optional model engine is a separate cache and document. Merely choosing
// a profile never fetches a model or opens a browser assistant. Open a new tab
// so leaving the editor cannot accidentally release its MCP pause.
function setupLocalModelPicker(): void {
  const select = $<HTMLSelectElement>("offline-model-choice");
  const open = $<HTMLAnchorElement>("open-local-models");
  const note = $("local-models-note");
  const modelDescription = $("local-model-description");
  const runner = new URL("./local-models/", new URL(BASE_URL, location.origin));
  let prepared = false;
  for (const profile of LOCAL_MODEL_PROFILES) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = profile.title;
    select.append(option);
  }
  const updateLink = () => {
    const profile = modelProfile(select.value);
    const target = new URL(runner.href);
    if (profile) target.searchParams.set("profile", profile.id);
    open.href = target.href;
    open.title = profile?.description || "Choose a local model file.";
    modelDescription.textContent = profile?.shortDescription || "Choose a local model file.";
    note.hidden = true;
  };
  const panel = $<HTMLDetailsElement>("offline-check");
  const check = $<HTMLButtonElement>("check-again");
  const repair = $<HTMLButtonElement>("repair-engine");
  const core = $("core-check");
  const engine = $("engine-check");
  let generation = 0;
  let repairing = false;

  async function checkCore() {
    const controller = navigator.serviceWorker?.controller;
    if (!controller || isReloadRequired()) return "Core cache not verified. Check the setup status above.";
    const status = await checkActiveWorkerCache(controller, false, true);
    if (controller !== navigator.serviceWorker.controller || status.build !== (import.meta.env.VITE_APP_BUILD_SHA || "local") ||
        !status.total || status.missing || isReloadRequired()) {
      return "Core cache incomplete or outdated. Reconnect and retry offline setup.";
    }
    return `Editor, ZIP, checksums, comparison and MCP setup: ${status.total} core files verified. External MCP clients run separately.`;
  }

  async function inspect(fix = false) {
    if (repairing) return;
    const id = ++generation;
    repairing = fix;
    check.disabled = true;
    repair.hidden = true;
    const details = panel.open;
    // Avoid rehashing the optional WASM on every ordinary online tab switch.
    if (!details && navigator.onLine && !fix) {
      check.disabled = false;
      prepared = false;
      return;
    }
    if (details) {
      core.textContent = "Checking core cache…";
      engine.textContent = fix ? "Repairing optional engine…" : "Checking optional engine…";
    }
    const coreTest = details ? checkCore().catch(() => "Core cache could not be verified.") : null;
    try {
      const registration = await navigator.serviceWorker?.getRegistration(runner.href);
      if (id !== generation) return;
      const active = registration?.scope === runner.href ? registration.active : null;
      if (!active) {
        prepared = false;
        engine.textContent = "Optional AI not prepared. Use Open model while connected, then prepare its engine.";
        return;
      }
      const result = fix ? await navigator.locks.request("sentinel-ir-pwa:browser-review",
        {ifAvailable:true}, lock => lock ? workerReply(active, true) : null) : await workerReply(active);
      if (id !== generation) return;
      if (!result) {
        engine.textContent = "Finish the active review or end the MCP pause before repair.";
        repair.hidden = false;
        return;
      }
      prepared = registration?.active === active && result.total > 0 && result.missing === 0;
      repair.hidden = prepared || !navigator.onLine || !navigator.locks?.request;
      engine.textContent = prepared
        ? `Optional AI: ${result.total} engine files verified. Choose your saved GGUF file when opening a model.`
        : "Optional AI cache incomplete. Reconnect and repair the model engine.";
    } catch {
      if (id === generation) {
        prepared = false;
        engine.textContent = "Optional AI could not be verified. Reconnect and open the model setup.";
      }
    } finally {
      const text = await coreTest;
      if (id === generation) {
        if (text) core.textContent = text;
        if (!note.hidden) note.textContent = prepared
          ? "Engine verified. Tap Open model again." : "See Offline check for setup instructions.";
        repairing = false;
        check.disabled = false;
      }
    }
  }
  select.addEventListener("change", updateLink);
  panel.addEventListener("toggle", () => { if (panel.open) void inspect(); });
  check.addEventListener("click", () => void inspect());
  repair.addEventListener("click", () => { if (!permitted("ai")) { $("enable-ai").click(); return; } if (navigator.onLine) void inspect(true); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void inspect();
  });
  window.addEventListener("online", () => { note.hidden = true; void inspect(); });
  window.addEventListener("offline", () => void inspect());
  open.addEventListener("click", event => {
    if (!navigator.onLine && !prepared) {
      event.preventDefault();
      note.textContent = "Checking optional engine…";
      note.hidden = false;
      if (panel.open) void inspect();
      else panel.open = true;
    }
  });
  updateLink();
  if (location.hash === "#offline-check") panel.open = true;
  else void inspect();
}

function setupNetworkAndUpdates(): void {
  const network = $("network-status");
  let lastOnline = navigator.onLine;
  const refreshNetwork = () => {
    const online = navigator.onLine;
    lastOnline = online;
    network.dataset.state = online ? "online" : "offline";
    network.lastElementChild!.textContent = online ? "Network detected" : "Offline";
    network.title = "Browser network status; does not prove internet reachability.";
  };

  const refreshConnection = () => {
    refreshNetwork();
    retryInterruptedUpdate();
    if (offlineRegistrationFailed && navigator.onLine && !navigator.serviceWorker?.controller) {
      beginRegistration();
    }
    void refreshOfflineStatus();
  };

  window.addEventListener("online", refreshConnection);
  window.addEventListener("offline", refreshConnection);
  // Two visible windows can share a damaged cache without changing focus
  // or connectivity. A notice only triggers local verification. Never set
  // "ready" from a message or initiate a second repair in another window.
  navigator.serviceWorker?.addEventListener("message", event => {
    const controller = navigator.serviceWorker.controller;
    if (!controller || event.source !== controller || event.data?.type !== "SENTINEL_CACHE_CHANGE"
        || event.data.build !== (import.meta.env.VITE_APP_BUILD_SHA || "local")) return;
    const ready = $("offline-status").dataset.cache === "ready";
    if (event.data.incomplete === ready) void refreshOfflineStatus(true);
  });
  // Some browser/PWA contexts update navigator.onLine without delivering an
  // online/offline event. Detect only a changed boolean while visible, not by
  // polling a network endpoint or repeatedly hashing the offline cache.
  let networkTimer: number | undefined;
  function stopNetworkTimer() {
    window.clearInterval(networkTimer);
    networkTimer = undefined;
  }
  function syncNetworkTimer() {
    if (document.hidden) {
      stopNetworkTimer();
    } else if (networkTimer === undefined) {
      networkTimer = window.setInterval(() => {
        if (!document.hidden && navigator.onLine !== lastOnline) refreshConnection();
      }, 1500);
    }
  }
  syncNetworkTimer();
  window.addEventListener("pagehide", stopNetworkTimer);
  window.addEventListener("pageshow", syncNetworkTimer);

  // Mobile operating systems can evict cache data while the app is in
  // the background, without a network transition.
  document.addEventListener("visibilitychange", () => {
    syncNetworkTimer();
    if (document.visibilityState === "visible") refreshConnection();
  });
  refreshNetwork();

  window.addEventListener("load", () => { void refreshOfflineStatus(); });
  const button = $("update-button") as HTMLButtonElement;
  let hadController = Boolean(navigator.serviceWorker?.controller);
  let activated = false;
  let requestedRevision: number | null = null;
  let requestedConfigRevision: number | null = null;
  let requestedArchiveRevision: number | null = null;
  let updateTimer: number | undefined;
  let registering = false;
  let registrationAttempt = 0;
  let registeredWorker: ServiceWorkerRegistration | undefined;
  let updateInterrupted = false;
  const retryOfflineButton = $<HTMLButtonElement>("retry-offline");

  function announceWaiting(): void {
    // Workbox can miss the second waiting event after a failed installation,
    // notably if the update is retried in the same tab. Native registration is
    // authoritative. Never replace another editor or claim it was reloaded.
    if (!registeredWorker?.waiting || !navigator.serviceWorker.controller || activated) return;
    updateInterrupted = false;
    button.hidden = false;
  }
  function retryInterruptedUpdate(): void {
    if (!updateInterrupted || !navigator.onLine || !registeredWorker) return;
    announceWaiting();
    if (!updateInterrupted || registeredWorker.installing) return;
    updateInterrupted = false;
    void registeredWorker.update().catch(() => { updateInterrupted = true; });
  }

  const reloadApprovedSource = (): void => {
    // The prompt below already covered this version of the editor.
    hasUnsavedChanges = false;
    archiveUnsaved = false;
    comparisonUnsaved = false;
    configUnsaved = false;
    window.location.reload();
  };
  const handleActivation = (): void => {
    if (activated) return;
    activated = true;
    window.clearTimeout(updateTimer);
    if (requestedRevision === sourceRevision && requestedArchiveRevision === archiveRevision && requestedConfigRevision === configRevision && !localAi?.blocksReload()) {
      reloadApprovedSource();
      return;
    }
    // Another tab installed the update, or this editor changed during activation.
    requireReload();
    button.hidden = false;
    button.disabled = false;
    button.textContent = "Reload to update";
  };
  document.addEventListener(RELOAD_REQUIRED_EVENT, () => {
    activated = true;
    window.clearTimeout(updateTimer);
    button.hidden = false;
    button.disabled = false;
    button.textContent = "Reload to update";
    if (resultPanel.dataset.state === "running") {
      markAnalysisStale();
      $("result-meta").textContent = "Analysis stopped for app update. Your source is unchanged.";
    }
    worker?.terminate();
    worker = null;
    rejectPending(RELOAD_REQUIRED_MESSAGE);
    document.documentElement.dataset.engine = "idle";
    updateSourceMeta();
    showError(RELOAD_REQUIRED_MESSAGE);
  });
  navigator.serviceWorker?.addEventListener("controllerchange", () => {
    // A tab opened before its first install can outlive that worker. Workbox
    // may still consider the next controller change an initial installation.
    const controlled = Boolean(navigator.serviceWorker.controller);
    if (hadController && controlled) handleActivation();
    hadController = controlled;
    if (controlled) {
      offlineRegistrationFailed = false;
      $("offline-status").removeAttribute("title");
    }
    void refreshOfflineStatus();
  });

  // Registration can resolve successfully before the worker's install event
  // fails on a missing precache file. Observe that lifecycle too; the user
  // should not have to reload and risk losing their editor contents.
  function beginRegistration(): void {
    if (registering || !("serviceWorker" in navigator)) return;
    registering = true;
    const attempt = ++registrationAttempt;
    offlineRegistrationFailed = false;
    $("offline-status").removeAttribute("title");
    retryOfflineButton.hidden = true;
    void refreshOfflineStatus();

    const failInitialSetup = (detail?: string): void => {
      if (attempt !== registrationAttempt || navigator.serviceWorker.controller) return;
      registering = false;
      offlineRegistrationFailed = true;
      if (detail) $("offline-status").title = detail;
      void refreshOfflineStatus();
    };
    updateServiceWorker = registerSW({
      immediate: true,
      onOfflineReady() { if (attempt === registrationAttempt) void refreshOfflineStatus(); },
      onNeedRefresh() { if (attempt === registrationAttempt) button.hidden = false; },
      onNeedReload() { if (attempt === registrationAttempt) handleActivation(); },
      onRegisterError(error) {
        if (attempt !== registrationAttempt) return;
        registering = false;
        failInitialSetup(error instanceof Error ? error.message : String(error));
      },
      onRegisteredSW(_url, registration) {
        if (attempt !== registrationAttempt) return;
        registering = false;
        if (!registration) {
          failInitialSetup("Offline worker registration was not available.");
          return;
        }
        registeredWorker = registration;
        announceWaiting();
        const checkInstallation = (): void => {
          if (attempt !== registrationAttempt || navigator.serviceWorker.controller) return;
          if (!registration.active && !registration.waiting && !registration.installing)
            failInitialSetup("The initial offline download did not finish. Retry when connected.");
        };
        const observe = (): void => {
          announceWaiting();
          const installing = registration.installing;
          if (!installing) { checkInstallation(); return; }
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed") {
              window.setTimeout(announceWaiting, 0);
            }
            if (installing.state === "redundant") {
              if (navigator.serviceWorker.controller && !registration.waiting) updateInterrupted = true;
              // Give the browser a frame to clear a failed installation,
              // without misclassifying a successfully replaced worker.
              window.setTimeout(checkInstallation, 100);
            }
          });
        };
        registration.addEventListener("updatefound", observe);
        observe();
        window.setTimeout(() => {
          checkInstallation();
          void refreshOfflineStatus();
        }, 500);
      }
    });
  }

  retryOfflineButton.addEventListener("click", () => {
    if (!navigator.onLine) return;
    if (!navigator.serviceWorker?.controller) beginRegistration();
    else void refreshOfflineStatus();
  });
  beginRegistration();

  button.addEventListener("click", async () => {
    if (!updateServiceWorker) return;
    if (localAi?.blocksReload()) {
      button.textContent = "Finish AI review first";
      button.title = "Finish or cancel browser AI, or resume after your external MCP review, before updating.";
      showError(button.title);
      return;
    }
    button.removeAttribute("title");
    if ((hasUserSource && sourceArea.value.length || archiveUnsaved || comparisonUnsaved || configUnsaved) &&
        !window.confirm("Update and reload Sentinel-IR now? Your current source code, ZIP selections, results and MCP settings are not saved and will be lost.")) return;
    if (activated) {
      reloadApprovedSource();
      return;
    }
    requestedRevision = sourceRevision;
    requestedConfigRevision = configRevision;
    requestedArchiveRevision = archiveRevision;
    button.disabled = true;
    button.textContent = "Updating…";
    const retry = (error: unknown) => {
      if (activated) return;
      window.clearTimeout(updateTimer);
      requestedRevision = null;
      requestedArchiveRevision = null;
      button.disabled = false;
      button.textContent = "Retry update";
      showError("Update failed: " + (error instanceof Error ? error.message : String(error)));
    };
    // Sending SKIP_WAITING can succeed without a waiting worker to receive it.
    updateTimer = window.setTimeout(() => retry("Activation timed out. Try again when online."), 15000);
    await attemptServiceWorkerUpdate(async () => {
      // Use the actual waiting worker even when Workbox's internal reference
      // still points at the earlier failed update.
      if (registeredWorker?.waiting) registeredWorker.waiting.postMessage({ type: "SKIP_WAITING" });
      else await updateServiceWorker!(true);
    }, retry);
  });

  window.setTimeout(() => { void refreshOfflineStatus(); }, 1200);
}

type TouchPanState = {
  identifier: number;
  x: number;
  y: number;
  startedAt: number;
  dragging: boolean;
};

/**
 * Translate a one-finger drag into scrolling when native text-field panning
 * is unreliable. Pinch zoom and long-press selection remain browser-owned.
 */
function enableZoomedTouchPan(
  target: HTMLElement,
  isEnabled: () => boolean,
  chainToPage = () => false
): void {
  let activeTouch: TouchPanState | null = null;

  target.addEventListener("touchstart", event => {
    if (!isEnabled() || event.touches.length !== 1) {
      activeTouch = null;
      return;
    }
    const touch = event.touches.item(0);
    if (!touch) return;
    activeTouch = {
      identifier: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      startedAt: performance.now(),
      dragging: false
    };
  }, { passive: true });

  target.addEventListener("touchmove", event => {
    if (!activeTouch || !isEnabled()) return;
    if (event.touches.length !== 1) {
      activeTouch = null;
      return;
    }

    const touch = Array.from(event.touches).find(
      item => item.identifier === activeTouch!.identifier
    );
    if (!touch) {
      activeTouch = null;
      return;
    }

    const deltaX = activeTouch.x - touch.clientX;
    const deltaY = activeTouch.y - touch.clientY;
    if (!activeTouch.dragging) {
      // Leave long-press selection and ordinary taps to the browser/editor.
      if (performance.now() - activeTouch.startedAt > 450) {
        activeTouch = null;
        return;
      }
      if (Math.hypot(deltaX, deltaY) < 6) return;
      activeTouch.dragging = true;
    }

    // The target already declares touch-action: pinch-zoom in manual mode.
    // Chromium may mark a move non-cancelable immediately after pinch; it
    // must not discard the one-finger scroll just because preventDefault
    // is unavailable. Multi-touch and long-press still exit above.
    if (event.cancelable) event.preventDefault();
    const previousTop = target.scrollTop;
    target.scrollTop += deltaY;
    target.scrollLeft += deltaX;
    // At normal scale, allow an inline editor's vertical edge to hand
    // scrolling back to the page. A fullscreen editor never scrolls behind it.
    if (chainToPage() && Math.abs(deltaY) > Math.abs(deltaX)) {
      const remainingY = deltaY - (target.scrollTop - previousTop);
      if (Math.abs(remainingY) > 1) window.scrollBy(0, remainingY);
    }
    activeTouch.x = touch.clientX;
    activeTouch.y = touch.clientY;
  }, { passive: false });

  const reset = (): void => { activeTouch = null; };
  target.addEventListener("touchend", event => {
    if (event.touches.length === 0 || event.touches.length > 1) reset();
  }, { passive: true });
  target.addEventListener("touchcancel", reset, { passive: true });
}

function setupEditorTouchScrolling(): () => void {
  const viewport = window.visualViewport;
  const coarsePointer = window.matchMedia("(any-pointer: coarse)");
  const fullscreen = (): boolean => sourceArea.closest(".editor-wrap.is-fullscreen") !== null;
  const isZoomed = (): boolean => Boolean(viewport && viewport.scale > 1.01);
  const isEnabled = (): boolean => sourceArea === document.activeElement &&
    (isZoomed() || (coarsePointer.matches && (fullscreen() ||
      sourceArea.scrollHeight > sourceArea.clientHeight + 1 ||
      sourceArea.scrollWidth > sourceArea.clientWidth + 1)));
  const syncTouchMode = (): void => {
    sourceArea.classList.toggle("is-zoomed", isZoomed() && sourceArea === document.activeElement);
    sourceArea.classList.toggle("is-touch-panning", isEnabled());
  };
  enableZoomedTouchPan(sourceArea, isEnabled, () => !fullscreen() && !isZoomed());
  sourceArea.addEventListener("focus", syncTouchMode);
  sourceArea.addEventListener("blur", syncTouchMode);
  sourceArea.addEventListener("input", syncTouchMode);
  viewport?.addEventListener("resize", syncTouchMode);
  coarsePointer.addEventListener("change", syncTouchMode);
  syncTouchMode();
  return syncTouchMode;
}

function setupFullscreenSourceViewer(syncTouchMode: () => void): void {
  const editor = $("editor-wrap");
  const content = $<HTMLPreElement>("source-fullscreen-content");
  const topline = editor.querySelector<HTMLElement>(".editor-topline")!;
  const toolbar = editor.querySelector<HTMLElement>(".source-fullscreen-toolbar")!;
  const openButton = $<HTMLButtonElement>("editor-fullscreen-button");
  const closeButton = $<HTMLButtonElement>("source-fullscreen-close");
  const modeButton = $<HTMLButtonElement>("source-fullscreen-edit");
  const modeLabel = $("source-fullscreen-mode");
  const keyboardButton = $<HTMLButtonElement>("source-fullscreen-keyboard");
  const hint = editor.querySelector<HTMLElement>(".source-fullscreen-hint")!;
  const viewport = window.visualViewport;
  let opened = false;
  let reading = false;
  let previousPage = { x: 0, y: 0 };

  const syncViewport = (): void => {
    if (!opened) return;
    if (viewport) {
      editor.style.setProperty("--source-view-left", viewport.offsetLeft + "px");
      editor.style.setProperty("--source-view-top", viewport.offsetTop + "px");
      editor.style.setProperty("--source-view-width", viewport.width + "px");
      editor.style.setProperty("--source-view-height", viewport.height + "px");
      editor.classList.toggle("is-offset-viewport",
        viewport.scale > 1.01 || viewport.offsetTop > 1 || viewport.offsetLeft > 1);
    }
    editor.classList.toggle("is-narrow", (viewport?.width ?? window.innerWidth) < 280);
    content.classList.toggle("is-zoomed", Boolean(viewport && viewport.scale > 1.01));
    syncTouchMode();
  };

  enableZoomedTouchPan(content, () => Boolean(viewport && viewport.scale > 1.01 && opened && reading));
  viewport?.addEventListener("resize", syncViewport);
  viewport?.addEventListener("scroll", syncViewport);
  window.addEventListener("resize", syncViewport);

  const updateHeading = (): void => {
    $("source-fullscreen-name").textContent = $("file-name").textContent || "untitled";
    const lineCount = sourceArea.value.length === 0 ? 0 : sourceArea.value.split("\n").length;
    $("source-fullscreen-count").textContent =
      lineCount.toLocaleString() + (lineCount === 1 ? " line" : " lines");
  };
  sourceArea.addEventListener("input", () => { if (opened) queueMicrotask(updateHeading); });

  const focusKeyboard = (): void => {
    // The textarea is never detached or moved. Keep focus in the trusted
    // click gesture, and ask supported Chromium browsers to show their IME.
    sourceArea.focus();
    if (document.activeElement === sourceArea && window.matchMedia("(any-pointer: coarse)").matches) {
      const vk = (navigator as Navigator & { virtualKeyboard?: { show?: () => void } }).virtualKeyboard;
      try { vk?.show?.(); } catch { /* Native tapping and focus remain available. */ }
    }
    syncViewport();
  };

  const setReading = (next: boolean): void => {
    const previous = reading ? content : sourceArea;
    const top = previous.scrollTop;
    const left = previous.scrollLeft;
    reading = next;
    if (reading) {
      content.textContent = sourceArea.value || "// No source code loaded.";
      sourceArea.hidden = true;
      content.hidden = false;
      content.focus({ preventScroll: true });
      content.scrollTop = top;
      content.scrollLeft = left;
    } else {
      content.hidden = true;
      // The read-only snapshot can contain the entire previous source. Drop
      // it immediately on returning to edit mode; hidden is not erased.
      content.textContent = "";
      sourceArea.hidden = false;
      focusKeyboard();
      sourceArea.scrollTop = top;
      sourceArea.scrollLeft = left;
    }
    modeLabel.textContent = reading ? "Edit" : "Read only";
    modeButton.setAttribute("aria-pressed", String(reading));
    hint.textContent = reading ? "Swipe to scroll · Long-press to select · Edit to type" :
      "Tap the code or Keyboard to type · Swipe to scroll";
    syncViewport();
  };

  openButton.addEventListener("click", () => {
    if (opened) return;
    const top = sourceArea.scrollTop;
    const left = sourceArea.scrollLeft;
    previousPage = { x: window.scrollX, y: window.scrollY };
    opened = true;
    reading = false;
    content.hidden = true;
    sourceArea.hidden = false;
    topline.hidden = true;
    toolbar.hidden = false;
    hint.hidden = false;
    document.body.classList.add("source-editor-mode");
    editor.classList.add("is-fullscreen");
    openButton.setAttribute("aria-expanded", "true");
    modeLabel.textContent = "Read only";
    modeButton.setAttribute("aria-pressed", "false");
    hint.textContent = "Tap the code or Keyboard to type · Swipe to scroll";
    window.scrollTo(0, 0);
    syncViewport();
    focusKeyboard();
    sourceArea.scrollTop = top;
    sourceArea.scrollLeft = left;
    updateHeading();
  });

  modeButton.addEventListener("click", () => setReading(!reading));
  keyboardButton.addEventListener("click", () => {
    if (reading) setReading(false);
    else focusKeyboard();
  });
  // While the read-only pane coasts, Chromium on touch devices can
  // deliver a complete tap to Keyboard without generating a click. Keep
  // focus in that user gesture. Ignore drags, long presses and pinches.
  let keyboardTap: { id: number; time: number } | null = null;
  keyboardButton.addEventListener("touchstart", event => {
    keyboardTap = reading && event.touches.length === 1
      ? { id: event.touches[0].identifier, time: event.timeStamp } : null;
  }, { passive: true });
  const cancelKeyboardTap = () => { keyboardTap = null; };
  keyboardButton.addEventListener("touchmove", cancelKeyboardTap, { passive: true });
  keyboardButton.addEventListener("touchcancel", cancelKeyboardTap, { passive: true });
  keyboardButton.addEventListener("touchend", event => {
    const tap = keyboardTap;
    keyboardTap = null;
    if (!tap || !opened || !reading || event.touches.length ||
        event.changedTouches[0]?.identifier !== tap.id || event.timeStamp - tap.time > 450) return;
    if (event.cancelable) event.preventDefault();
    setReading(false);
  }, { passive: false });
  const result = $<HTMLButtonElement>("fullscreen-result");
  let shortcutRevision = 0;
  const clearShortcut = (): void => {
    shortcutRevision++;
    result.hidden = true;
    result.disabled = true;
    result.textContent = "";
    hint.hidden = !opened;
  };
  sourceArea.addEventListener("input", clearShortcut);
  sourceArea.addEventListener("sentinel-source-replaced", clearShortcut);
  document.addEventListener(RELOAD_REQUIRED_EVENT, clearShortcut);
  sourceArea.addEventListener("keydown", async event => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
    event.preventDefault();
    if (!opened) { void runAnalysis(); return; }

    const revision = ++shortcutRevision;
    hint.hidden = true;
    result.disabled = true;
    result.hidden = false;
    result.textContent = "Analyzing locally…";
    await runAnalysis();
    if (revision !== shortcutRevision) return;
    if (resultPanel.dataset.state === "done" && errorMessage.hidden) {
      result.textContent = resultsJump.textContent;
      result.disabled = false;
    } else {
      result.textContent = isReloadRequired() ? "Reload to analyze" :
        !sourceArea.value.trim() ? "Add some code before analyzing." :
        sourceByteLength() > MAX_FILE_BYTES ? "Source exceeds 2 MiB." : "Analysis failed. Close fullscreen for details.";
    }
  });

  const closeFullscreen = (): void => {
    if (!opened) return;
    const previous = reading ? content : sourceArea;
    const top = previous.scrollTop;
    const left = previous.scrollLeft;
    opened = false;
    clearShortcut();
    reading = false;
    content.hidden = true;
    sourceArea.hidden = false;
    toolbar.hidden = true;
    hint.hidden = true;
    topline.hidden = false;
    editor.classList.remove("is-fullscreen", "is-offset-viewport", "is-narrow");
    document.body.classList.remove("source-editor-mode");
    openButton.setAttribute("aria-expanded", "false");
    sourceArea.scrollTop = top;
    sourceArea.scrollLeft = left;
    openButton.focus({ preventScroll: true });
    window.scrollTo(previousPage.x, previousPage.y);
    syncTouchMode();
    content.textContent = "";
    // Drop private filename metadata as well as the retired source snapshot.
    // Reopening the viewer always regenerates both heading fields.
    $("source-fullscreen-name").textContent = "";
    $("source-fullscreen-count").textContent = "";
  };
  result.addEventListener("click", () => {
    if (!opened || result.disabled || resultPanel.dataset.state !== "done") return;
    closeFullscreen();
    showResults();
  });
  closeButton.addEventListener("click", closeFullscreen);
  window.addEventListener("keydown", event => {
    if (opened && event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      closeFullscreen();
    }
  });
}

function setupUnsavedChangesWarning(): void {
  window.addEventListener("beforeunload", (event: BeforeUnloadEvent) => {
    if ((!hasUnsavedChanges || sourceArea.value.length === 0) && !archiveUnsaved && !comparisonUnsaved && !configUnsaved) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

function setupMcpIntegration(): void {
  const button = $("copy-mcp-command") as HTMLButtonElement;
  const status = $("mcp-copy-status");

  button.addEventListener("click", async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API is unavailable in this browser.");
      }
      await writeClipboardText(MCP_SETUP_COMMAND);
      button.textContent = "Copied";
      status.textContent = "Copied. When connected, open a terminal in your project folder and paste the command.";
    } catch (error) {
      button.textContent = error instanceof ClipboardBusyError ? "Copy pending" : "Copy unavailable";
      status.textContent = clipboardFailure(error, "Clipboard access was blocked. Select the command above and copy it manually.");
    }
  });

  const installCommand = $("mcp-offline-install-command");
  const installStatus = $("mcp-offline-install-status");
  const installButton = $<HTMLButtonElement>("copy-mcp-offline-install");
  installCommand.textContent = OFFLINE_MCP_INSTALL_COMMAND;
  installButton.addEventListener("click", async () => {
    try {
      await writeClipboardText(OFFLINE_MCP_INSTALL_COMMAND);
      installButton.textContent = "Copied";
      installStatus.textContent = "Copied. Run this once while online, in a folder outside the project.";
    } catch (error) {
      installStatus.textContent = clipboardFailure(error, "Clipboard access was blocked. Select and copy the install command manually.");
    }
  });

  const versionStatus = $("mcp-offline-version-status");
  $("copy-mcp-offline-versions").addEventListener("click", async () => {
    try {
      await writeClipboardText($("mcp-offline-versions").textContent!);
      versionStatus.textContent = "Copied. Run this in the folder where you ran the install command.";
    } catch (error) {
      versionStatus.textContent = clipboardFailure(error, "Clipboard access was blocked. Select and copy the version check manually.");
    }
  });

  const client = $<HTMLSelectElement>("mcp-offline-client");
  const node = $<HTMLInputElement>("mcp-offline-node");
  const tools = $<HTMLInputElement>("mcp-offline-tools");
  const project = $<HTMLInputElement>("mcp-offline-project");
  const excludes = $<HTMLTextAreaElement>("mcp-offline-excludes");
  const result = $("mcp-offline-config");
  const configStatus = $("mcp-offline-config-status");
  const staleConfigCopy = $("mcp-offline-stale-copy");
  const copy = $<HTMLButtonElement>("copy-mcp-offline-config");
  const download = $<HTMLButtonElement>("download-mcp-offline-config");
  let json = "";
  // Clipboard permission may resolve after an edit, another copy or a download.
  let configAction = 0;
  const updateConfig = (): void => {
    configAction++;
    configRevision++;
    configUnsaved = Boolean(tools.value || project.value || excludes.value || node.value !== node.defaultValue ||
      client.value !== client.options[0].value);
    const built = buildOfflineMcpConfig({ client: client.value, node: node.value, tools: tools.value, project: project.value, excludes: excludes.value });
    json = built.json;
    result.textContent = json || "No configuration yet.";
    copy.disabled = !json;
    download.disabled = !json;
    copy.textContent = "Copy configuration";
    configStatus.textContent = built.error || "Configuration ready. Verify the paths on your device.";
  };
  for (const field of [client, node, tools, project, excludes]) {
    field.addEventListener("input", updateConfig);
    field.addEventListener("change", updateConfig);
  }
  copy.addEventListener("click", async () => {
    if (!json) return;
    const action = ++configAction;
    const text = json;
    try {
      await writeClipboardText(text);
      // Do not suggest the edited scope is already on the clipboard, or
      // replace an error about the current scope with the old copy status.
      staleConfigCopy.hidden = text === json;
      if (action !== configAction) return;
      copy.textContent = "Copied";
      configStatus.textContent = "Copied. Merge the entry into your client configuration.";
    } catch (error) {
      if (action !== configAction) return;
      configStatus.textContent = clipboardFailure(error, "Clipboard access was blocked. Download JSON or select and copy it manually.");
    }
  });
  download.addEventListener("click", () => {
    if (!json) return;
    configAction++;
    const url = URL.createObjectURL(new Blob([json + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "sentinel-ir-local-mcp.json";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    configStatus.textContent = "JSON download requested. Merge the entry into your client configuration.";
  });
  // No automatic storage or network calls: only explicitly copied/downloaded
  // configurations leave this page.
}

function initialize(): void {
  const sha = import.meta.env.VITE_APP_BUILD_SHA;
  $("app-build").textContent = typeof sha === "string" && /^[0-9a-f]{8,40}$/i.test(sha) ? sha.slice(0, 8) : "local";
  setupFullscreenSourceViewer(setupEditorTouchScrolling());
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const sample of examples) {
    let group = groups.get(sample.group);
    if (!group) {
      group = element("optgroup");
      group.label = sample.group;
      groups.set(sample.group, group);
      exampleSelect.append(group);
    }
    const option = element("option", "", sample.title);
    option.value = sample.id;
    group.append(option);
  }
  for (const button of quickExamples) {
    button.addEventListener("click", () => loadExample(button.dataset.example!, true));
  }
  resultsJump.addEventListener("click", () => {
    if (resultPanel.dataset.state === "done") showResults();
    else void runAnalysis(true);
  });
  $("back-to-code").addEventListener("click", () => {
    $("source-title").focus({ preventScroll: true });
    $("source-title").scrollIntoView({ block: "start" });
  });
  exampleSelect.addEventListener("change", () => loadExample(exampleSelect.value));
  languageSelect.addEventListener("change", () => {
    updateSourceMeta();
    if (sourceArea.value.trim()) void runAnalysis();
  });
  let replacingAll = false;
  sourceArea.addEventListener("paste", guardNativePaste);
  sourceArea.addEventListener("beforeinput", () => {
    replacingAll = sourceArea.selectionStart === 0 && sourceArea.selectionEnd === sourceArea.value.length;
  });
  sourceArea.addEventListener("input", () => {
    sourceRevision++;
    clearPasteStatus();
    clearError();
    hasUserSource = true;
    hasUnsavedChanges = true;
    // Keep the original file context on in-place edits (notably Cargo build.rs).
    // If the entire buffer is replaced, start fresh and auto-detect the new text.
    if (replacingAll || !sourceArea.value) {
      fileName = null;
      $("file-name").textContent = "untitled";
    }
    // Chromium and WebKit may send two input events for one multiline edit.
    replacingAll = false;
    selectExample("");
    markAnalysisStale();
  });
  analyzeButton.addEventListener("click", () => {
    void runAnalysis(window.matchMedia("(max-width: 980px)").matches);
  });
  $("cancel-analysis").addEventListener("click", () => {
    if (resultPanel.dataset.state !== "running") return;
    markAnalysisStale();
    $("result-meta").textContent = "Analysis canceled. Your source is unchanged.";
  });
  $("paste-code").addEventListener("click", () => { void pasteCode(); });
  $("copy-ir").addEventListener("click", () => { void copyCompactIr(); });

  setupTabs();
  setupFileLoading();
  setupInstallExperience();
  setupNetworkAndUpdates();
  setupLocalModelPicker();
  setupUnsavedChangesWarning();
  $("enable-mcp").addEventListener("click", () => requestPermission("mcp", () => {
    setupMcpIntegration();
    $("mcp-gate").hidden = true;
    document.querySelector<HTMLElement>(".mcp-integration")!.hidden = false;
    $("copy-mcp-command").focus();
  }));
  localAi = setupLocalAi();
  const inventory = setupArchiveInventory(BASE_URL, unsaved => {
    archiveUnsaved = unsaved;
    archiveRevision++;
  }, signalLabels, () => sourceRevision, openArchiveSource, verifyReadyAfterFailure);

  openArchive = inventory.openArchive;
  setupAssistant(inventory.snapshot);
  setupArchiveComparison(verifyReadyAfterFailure, unsaved => {
    comparisonUnsaved = unsaved;
    archiveRevision++;
  });
  loadExample(examples[0].id);
}

initialize();
