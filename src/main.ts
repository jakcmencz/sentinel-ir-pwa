import "./style.css";
import { examples } from "./examples";
import { registerSW } from "virtual:pwa-register";
import { attemptServiceWorkerUpdate } from "./update.js";

type RiskSignal = { signal: string; line: number; evidence?: string };
type CompactIr = {
  analysisStatus?: string;
  world?: { risk?: string };
  facts?: Record<string, unknown>;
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
};
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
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
const errorMessage = $("error-message");
const pending = new Map<number, PendingRequest>();

let worker: Worker | null = null;
let sequence = 0;
let activeRun = 0;
let fileName: string | null = null;
let currentCompact: CompactIr | null = null;
let hasUserSource = false;
let hasUnsavedChanges = false;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | null = null;

const signalLabels: Record<string, string> = {
  unsafe_deserialization: "Unsafe deserialization",
  process_spawn: "Starts a process",
  child_process_import: "Imports a process-spawning module",
  dynamic_code: "Dynamic code execution",
  destructive_fs: "Destructive file operation",
  disk_write: "Writes to disk",
  outbound_http: "Outbound HTTP request",
  outbound_network: "Outbound network activity",
  inbound_http: "Exposes an HTTP route",
  crypto_use: "Cryptography",
  secret_comparison: "Compares a secret",
  secret_access: "Reads a secret",
  process_exit: "Exits the process",
  credential_read: "Reads a credential file",
  credential_exfiltration: "Credential read plus outbound activity",
  env_exfiltration: "Environment data sent outside the app",
  secrets_dump: "Collects multiple secrets",
  secret_to_log: "Writes a secret to a log",
  secret_to_network: "Sends a secret over the network",
  suspicious_text: "Instruction-like text in source metadata",
  native_code: "Native code or foreign-function interface",
  pipe_to_shell: "Pipes content into a shell",
  reverse_shell: "Possible reverse shell",
  dns_exfiltration: "Possible DNS exfiltration"
};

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
  for (const request of pending.values()) request.reject(new Error(message));
  pending.clear();
}

function createWorker(): Worker {
  const url = new URL(BASE_URL + "worker.js", window.location.origin);
  const instance = new Worker(url, { name: "sentinel-ir-analysis" });

  instance.onmessage = (event: MessageEvent<WorkerReply>) => {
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
    rejectPending(event.message || "The analysis worker stopped.");
    instance.terminate();
    if (worker === instance) worker = null;
    showError(event.message || "The analysis worker stopped.");
  };
  return instance;
}

function cancelPreviousAnalysis(): void {
  // A completed worker can keep its initialized WASM parser for the next run.
  // Replace it only when an analysis request is still in flight.
  if (!worker || pending.size === 0) return;
  worker.terminate();
  worker = null;
  rejectPending("Analysis was replaced by a newer request.");
}

function analyzeInWorker(source: string, language: string, target?: string): Promise<AnalysisResult> {
  const activeWorker = worker || (worker = createWorker());
  const id = ++sequence;
  const options: Record<string, string> = { language };
  if (target) options.target = target;

  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    activeWorker.postMessage({ type: "analyze", id, source, options });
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
  if (/^\s*(?:use\s+[\w:]+|fn\s+\w+\s*\()/m.test(source)) return "rust";
  if (/<\/?[A-Za-z][\w.]*(?:\s|>|\/)/.test(source) || /return\s*\(?\s*<[A-Za-z]/.test(source)) return "tsx";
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
  $("source-count").textContent = lineCount + " lines · " + bytes.toLocaleString() + " bytes";
  $("editor-language").textContent = chooseLanguage().toUpperCase();

  const limitWarning = $("source-limit-warning");
  limitWarning.hidden = !tooLarge;
  limitWarning.textContent = tooLarge
    ? "This source is " + bytes.toLocaleString() + " bytes. The analysis limit is 2 MiB. Shorten the source before analyzing."
    : "";

  if (!analyzeButton.classList.contains("is-busy")) {
    analyzeButton.disabled = tooLarge;
  }
}

function markAnalysisStale(): void {
  const wasRunning = resultPanel.dataset.state === "running";
  if (wasRunning) {
    activeRun++;
    cancelPreviousAnalysis();
    analyzeButton.disabled = false;
    analyzeButton.classList.remove("is-busy");
    analyzeButton.querySelector("span:first-child")!.textContent = "Analyze locally";
  }

  if (currentCompact || wasRunning || resultPanel.dataset.state === "stale") {
    currentCompact = null;
    ($("copy-ir") as HTMLButtonElement).disabled = true;
    $("stale-warning").hidden = false;
    $("result-meta").textContent = "Source changed · run analysis again to refresh these results.";
    const pill = $("risk-pill");
    pill.textContent = "Out of date";
    pill.className = "risk-pill";
    resultPanel.dataset.state = "stale";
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

function renderSignals(signals: RiskSignal[]): void {
  const list = $("signals-list");
  list.replaceChildren();
  $("signal-count").textContent = String(signals.length);
  $("no-signals").hidden = signals.length > 0;
  $("no-signals").querySelector("strong")!.textContent = "No risk signals reported";
  $("no-signals").querySelector("p")!.textContent = "This is static analysis, not proof that the code is safe.";
  const sourceLines = sourceArea.value.split("\n");

  for (const signal of signals) {
    const line = Number(signal.line) || 1;
    const item = element("li", "signal-item");
    const button = element("button", "signal-button");
    button.type = "button";
    button.setAttribute("aria-label", "Jump to line " + line);

    const heading = element("span", "signal-heading");
    heading.append(
      element("strong", "signal-label", displaySignalName(signal.signal)),
      element("span", "signal-line", "Line " + line)
    );
    button.append(
      heading,
      element("code", "signal-evidence", signal.evidence || signal.signal),
      element("span", "signal-snippet", (sourceLines[line - 1] || "").trim())
    );
    button.addEventListener("click", () => jumpToLine(line));
    item.append(button);
    list.append(item);
  }
}

function renderFacts(compact: CompactIr): void {
  const list = $("facts-list");
  list.replaceChildren();
  const facts = compact.facts || {};
  const rows: Array<[string, unknown]> = [
    ["Routes", facts.routes],
    ["Imports", facts.imports],
    ["Exports", facts.exports],
    ["Environment variables", facts.env],
    ["Operations", facts.operations],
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

  if (!list.childElementCount) list.append(element("div", "empty-facts", "No facts were extracted from this source."));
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
}

function jumpToLine(line: number): void {
  const rows = sourceArea.value.split("\n");
  if (line < 1 || line > rows.length) return;
  let start = 0;
  for (let index = 0; index < line - 1; index++) start += rows[index].length + 1;
  sourceArea.focus();
  sourceArea.setSelectionRange(start, start + rows[line - 1].length);
  const lineHeight = Number.parseFloat(getComputedStyle(sourceArea).lineHeight) || 22;
  sourceArea.scrollTop = Math.max(0, (line - 3) * lineHeight);
}

async function runAnalysis(): Promise<void> {
  const source = sourceArea.value;
  const bytes = sourceByteLength(source);
  clearError();

  if (bytes > MAX_FILE_BYTES) {
    showError("Analysis not started. The source exceeds the 2 MiB limit (" + bytes.toLocaleString() + " bytes).");
    $("result-meta").textContent = "Source is too large. Reduce it below 2 MiB to analyze.";
    resultPanel.dataset.state = currentCompact || !$("stale-warning").hidden ? "stale" : "error";
    analyzeButton.disabled = true;
    return;
  }

  const token = ++activeRun;
  cancelPreviousAnalysis();
  $("stale-warning").hidden = true;
  currentCompact = null;
  ($("copy-ir") as HTMLButtonElement).disabled = true;
  analyzeButton.disabled = true;
  analyzeButton.classList.add("is-busy");
  analyzeButton.querySelector("span:first-child")!.textContent = "Analyzing locally…";
  resultPanel.dataset.state = "running";
  $("result-meta").textContent = "Parsing source with WebAssembly…";
  const riskPill = $("risk-pill");
  riskPill.textContent = "Analyzing";
  riskPill.className = "risk-pill risk-idle";
  $("no-signals").hidden = false;
  $("no-signals").querySelector("strong")!.textContent = "Analysis in progress";
  $("no-signals").querySelector("p")!.textContent = "Your source is being parsed locally. It is not executed.";
  $("signals-list").replaceChildren();
  $("signal-count").textContent = "0";
  $("facts-list").replaceChildren(element("div", "empty-facts", "Extracting facts…"));
  $("ir-output").textContent = "Analysis in progress…";
  $("source-bytes").textContent = bytes.toLocaleString() + " bytes";
  $("ir-bytes").textContent = "—";
  $("size-note").textContent = "The compact representation will appear when analysis finishes.";
  $("incomplete-warning").hidden = true;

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
    const pill = $("risk-pill");
    pill.textContent = risk;
    pill.className = "risk-pill " + (risk === "unknown" ? "risk-idle" : "risk-" + risk);

    renderSignals(result.full.facts?.riskSignals || []);
    renderFacts(result.compact);

    const compactJson = JSON.stringify(result.compact, null, 2);
    $("ir-output").textContent = compactJson;
    ($("copy-ir") as HTMLButtonElement).disabled = false;
    renderSize(source, JSON.stringify(result.compact));

    const lineCount = source.length ? source.split("\n").length : 0;
    $("result-meta").textContent = language.toUpperCase() + " · " + lineCount + " lines · " + bytes.toLocaleString() + " bytes";
    const incomplete = result.compact.analysisStatus !== "complete";
    const warning = $("incomplete-warning");
    warning.hidden = !incomplete;
    const reason = result.compact.facts?.reason;
    warning.textContent = incomplete
      ? "INCOMPLETE ANALYSIS. " + (typeof reason === "string" ? reason : "The parser could not fully analyze this source.") + " An incomplete result is not proof that the code is safe."
      : "";
    resultPanel.dataset.state = "done";
    document.documentElement.dataset.analysis = "done";
  } catch (error) {
    if (token !== activeRun) return;
    currentCompact = null;
    ($("copy-ir") as HTMLButtonElement).disabled = true;
    resultPanel.dataset.state = "error";
    const failedPill = $("risk-pill");
    failedPill.textContent = "Unknown";
    failedPill.className = "risk-pill risk-idle";
    $("no-signals").hidden = false;
    $("no-signals").querySelector("strong")!.textContent = "Analysis did not finish";
    $("no-signals").querySelector("p")!.textContent = "No findings are available because the parser failed.";
    $("facts-list").replaceChildren(element("div", "empty-facts", "Facts are unavailable."));
    $("ir-output").textContent = "No compact IR is available because analysis did not finish.";
    $("ir-bytes").textContent = "—";
    $("incomplete-warning").hidden = true;
    showError("Analysis failed: " + (error instanceof Error ? error.message : String(error)));
    $("result-meta").textContent = "The analysis did not complete.";
  } finally {
    if (token === activeRun) {
      analyzeButton.disabled = sourceByteLength() > MAX_FILE_BYTES;
      analyzeButton.classList.remove("is-busy");
      analyzeButton.querySelector("span:first-child")!.textContent = "Analyze locally";
    }
  }
}

function confirmSourceReplacement(): boolean {
  if (!hasUserSource || sourceArea.value.length === 0) return true;
  return window.confirm("Replace the source currently in the editor? Unsaved changes will be lost.");
}

function loadExample(id: string): void {
  const sample = examples.find(item => item.id === id);
  if (!sample) return;
  if (!confirmSourceReplacement()) {
    exampleSelect.value = "";
    return;
  }
  sourceArea.value = sample.source;
  hasUserSource = false;
  hasUnsavedChanges = false;
  languageSelect.value = "auto";
  setFileName(sample.fileName);
  clearError();
  void runAnalysis();
}

async function loadFile(file?: File): Promise<void> {
  if (!file) return;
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
    sourceArea.value = await file.text();
    hasUserSource = true;
    hasUnsavedChanges = false;
    exampleSelect.value = "";
    languageSelect.value = "auto";
    setFileName(file.name);
    clearError();
    void runAnalysis();
  } catch {
    showError("The selected file could not be read.");
  }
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
  const button = $("copy-ir") as HTMLButtonElement;
  try {
    await navigator.clipboard.writeText(JSON.stringify(currentCompact, null, 2));
    button.textContent = "Copied";
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("ir-output"));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    button.textContent = "Selected";
  }
  window.setTimeout(() => { button.textContent = "Copy JSON"; }, 1400);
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

async function refreshOfflineStatus(): Promise<void> {
  const badge = $("offline-status");
  if (!("serviceWorker" in navigator) || !("caches" in window)) {
    badge.dataset.cache = "unsupported";
    badge.lastElementChild!.textContent = "Offline cache unavailable";
    return;
  }

  const assets = [
    "index.html", "manifest.webmanifest", "worker.js", "tree-sitter.wasm",
    "icon.svg", "icon-maskable.svg", "icon-192.png", "icon-512.png", "apple-touch-icon.png",
    "licenses/index.html",
    "wasm/tree-sitter-javascript.wasm",
    "wasm/tree-sitter-typescript.wasm",
    "wasm/tree-sitter-tsx.wasm",
    "wasm/tree-sitter-python.wasm",
    "wasm/tree-sitter-rust.wasm"
  ];
  const appShellAssets = [
    document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src"),
    ...Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')).map(link => link.getAttribute("href"))
  ].filter((value): value is string => Boolean(value));

  try {
    const requiredUrls = [
      ...assets.map(asset => new URL(BASE_URL + asset, window.location.origin)),
      ...appShellAssets.map(asset => new URL(asset, window.location.href))
    ];
    const checks = await Promise.all(requiredUrls.map(url => caches.match(url, { ignoreSearch: true })));
    const ready = Boolean(navigator.serviceWorker.controller) && checks.every(Boolean);
    badge.dataset.cache = ready ? "ready" : "checking";
    badge.lastElementChild!.textContent = ready
      ? "Offline ready"
      : navigator.onLine ? "Caching offline files" : "Offline cache incomplete";
  } catch {
    badge.dataset.cache = "checking";
    badge.lastElementChild!.textContent = "Preparing offline cache";
  }
}

function setupNetworkAndUpdates(): void {
  const network = $("network-status");
  const refreshNetwork = () => {
    const online = navigator.onLine;
    network.dataset.state = online ? "online" : "offline";
    network.lastElementChild!.textContent = online ? "Online" : "Offline";
  };

  const refreshConnection = () => {
    refreshNetwork();
    void refreshOfflineStatus();
  };

  window.addEventListener("online", refreshConnection);
  window.addEventListener("offline", refreshConnection);
  refreshNetwork();

  window.addEventListener("load", () => { void refreshOfflineStatus(); });
  navigator.serviceWorker?.addEventListener("controllerchange", () => { void refreshOfflineStatus(); });

  updateServiceWorker = registerSW({
    immediate: true,
    onOfflineReady() { void refreshOfflineStatus(); },
    onNeedRefresh() { $("update-button").hidden = false; },
    onRegisterError(error) {
      showError("Service worker registration failed: " + (error instanceof Error ? error.message : String(error)));
    },
    onRegisteredSW() {
      window.setTimeout(() => { void refreshOfflineStatus(); }, 500);
    }
  });

  $("update-button").addEventListener("click", async () => {
    if (!updateServiceWorker) return;
    const button = $("update-button") as HTMLButtonElement;
    if (hasUserSource && sourceArea.value.trim() && !window.confirm("Update and reload Sentinel-IR now? Your current source code is not saved and will be lost.")) return;
    button.disabled = true;
    button.textContent = "Updating…";
    await attemptServiceWorkerUpdate(
      () => updateServiceWorker!(true),
      error => {
        button.disabled = false;
        button.textContent = "Retry update";
        showError("Update failed: " + (error instanceof Error ? error.message : String(error)));
      }
    );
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
 * Translate a one-finger drag into scrolling only while the page is zoomed.
 * Pinch zoom remains browser-owned; multi-touch sequences are never consumed.
 */
function enableZoomedTouchPan(
  target: HTMLElement,
  isEnabled: () => boolean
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
      startedAt: Date.now(),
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
      if (Date.now() - activeTouch.startedAt > 450) {
        activeTouch = null;
        return;
      }
      if (Math.hypot(deltaX, deltaY) < 6) return;
      activeTouch.dragging = true;
    }

    if (event.cancelable) event.preventDefault();
    target.scrollTop += deltaY;
    target.scrollLeft += deltaX;
    activeTouch.x = touch.clientX;
    activeTouch.y = touch.clientY;
  }, { passive: false });

  const reset = (): void => { activeTouch = null; };
  target.addEventListener("touchend", event => {
    if (event.touches.length === 0 || event.touches.length > 1) reset();
  }, { passive: true });
  target.addEventListener("touchcancel", reset, { passive: true });
}

function setupZoomedEditorTouchScrolling(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;

  const isEditorZoomed = (): boolean =>
    viewport.scale > 1.01 && document.activeElement === sourceArea;

  const syncZoomedTouchMode = (): void => {
    sourceArea.classList.toggle("is-zoomed", isEditorZoomed());
  };

  enableZoomedTouchPan(sourceArea, isEditorZoomed);
  sourceArea.addEventListener("focus", syncZoomedTouchMode);
  sourceArea.addEventListener("blur", syncZoomedTouchMode);
  viewport.addEventListener("resize", syncZoomedTouchMode);
  syncZoomedTouchMode();
}

function setupFullscreenSourceViewer(): void {
  const dialog = $("source-fullscreen-dialog") as HTMLDialogElement;
  const content = $("source-fullscreen-content") as HTMLPreElement;
  const openButton = $("editor-fullscreen-button") as HTMLButtonElement;
  const closeButton = $("source-fullscreen-close") as HTMLButtonElement;
  const editButton = $("source-fullscreen-edit") as HTMLButtonElement;
  const viewport = window.visualViewport;

  const syncZoomedViewerMode = (): void => {
    content.classList.toggle("is-zoomed", Boolean(viewport && viewport.scale > 1.01));
  };

  enableZoomedTouchPan(
    content,
    () => Boolean(viewport && viewport.scale > 1.01 && dialog.open)
  );
  viewport?.addEventListener("resize", syncZoomedViewerMode);
  const refreshViewer = (): void => {
    const source = sourceArea.value;
    content.textContent = source || "// No source code loaded.";
    $("source-fullscreen-name").textContent = $("file-name").textContent || "untitled";
    const lineCount = source.length === 0 ? 0 : source.split("\n").length;
    $("source-fullscreen-count").textContent =
      lineCount.toLocaleString() + (lineCount === 1 ? " line" : " lines");
  };

  openButton.addEventListener("click", () => {
    refreshViewer();
    content.scrollTop = 0;
    content.scrollLeft = 0;
    if (!dialog.open) dialog.showModal();
    syncZoomedViewerMode();
    content.focus({ preventScroll: true });
  });

  closeButton.addEventListener("click", () => dialog.close());
  editButton.addEventListener("click", () => {
    dialog.close();
    sourceArea.focus();
  });
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
}

function setupUnsavedChangesWarning(): void {
  window.addEventListener("beforeunload", (event: BeforeUnloadEvent) => {
    if (!hasUnsavedChanges || sourceArea.value.length === 0) return;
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
      await navigator.clipboard.writeText(MCP_SETUP_COMMAND);
      button.textContent = "Copied";
      status.textContent = "Copied. Open a terminal in your project folder and paste the command.";
    } catch {
      button.textContent = "Copy unavailable";
      status.textContent = "Clipboard access was blocked. Select the command above and copy it manually.";
    }
  });
}

function initialize(): void {
  setupZoomedEditorTouchScrolling();
  setupFullscreenSourceViewer();
  for (const sample of examples) {
    const option = element("option", "", sample.title);
    option.value = sample.id;
    exampleSelect.append(option);
  }
  exampleSelect.addEventListener("change", () => loadExample(exampleSelect.value));
  languageSelect.addEventListener("change", () => {
    updateSourceMeta();
    if (sourceArea.value.trim()) void runAnalysis();
  });
  sourceArea.addEventListener("input", () => {
    hasUserSource = true;
    hasUnsavedChanges = true;
    fileName = null;
    exampleSelect.value = "";
    $("file-name").textContent = "untitled";
    markAnalysisStale();
  });
  sourceArea.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void runAnalysis();
    }
  });
  analyzeButton.addEventListener("click", () => { void runAnalysis(); });
  $("copy-ir").addEventListener("click", () => { void copyCompactIr(); });

  setupTabs();
  setupFileLoading();
  setupInstallExperience();
  setupNetworkAndUpdates();
  setupUnsavedChangesWarning();
  setupMcpIntegration();

  exampleSelect.value = examples[0].id;
  loadExample(examples[0].id);
}

initialize();
