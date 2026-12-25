import { writeClipboardText, clipboardFailure } from "./clipboard";
// The browser's native, on-device Prompt API is optional. No polyfill, fetch,
// model download, or external provider is used. Keep the existing CSP intact.
type BrowserSession = {
  prompt(text: string, options: { signal: AbortSignal }): Promise<string>;
  destroy(): void;
};
type ModelOptions = {
  expectedInputs: { type: "text"; languages: string[] }[];
  expectedOutputs: { type: "text"; languages: string[] }[];
};
type BrowserModel = {
  availability(options: ModelOptions): Promise<string>;
  create(options: ModelOptions & { signal: AbortSignal; monitor?: (monitor: EventTarget) => void }): Promise<BrowserSession>;
};
const MODEL_OPTIONS: ModelOptions = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }]
};
type Finding = { signal: string; line: number };
type Report = {
  analysisStatus?: string;
  world?: { risk?: string };
  facts?: { parseError?: { line?: number; column?: number } };
};
const MAX_SIGNALS = 30;
const MAX_SELECTION_BYTES = 512;
const MAX_FOCUS = 5;
const TIMEOUT = 45_000;
const CHECK_TIMEOUT = 3000;

function model(): BrowserModel | undefined {
  const api = (globalThis as typeof globalThis & { LanguageModel?: BrowserModel }).LanguageModel;
  return api && typeof api.availability === "function" && typeof api.create === "function" ? api : undefined;
}

function position(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_097_153 ? value : undefined;
}

// Only fixed rule IDs and numeric positions cross the model boundary. The IR,
// evidence strings, file names, imports, raw code and literal values can contain
// secrets or instructions; none are included. Unknown rule IDs are counted only.
export function explanationSummary(report: Report, signals: Finding[], language: string, rules: Readonly<Record<string, string>>) {
  const recognized = [];
  let unknown = 0;
  for (const signal of signals) {
    if (!Object.hasOwn(rules, signal.signal)) { unknown++; continue; }
    if (recognized.length < MAX_SIGNALS) recognized.push({ id: recognized.length + 1, rule: signal.signal, label: rules[signal.signal], line: position(signal.line) });
  }
  const parseError = report.facts?.parseError;
  return {
    language: ["javascript", "typescript", "tsx", "python", "rust"].includes(language) ? language : "unknown",
    status: report.analysisStatus === "complete" ? "complete" : "incomplete",
    risk: ["low", "medium", "high", "critical"].includes(report.world?.risk || "") ? report.world!.risk! : "unknown",
    parseLocation: parseError ? { line: position(parseError.line), column: position(parseError.column) } : undefined,
    totalSignals: signals.length,
    omittedSignals: signals.length - recognized.length,
    unknownSignalCount: unknown,
    signals: recognized
  };
}
type Summary = ReturnType<typeof explanationSummary>;

// The copyable prompt is intended for a separately chosen trusted model.
// It contains only the same bounded data, but its external responses cannot
// be constrained by Sentinel.
export function explanationPrompt(report: Report, signals: Finding[], language: string, rules: Readonly<Record<string, string>>): string {
  const summary=explanationSummary(report,signals,language,rules);
  return "Explain this static-analysis summary in plain English, in at most 5 short bullets. " +
    "Describe reported findings, their line numbers and cautious next checks. " +
    "Do not invent code, causes, fixes, or missing findings. This is not a security verdict; " +
    "low risk or no signals never proves safety, and incomplete analysis may miss risks. " +
    "If insufficient evidence, say so. Do not request secrets, credentials, commands, links, downloads or permissions. No tool use or code execution.\n\n" + JSON.stringify(summary, null, 2);
}

// The native model is not a trusted author. It may choose a few existing
// finding IDs, but cannot supply sentences, links, commands, rule names, risk
// levels or new facts. Never display raw model output, even as plaintext.
export function browserSelectionPrompt(summary: Summary): string {
  return "Select up to five existing finding IDs to review first. Prefer serious findings; do not omit a finding to claim safety. " +
    "Reply with a single JSON object with exactly one key focus, an array of distinct numeric IDs from the summary. " +
    "If there are no findings, return {\"focus\":[]}. No prose, Markdown, commands, links, tools, or other keys.\n\n"+
    JSON.stringify(summary,null,2);
}
export function parseSelection(value: unknown, summary: Summary): number[] | undefined {
  if(typeof value!=="string" || value.length>MAX_SELECTION_BYTES)return undefined;
  // JSON.parse collapses duplicate keys and rounds high-precision fractions.
  // This protocol needs only one literal field and a list of integer IDs.
  const compact = value.replace(/[ \t\r\n]/g, "");
  if (!/^\{"focus":\[(?:[0-9]+(?:,[0-9]+)*)?\]\}$/.test(compact)) return undefined;
  try{
    const parsed:unknown=JSON.parse(value);
    if(!parsed || typeof parsed!=="object" || Array.isArray(parsed) || Object.keys(parsed).length!==1 || !Object.hasOwn(parsed,"focus"))return undefined;
    const focus=(parsed as {focus:unknown}).focus;
    if(!Array.isArray(focus)||focus.length>MAX_FOCUS||(!focus.length&&summary.signals.length>0))return undefined;
    const valid=new Set(summary.signals.map(signal=>signal.id));
    if(!focus.every(id=>typeof id==="number"&&Number.isSafeInteger(id)&&valid.has(id))||new Set(focus).size!==focus.length)return undefined;
    return focus;
  }catch{return undefined;}
}
export function renderSelection(summary:Summary,focus?:number[]):string {
  const chosen=focus || summary.signals.slice(0,MAX_FOCUS).map(signal=>signal.id);
  const lines=[
    summary.status==="complete" ? "Analysis complete. Reported risk: "+summary.risk.toUpperCase()+"." :
      "Analysis incomplete. Engine hint: "+summary.risk.toUpperCase()+". Risks may be missing."
  ];
  if(summary.parseLocation?.line)lines.push("Parser location: line "+summary.parseLocation.line+
    (summary.parseLocation.column ? ", column "+summary.parseLocation.column : "")+".");
  for(const id of chosen){
    const finding=summary.signals.find(signal=>signal.id===id);
    if(finding)lines.push("• "+finding.label+(finding.line ? " (line "+finding.line+")" : "")+". Inspect the original finding locally.");
  }
  if(!summary.totalSignals)lines.push("No risk signals reported. This does not establish safety.");
  else if(summary.totalSignals>chosen.length)lines.push("Review all "+summary.totalSignals+" reported signals in the Signals tab; "+
    (summary.totalSignals-chosen.length)+" not shown in this short review.");
  lines.push("Never disclose credentials, run commands, or grant access based on an AI explanation. Static analysis is not a security verdict.");
  return lines.join("\n");
}

function bounded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Canceled", "AbortError"));
    };
    if (signal.aborted) { pending.catch(() => {}); abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function cleanup(session?: BrowserSession): void {
  try { session?.destroy(); } catch { /* Optional model failure must not affect Sentinel. */ }
}

export function setupLocalAi() {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const badge = $("local-ai-status");
  const section = $<HTMLDetailsElement>("local-ai");
  const explain = $<HTMLButtonElement>("local-ai-explain");
  const cancel = $<HTMLButtonElement>("local-ai-cancel");
  const copy = $<HTMLButtonElement>("local-ai-copy");
  const refresh = $<HTMLButtonElement>("local-ai-check");
  const status = $("local-ai-message");
  const availabilityNote = $("local-ai-availability");
  const preview = $("local-ai-preview");
  const output = $("local-ai-output");
  let availability = "checking";
  let checkId = 0;
  let revision = 0;
  let prompt = "";
  let summary: Summary | undefined;
  let active: AbortController | undefined;
  let activeSession: BrowserSession | undefined;

  function setAvailability(state: string) {
    availability = state;
    badge.dataset.state = state;
    badge.querySelector("span:last-child")!.textContent = ({
      available: "Browser AI ready", downloadable: "Browser AI not downloaded", downloading: "Browser AI downloading",
      unavailable: "Browser AI unavailable", checking: "Checking browser AI"
    } as Record<string, string>)[state] || "Browser AI unavailable";
    availabilityNote.textContent = ({
      available: "Browser model reports ready. Select Explain to generate an advisory explanation.",
      downloadable: "The browser model is not downloaded. Sentinel will not download it for you. Copy the prompt to an existing trusted local model instead.",
      downloading: "The browser reports a model download in progress. Sentinel does not wait for or depend on it. Check again when ready.",
      unavailable: "No available browser model on this device. Local code analysis still works; use Copy offline AI prompt.",
      checking: "Checking browser model availability…"
    } as Record<string, string>)[state] || "No available browser model.";
    explain.disabled = !prompt || state !== "available" || Boolean(active);
  }

  async function check() {
    const id = ++checkId;
    setAvailability("checking");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT);
    try {
      const api = model();
      const state = api ? await bounded(api.availability(MODEL_OPTIONS), controller.signal) : "unavailable";
      if (id === checkId) setAvailability(["available", "downloadable", "downloading"].includes(state) ? state : "unavailable");
    } catch {
      if (id === checkId) setAvailability("unavailable");
    } finally { clearTimeout(timer); }
  }

  function stop(message?: string) {
    const controller = active;
    active = undefined;
    controller?.abort();
    cleanup(activeSession);
    activeSession = undefined;
    cancel.hidden = true;
    explain.disabled = !prompt || availability !== "available";
    if (message) status.textContent = message;
  }

  function reset() {
    revision++;
    prompt = "";
    summary=undefined;
    stop();
    section.hidden = true;
    section.open = false;
    copy.disabled = true;
    preview.textContent = "";
    output.textContent = "";
    output.hidden = true;
    status.textContent = "";
  }

  function setReport(report: Report, signals: Finding[], language: string, rules: Readonly<Record<string, string>>) {
    reset();
    summary=explanationSummary(report,signals,language,rules);
    prompt = explanationPrompt(report, signals, language, rules);
    preview.textContent = prompt;
    section.hidden = false;
    copy.disabled = false;
    explain.disabled = availability !== "available";
    status.textContent = "Optional. Only the rule summary and line numbers are used; no source or evidence text.";
  }

  async function generate() {
    if (!summary || !prompt || active || availability !== "available") return;
    const currentSummary=summary;
    const input = browserSelectionPrompt(currentSummary);
    const id = revision;
    const controller = new AbortController();
    active = controller;
    cancel.hidden = false;
    explain.disabled = true;
    output.hidden = true;
    output.textContent = "";
    status.textContent = "Checking the installed browser model…";
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    let session: BrowserSession | undefined;
    const isCurrent = () => active === controller && revision === id;
    try {
      const api = model();
      // Recheck just before creation: the browser can evict its model.
      if (!api || await bounded(api.availability(MODEL_OPTIONS), controller.signal) !== "available") {
        if (isCurrent()) status.textContent = "Browser model is not ready. No download requested; use the copyable prompt instead.";
        void check();
        return;
      }
      if (!isCurrent() || controller.signal.aborted) return;
      // The spec emits 0 then 1 even for an installed model. Abort only
      // on intermediate download progress or a changed availability at 0.
      // Browser-managed downloads are outside the application's control.
      const progressChecks: Promise<void>[] = [];
      const creating = api.create({ ...MODEL_OPTIONS, signal: controller.signal, monitor: monitor => {
        monitor.addEventListener("downloadprogress", event => {
          const loaded = (event as ProgressEvent).loaded;
          if (loaded > 0 && loaded < 1) controller.abort();
          else if (loaded === 0 && !controller.signal.aborted) {
            progressChecks.push(Promise.resolve().then(() => api.availability(MODEL_OPTIONS)).then(state => {
              if (isCurrent() && state !== "available") controller.abort();
            }, () => { if (isCurrent()) controller.abort(); }));
          }
        });
      } });
      // Some engines may resolve after an abort. Always release late sessions.
      creating.then(value => { if (!isCurrent() || controller.signal.aborted) cleanup(value); }, () => {});
      session = await bounded(creating, controller.signal);
      if (!isCurrent() || controller.signal.aborted) { cleanup(session); return; }
      activeSession = session;
      await bounded(Promise.all(progressChecks),controller.signal);
      if (!isCurrent() || controller.signal.aborted) return;
      if(await bounded(api.availability(MODEL_OPTIONS),controller.signal)!=="available"){
        controller.abort();
        throw new DOMException("Model no longer available","AbortError");
      }
      if (!isCurrent() || controller.signal.aborted) return;
      status.textContent = "Generating on-device explanation…";
      const result = await bounded(session.prompt(input, { signal: controller.signal }), controller.signal);
      if (!isCurrent() || controller.signal.aborted) return;
      const focus=parseSelection(result,currentSummary);
      output.textContent=renderSelection(currentSummary,focus);
      output.hidden=false;
      status.textContent=focus ? "Local AI prioritized existing findings. Sentinel renders only existing rule metadata." :
        "Model response rejected. Showing a deterministic Sentinel review instead; no model text displayed.";
    } catch {
      if (isCurrent()) status.textContent = controller.signal.aborted
        ? "Explanation canceled or timed out. Your analysis is unchanged."
        : "Browser AI could not explain this result. Your analysis is unchanged; copy the prompt instead.";
    } finally {
      clearTimeout(timer);
      if (isCurrent()) {
        // stop() owns any registered session; an aborted creation is handled above.
        stop();
      }
    }
  }

  explain.addEventListener("click", () => { void generate(); });
  cancel.addEventListener("click", () => stop("Explanation canceled. Your analysis is unchanged."));
  refresh.addEventListener("click", () => { void check(); });
  copy.addEventListener("click", async () => {
    const id = revision;
    if (!prompt) return;
    try {
      await writeClipboardText(prompt);
      if (id === revision) status.textContent = "Prompt copied. Paste into your trusted offline model.";
    } catch (error) {
      if (id === revision) {
        (preview.closest("details") as HTMLDetailsElement).open = true;
        status.textContent = clipboardFailure(error, "Clipboard unavailable. Select and copy the prompt below.");
      }
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !active) void check();
  });
  void check();
  return { reset, setReport };
}
