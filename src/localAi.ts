import { writeClipboardText, clipboardFailure } from "./clipboard";
// The browser's native, on-device Prompt API is optional. No polyfill, fetch,
// model download, or external provider is used. Keep the existing CSP intact.
type BrowserSession = {
  prompt(text: string, options: { signal: AbortSignal; responseConstraint: ReturnType<typeof selectionSchema> }): Promise<string>;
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
// Known critical rule types from Sentinel-IR 0.5.30 riskOf. This is only
// review ordering, not a new risk calculation. The engine's risk and
// coverage remain authoritative, including when a rule is unfamiliar.
const CRITICAL_RULES = new Set([
  "dynamic_code", "process_spawn", "child_process_import", "unsafe_deserialization",
  "native_code", "env_exfiltration", "browser_exfiltration", "credential_exfiltration", "dns_exfiltration"
]);
export const isCriticalReviewRule = (rule: string): boolean => CRITICAL_RULES.has(rule);
// All participating PWA tabs in one storage partition share this name,
// independent of the app build. External stdio clients do not use Web Locks.
const REVIEW_LOCK = "sentinel-ir-pwa:browser-review";
const TIMEOUT = 45_000;
const CHECK_TIMEOUT = 3000;

function model(): BrowserModel | undefined {
  const api = (globalThis as typeof globalThis & { LanguageModel?: BrowserModel }).LanguageModel;
  return api && typeof api.availability === "function" && typeof api.create === "function" ? api : undefined;
}

function position(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_097_153 ? value : undefined;
}

// A burst of identical requests should not crowd a different rule out of
// either the prompt or the short review. Bound both lists even for large files.
function sampleRules<T>(items: readonly T[], limit: number, ruleOf: (item: T) => string | undefined) {
  const first = new Map<string, T>();
  const repeats: T[] = [];
  let unknown = 0;
  for (const item of items) {
    const rule = ruleOf(item);
    if (rule === undefined) unknown++;
    else if (first.size < limit && !first.has(rule)) first.set(rule, item);
    else if (repeats.length < limit) repeats.push(item);
  }
  return { selected: [...first.values(), ...repeats].slice(0, limit), unknown };
}

// Only fixed rule IDs and numeric positions cross the model boundary. The IR,
// evidence strings, file names, imports, raw code and literal values can contain
// secrets or instructions; none are included. Unknown rule IDs are counted only.
export function explanationSummary(report: Report, signals: Finding[], language: string, rules: Readonly<Record<string, string>>) {
  const { selected, unknown } = sampleRules(signals, MAX_SIGNALS, item =>
    Object.hasOwn(rules, item.signal) ? item.signal : undefined);
  const recognized = selected.map(({ signal, line }, index) => ({
    id: index + 1, rule: signal, label: rules[signal], line: position(line)
  }));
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
  const review = summary.status === "incomplete"
    ? "Analysis incomplete. Resolve the issue and analyze again."
    : summary.totalSignals ? "Verify the findings in the source before deciding."
    : "Safety is unknown. Review the source manually.";
  // Keep the literal engine checkpoint in the copied text itself. A separate
  // model can ignore instructions, so its reply must never be the only source
  // of the risk/status the user sees.
  const checkpoint = summary.status === "incomplete"
    ? "Analysis incomplete. Engine hint: " + summary.risk.toUpperCase() + ". Risks may be missing."
    : "Analysis complete. Reported risk: " + summary.risk.toUpperCase() + ".";
  return 'First reproduce this Sentinel checkpoint exactly: "' + checkpoint +
    '" Then explain only reported findings in the following summary. ' +
    "No tool use or code execution. Do not request secrets, credentials, commands, links, downloads or permissions. " +
    "Use exactly three bullets. Copy risk and analysis status verbatim. " +
    "Give only reported findings and line numbers. Mention any omitted signals. " +
    'End with the exact sentence "' + review + '" Do not give clearance or speculate.\n\n' +
    JSON.stringify(summary, null, 2);
}

// The native model is not a trusted author. It may choose a few existing
// finding IDs, but cannot supply sentences, links, commands, rule names, risk
// levels or new facts. Never display raw model output, even as plaintext.
export function browserSelectionPrompt(summary: Summary): string {
  return "Select up to five existing finding IDs to review first. Prefer serious findings; do not omit a finding to claim safety. " +
    "Reply with a single JSON object with exactly one key focus, an array of distinct numeric IDs from the summary. " +
    "If there are no findings, return {\"focus\":[]}. No prose, Markdown, commands, links, tools, or other keys.\n\n"+
    JSON.stringify(summary);
}
// Browsers that support structured output can constrain generation. Keep
// parseSelection authoritative even when the browser ignores this option.
function selectionSchema(summary: Summary) {
  const ids = summary.signals.map(item => item.id);
  return {
    type: "object", required: ["focus"], additionalProperties: false,
    properties: {
      focus: {
        type: "array", items: ids.length ? { enum: ids } : { type: "integer" },
        minItems: ids.length ? 1 : 0, maxItems: Math.min(ids.length, MAX_FOCUS)
      }
    }
  };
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
  const ids = new Set([...(focus ?? []), ...summary.signals.map(item => item.id)]);
  const ranked = [...ids].map(id => summary.signals[id - 1]).filter(Boolean);
  // Preserve the model's order within groups, but never let five preferred
  // noncritical types crowd out a reported critical type.
  ranked.sort((a, b) => Number(CRITICAL_RULES.has(b.rule)) - Number(CRITICAL_RULES.has(a.rule)));
  const { selected: chosen } = sampleRules(ranked, MAX_FOCUS, item => item.rule);
  const lines=[
    summary.status==="complete" ? "Analysis complete. Reported risk: "+summary.risk.toUpperCase()+"." :
      "Analysis incomplete. Engine hint: "+summary.risk.toUpperCase()+". Risks may be missing."
  ];
  if(summary.parseLocation?.line)lines.push("Parser location: line "+summary.parseLocation.line+
    (summary.parseLocation.column ? ", column "+summary.parseLocation.column : "")+".");
  for (const finding of chosen) {
    lines.push("• "+finding.label+(finding.line ? " (line "+finding.line+")" : "")+".");
  }
  if (chosen.length) lines.push("Inspect the original finding locally before acting.");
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

import { permitted, requestPermission } from "./permission";

export function setupLocalAi() {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const badge = $("local-ai-status");
  const section = $<HTMLDetailsElement>("local-ai");
  const explain = $<HTMLButtonElement>("local-ai-explain");
  const cancel = $<HTMLButtonElement>("local-ai-cancel");
  const copy = $<HTMLButtonElement>("local-ai-copy");
  const refresh = $<HTMLButtonElement>("local-ai-check");
  const status = $("local-ai-message");
  const staleCopy = $("local-ai-stale-copy");
  const availabilityNote = $("local-ai-availability");
  const checkpoint = $("local-ai-checkpoint");
  const preview = $("local-ai-preview");
  const output = $("local-ai-output");
  let availability = "checking";
  let checking = false;
  let checkId = 0;
  let revision = 0;
  let prompt = "";
  let summary: Summary | undefined;
  let active: AbortController | undefined;
  let activeSession: BrowserSession | undefined;
  const pause = $<HTMLButtonElement>("mcp-review-pause");
  const resumeButton = $<HTMLButtonElement>("mcp-review-resume");
  const pauseStatus = $("mcp-pause-status");
  let releasePause: (() => void) | undefined;
  let pauseRevision = 0;

  function updateReviewButton() {
    refresh.disabled = checking || Boolean(active);
    explain.disabled = !prompt || availability !== "available" || Boolean(active || releasePause);
    $("local-ai-paused").hidden = !releasePause;
  }

  function resume() {
    pauseRevision++;
    releasePause?.();
    releasePause = undefined;
    pause.disabled = false;
    resumeButton.disabled = true;
    pauseStatus.dataset.state = "idle";
    pauseStatus.textContent = "Pause ended. External agents run independently.";
    updateReviewButton();
  }

  // Keep the commands separate. Retrying a pause must never release it.
  resumeButton.addEventListener("click", () => {
    if (releasePause) resume();
  });

  // The user explicitly holds the same lock as a browser review while
  // working in a different app. Never infer agent activity from a copy.
  pause.addEventListener("click", async () => {
    if (!permitted("mcp") || releasePause || pause.disabled) return;
    const token = ++pauseRevision;
    pause.disabled = true;
    pauseStatus.dataset.state = "pending";
    pauseStatus.textContent = "Requesting a pause…";
    try {
      await navigator.locks.request(REVIEW_LOCK, { ifAvailable: true }, lock => {
        if (token !== pauseRevision) return;
        if (!lock) {
          pauseStatus.dataset.state = "busy";
          pauseStatus.textContent = "Could not pause. Finish the active review or release the existing pause first.";
          return;
        }
        return new Promise<void>(resolve => {
          releasePause = resolve;
          updateReviewButton();
          resumeButton.disabled = false;
          pauseStatus.dataset.state = "paused";
          pauseStatus.textContent = "Browser reviews paused. Finish your external review before resuming.";
        });
      });
    } catch {
      if (token === pauseRevision) {
        pauseStatus.dataset.state = "unavailable";
        pauseStatus.textContent = "Cannot coordinate tabs in this browser. Check other tabs manually.";
      }
    } finally {
      if (token === pauseRevision) pause.disabled = false;
    }
  });

  function setAvailability(state: string) {
    availability = state;
    badge.dataset.state = state;
    badge.querySelector("span:last-child")!.textContent = ({
      available: "Browser reports AI available", downloadable: "Browser AI not downloaded", downloading: "Browser AI downloading",
      unavailable: "Browser AI unavailable", checking: "Checking browser AI"
    } as Record<string, string>)[state] || "Browser AI unavailable";
    availabilityNote.textContent = ({
      available: "Your browser reports a model is available.",
      downloadable: "The browser model is not downloaded. Sentinel will not download it for you. Copy the prompt to an existing trusted local model instead.",
      downloading: "The browser reports a model download in progress. Sentinel does not wait for or depend on it. Check again when ready.",
      unavailable: "No available browser model on this device. Local code analysis still works; use Copy offline AI prompt.",
      checking: "Checking browser model availability…"
    } as Record<string, string>)[state] || "No available browser model.";
    updateReviewButton();
  }

  async function check() {
    if (!permitted("ai")) return;
    // Drop duplicate button/visibility requests instead of queuing work.
    if (checking) return;
    checking = true;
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
    } finally {
      clearTimeout(timer);
      checking = false;
      updateReviewButton();
    }
  }

  function stop(message?: string) {
    const controller = active;
    active = undefined;
    controller?.abort();
    cleanup(activeSession);
    activeSession = undefined;
    cancel.hidden = true;
    copy.disabled = !prompt;
    updateReviewButton();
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
    checkpoint.textContent = "";
    preview.textContent = "";
    output.textContent = "";
    output.hidden = true;
    delete output.dataset.previous;
    status.textContent = "";
  }

  function setReport(report: Report, signals: Finding[], language: string, rules: Readonly<Record<string, string>>) {
    reset();
    summary=explanationSummary(report,signals,language,rules);
    prompt = explanationPrompt(report, signals, language, rules);
    checkpoint.textContent = `Sentinel · Analysis ${summary.status} · ${summary.status === "complete" ? "Risk" : "Engine hint"} ${summary.risk.toUpperCase()} · Signals: ${summary.totalSignals}` +
      (summary.omittedSignals ? ` (${summary.omittedSignals} omitted from the prompt)` : "") +
      (summary.parseLocation?.line ? `. Parser location: line ${summary.parseLocation.line}` +
        (summary.parseLocation.column ? `, column ${summary.parseLocation.column}` : "") : "") +
      (summary.status === "incomplete" ? ". Results may be missing. Analyze again after resolving the issue." : summary.totalSignals ? "." : ". Zero signals cannot establish safety.");
    if (permitted("ai")) preview.textContent = prompt;
    section.hidden = false;
    copy.disabled = false;
    updateReviewButton();
    status.textContent = "The model gets a short summary with rule descriptions and positions. Code, paths and evidence stay out of the prompt.";
  }

  async function generate() {
    if (!permitted("ai")) return;
    if (!summary || !prompt || active || releasePause || availability !== "available") return;
    const currentSummary=summary;
    const input = browserSelectionPrompt(currentSummary);
    // A clipboard operation started earlier must not replace review feedback.
    const id = ++revision;
    const controller = new AbortController();
    active = controller;
    cancel.hidden = false;
    copy.disabled = true;
    updateReviewButton();
    // Hide the old response synchronously. A reader waiting for a visible
    // response must never mistake old content for a new model result.
    const previous = output.hidden ? "" : output.textContent;
    output.hidden = true;
    output.textContent = "";
    delete output.dataset.previous;
    status.textContent = "Checking the installed browser model…";
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    let session: BrowserSession | undefined;
    let lostModel = false;
    const isCurrent = () => active === controller && revision === id;
    function modelChanged(state: string) {
      if (!isCurrent() || controller.signal.aborted) return;
      checkId++; // An older availability check must not re-enable this review.
      lostModel = true;
      setAvailability(state === "downloading" || state === "downloadable" ? state : "unavailable");
      controller.abort();
    }
    const review = async () => {
      if (!isCurrent() || controller.signal.aborted) return;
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
      // Many identical zero events can arrive during startup. Check once
      // here and independently revalidate after creation, before prompting.
      let startupCheck: Promise<void> | undefined;
      const creating = api.create({ ...MODEL_OPTIONS, signal: controller.signal, monitor: monitor => {
        monitor.addEventListener("downloadprogress", event => {
          const loaded = (event as ProgressEvent).loaded;
          if (loaded > 0 && loaded < 1) modelChanged("downloading");
          else if (loaded === 0 && !startupCheck && !controller.signal.aborted) {
            startupCheck = Promise.resolve().then(() => api.availability(MODEL_OPTIONS)).then(state => {
              if (state !== "available") modelChanged(state);
            }, () => modelChanged("unavailable"));
          }
        });
      } });
      // Some engines may resolve after an abort. Always release late sessions.
      creating.then(value => { if (!isCurrent() || controller.signal.aborted) cleanup(value); }, () => {});
      session = await bounded(creating, controller.signal);
      if (!isCurrent() || controller.signal.aborted) { cleanup(session); return; }
      activeSession = session;
      if (startupCheck) await bounded(startupCheck, controller.signal);
      if (!isCurrent() || controller.signal.aborted) return;
      const state = await bounded(api.availability(MODEL_OPTIONS), controller.signal);
      if (state !== "available") {
        modelChanged(state);
        throw new DOMException("Model no longer available","AbortError");
      }
      if (!isCurrent() || controller.signal.aborted) return;
      status.textContent = "Generating on-device explanation…";
      const result = await bounded(session.prompt(input, {
        signal: controller.signal, responseConstraint: selectionSchema(currentSummary)
      }), controller.signal);
      if (!isCurrent() || controller.signal.aborted) return;
      const focus=parseSelection(result,currentSummary);
      output.textContent=renderSelection(currentSummary,focus);
      output.hidden=false;
      if (!focus) status.textContent = "Model response rejected. Showing Sentinel’s own review.";
      else if (!focus.length) status.textContent = "No eligible findings to prioritize. Check the analysis status below.";
      else status.textContent = "Local AI prioritized findings. Sentinel shows critical rule types first, then different rules before repeats.";
    };

    // Do not queue a review after its user gesture or silently retry it.
    // Destroy the registered session before releasing the browser lock.
    try {
      if (!navigator.locks?.request) {
        status.textContent = "This browser cannot coordinate reviews across tabs. Use the Signals tab or copy the prompt.";
        return;
      }
      await navigator.locks.request(REVIEW_LOCK, { ifAvailable: true }, async lock => {
        if (!isCurrent() || controller.signal.aborted) return;
        if (!lock) {
          if (previous) {
            output.dataset.previous = "true";
            output.textContent = previous;
            output.hidden = false;
          }
          status.textContent = "Another Sentinel tab is reviewing code or has paused browser AI for MCP. Finish or resume there, then try again." +
            (previous ? " Showing your previous review." : "");
          return;
        }
        try {
          await review();
        } finally {
          if (isCurrent()) {
            cleanup(activeSession);
            activeSession = undefined;
          }
        }
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (lostModel) {
        status.textContent = "Review stopped because the model is no longer ready. Check the model again or copy the prompt.";
      } else if (controller.signal.aborted) {
        status.textContent = "Explanation canceled or timed out. Your analysis is unchanged.";
      } else if (error instanceof DOMException && error.name === "QuotaExceededError" && session) {
        output.textContent = renderSelection(currentSummary);
        output.hidden = false;
        status.textContent = "The summary exceeded the browser model’s input limit. Showing Sentinel’s own review.";
      } else {
        status.textContent = "Browser AI could not explain this result. Your analysis is unchanged. You can copy the prompt instead.";
        void check();
      }
    } finally {
      clearTimeout(timer);
      if (isCurrent()) {
        // stop() owns any registered session; an aborted creation is handled above.
        stop();
      }
    }
  }

  window.addEventListener("pagehide", () => {
    if (releasePause || pause.disabled) resume();
    if (active) stop("Explanation canceled when leaving the page. Your analysis is unchanged.");
  });
  explain.addEventListener("click", () => { void generate(); });
  cancel.addEventListener("click", () => stop("Explanation canceled. Your analysis is unchanged."));
  refresh.addEventListener("click", () => { void check(); });
  copy.addEventListener("click", async () => {
    const id = revision;
    if (!permitted("ai") || !prompt) return;
    const text = prompt;
    try {
      await writeClipboardText(text);
      // A late platform write cannot be undone. Show a separate caution even
      // if the new analysis reset the status or a model review has since run.
      staleCopy.hidden = text === prompt;
      if (id === revision) status.textContent = "Prompt copied. Verify any reply against Sentinel. An external model cannot clear a finding.";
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
  for (const id of ["enable-ai", "enable-review"]) {
    $(id).addEventListener("click", () => requestPermission("ai", () => {
      $("enable-ai").hidden = $("enable-review").hidden = true;
      badge.hidden = false;
      $("ai-content").hidden = false;
      preview.textContent = prompt;
      void check();
      if (id === "enable-review") copy.focus();
    }));
  }
  // App-initiated reload would release a pause or cancel a review. A pause
  // request is already busy before its Web Lock callback resolves.
  const blocksReload = () => Boolean(active || releasePause || pause.disabled);
  return { reset, setReport, blocksReload };
}
