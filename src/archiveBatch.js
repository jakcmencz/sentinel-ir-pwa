import { ArchiveLimitError, classify, MAX_SOURCE_BYTES, readDirectory } from "./archiveReader.js";
import { decodeSource } from "./sourceText.js";
import { archiveKind, archiveScanPriority } from "./archiveKinds.js";
import { reviewArchiveText } from "./archiveTextReview.js";
import { npmLifecycle } from "./installReview.js";

const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 100,
  maxTotalBytes: 16 * 1024 * 1024,
  maxEntryBytes: MAX_SOURCE_BYTES,
  maxReportBytes: 2 * 1024 * 1024,
  maxDetailBytes: 256 * 1024,
  maxElapsedMs: 90_000
});
const risks = new Set(["low", "medium", "high", "critical"]);
// Bounded, source-free locations survive even when the full per-file IR is
// omitted. Never forward evidence, snippets, identifiers or raw parser text.
const MAX_SIGNALS = 30;
function position(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_SOURCE_BYTES + 1 ? value : undefined;
}
function findings(raw, parseError) {
  const signals = [], kinds = new Map();
  let signalKindsCapped = false;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item?.signal !== "string" || !/^[a-z][a-z0-9_]{0,80}$/.test(item.signal)) { signalKindsCapped=true; continue; }
      if (kinds.has(item.signal) || kinds.size < 64) kinds.set(item.signal,(kinds.get(item.signal)||0)+1);
      else signalKindsCapped = true;
      if (signals.length < MAX_SIGNALS) signals.push({signal:item.signal, line:position(item.line)});
    }
  }
  const parseLocation = parseError ? {line:position(parseError.line),column:position(parseError.column)} : undefined;
  return {signalCount:Array.isArray(raw) ? raw.length : undefined,
    engineInstructionCount:Array.isArray(raw) ? raw.filter(item=>item?.signal==="suspicious_text").length : undefined,
    signalKinds:Array.from(kinds,([signal,count])=>({signal,count})), signalKindsCapped,
    signals, parseLocation};
}


class OutputLimitError extends Error {}

function languageFor(name) {
  if (/\.tsx$/i.test(name)) return "tsx";
  if (/\.(ts|mts|cts)$/i.test(name)) return "typescript";
  if (/\.(py|pyi)$/i.test(name)) return "python";
  if (/\.rs$/i.test(name)) return "rust";
  return "javascript";
}

function decode(bytes) {
  const source = decodeSource(bytes);
  if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) throw new OutputLimitError("Decoded source exceeds 2 MiB");
  return source;
}

async function extract(entry, budget, limits) {
  let size = 0;
  let data;
  // Bound actual output, not merely the attacker-controlled ZIP header.
  // Never write to disk. Failed output still counts against the batch budget.
  const sink = new WritableStream({
    write(chunk) {
      size += chunk.byteLength;
      budget.bytes += chunk.byteLength;
      if (size > limits.maxEntryBytes || budget.bytes > limits.maxTotalBytes) throw new OutputLimitError("Actual decompressed byte limit");
      // Only classified candidates reach extraction. Verify every write before
      // allocating the bounded destination or copying into it.
      if (size > entry.uncompressedSize || entry.uncompressedSize > MAX_SOURCE_BYTES)
        throw new OutputLimitError("Declared output length exceeded");
      data ??= new Uint8Array(entry.uncompressedSize);
      data.set(chunk, size - chunk.byteLength);
    }
  });
  await entry.getData(sink, {
    useWebWorkers: false, useCompressionStream: true, checkCrc32: true,
    checkAmbiguity: true, checkLocalDirectory: true, checkOverlappingEntry: true
  });
  if (!data || size !== entry.uncompressedSize) throw new Error("Incorrect output length");
  return decode(data);
}

// The worker passes the actual parser and its fixed limits. Tests may supply
// smaller limits directly, but no user message can raise the production caps.
export async function runArchiveBatch(file, analyze, send, limits = DEFAULT_LIMITS, resume = {}) {
  let zip;
  let terminal = {type: "batch-done"};
  try {
    const directory = await readDirectory(file, {bufferSmallArchive:true});
    zip = directory.zip;
    const files = directory.files;
    const states = files.map(classify);
    const candidates = states.filter(state => state === "Candidate").length;
    send({ type: "batch-start", total: files.length, candidates });
    const budget = { bytes: 0 };
    const started = Date.now();
    let attempts = 0, reportBytes = 0;
    // A user-triggered continuation may skip already reviewed entries and
    // lower the remaining detail budget, never increase production limits.
    const completed = new Set(Array.isArray(resume.completedIndices)
      ? resume.completedIndices.filter(index => Number.isSafeInteger(index) && index >= 0 && index < files.length)
      : []);
    const detailBudget = Number.isSafeInteger(resume.remainingDetailBytes) && resume.remainingDetailBytes >= 0
      ? Math.min(limits.maxReportBytes, resume.remainingDetailBytes) : limits.maxReportBytes;
    const order = files.map((_,index)=>index).filter(index=>states[index]==="Candidate" && !completed.has(index))
      .sort((a,b)=>archiveScanPriority(files[a].filename)-archiveScanPriority(files[b].filename)||a-b);
    for (const index of order) {
      const entry = files[index];
      const result = (status, detail, extra = {}) => send({type: "batch-entry", index, status, detail, ...extra});
      if (attempts >= limits.maxFiles || Date.now() - started >= limits.maxElapsedMs) {
        result("Skipped", "File or time budget reached"); continue;
      }
      if (entry.uncompressedSize > limits.maxEntryBytes
          || entry.uncompressedSize > limits.maxTotalBytes - budget.bytes) {
        result("Skipped", "Output budget reached"); continue;
      }
      attempts++;
      let textMeta;
      try {
        // Normalize all common line endings for parser, text review and
        // location counts; the explicit source reader preserves the decoded original text.
        const source = (await extract(entry, budget, limits)).replace(/\r\n?/g, "\n");
        const kind = archiveKind(entry.filename);
        const {lineNumbers, ...textReview} = reviewArchiveText(source);
        let linesInspected = 1;
        for (let at=source.indexOf("\n");at>=0;at=source.indexOf("\n",at+1)) linesInspected++;
        const flagged = new Set(lineNumbers.filter(line=>line<=linesInspected));
        textMeta = {kind, ...textReview, linesInspected, flaggedLines:flagged.size,
          ...(/(^|[\\/])package\.json$/i.test(entry.filename) ? {lifecycle:npmLifecycle(source)} : {})};
        // Instructions/docs are scanned as untrusted text, not mislabeled as
        // JavaScript and not passed to unknown-language command heuristics.
        if (kind === "text") {
          const detail = /\.(?:patch|diff)$/i.test(entry.filename)
            ? "Diff text patterns only; additions, removals and context may match. Patch was not applied or parsed."
            : /(?:sha(?:256|512)sums|\.sha(?:256|512))$/i.test(entry.filename)
              ? "Checksum text patterns only; hashes were not verified by this check. The separate integrity check supports SHA256SUMS lists only."
              : "Instruction-like text patterns only; not a syntax or security verdict";
          result("Text checked", detail, textMeta);
          continue;
        }
        // Keep the AST path exactly the same as the source editor. Scripts and
        // CI use the original engine's target-driven text fallback, without
        // pretending that shell/YAML has a supported grammar.
        const target = entry.filename.replace(/\\/g,"/");
        const options = kind === "source" ? {language: languageFor(target), target} : {target};
        const analyzed = await analyze(source, options);
        const compact = analyzed?.compact || analyzed;
        if (!compact || !["complete", "incomplete"].includes(compact.analysisStatus)) {
          result("Failed", "Parser did not return a valid result; text indicators kept", textMeta); continue;
        }
        const complete = kind === "source" && compact.analysisStatus === "complete";
        const risk = complete && risks.has(compact.world?.risk) ? compact.world.risk : "unknown";
        // Preserve the original engine fallback hints instead of discarding
        // them on incomplete parses; only AST-complete risk is a file verdict.
        const engineHint = !complete && risks.has(compact.world?.risk) ? compact.world.risk : undefined;
        const capabilities = Array.isArray(compact.forbidden)
          ? [...new Set(compact.forbidden.filter(value => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)))].slice(0,30)
          : [];
        // Exact union of the rule locations reported by the engine and
        // supplemental text checks. File-level fallback flags have no line.
        if (Array.isArray(analyzed?.signals)) for (const signal of analyzed.signals) {
          const line=position(signal?.line);
          if (line && line<=linesInspected) flagged.add(line);
        }
        const operations=complete && Array.isArray(compact.facts?.operations)
          ? [...new Set(compact.facts.operations.filter(value=>typeof value==="string" && /^[a-zA-Z][a-zA-Z0-9_]{0,80}$/.test(value)))].slice(0,64)
          : [];
        const meta = { ...findings(analyzed?.signals, complete ? undefined : compact.facts?.parseError),
          ...textMeta, flaggedLines:flagged.size, operations, engineHint, capabilities, engineStatus:compact.analysisStatus };
        const status = kind === "script" ? "Text checked" : complete ? "Complete" : "Incomplete";
        const json = JSON.stringify(compact);
        const bytes = new TextEncoder().encode(json).length;
        if (bytes <= limits.maxDetailBytes && reportBytes + bytes <= detailBudget) {
          reportBytes += bytes;
          result(status, kind === "script" ? "Engine text heuristics only; no AST" : "", { risk, compact: json, ...meta });
        } else {
          result(status, "IR detail omitted by report size limit", { risk, ...meta });
        }
      } catch (error) {
        result("Failed", error instanceof OutputLimitError ? "Output limit exceeded" : textMeta ? "Engine analysis failed; text indicators kept" : "Unreadable, damaged or unsupported source", textMeta);
      }
    }
  } catch (error) {
    terminal = {type:"batch-error", message:error instanceof ArchiveLimitError ? error.message
      : "ZIP analysis could not finish safely."};
  } finally { await zip?.close().catch(() => undefined); }
  // Close the reader before the page can reuse or terminate this worker.
  send(terminal);
}

// Inspect exactly one explicitly selected source entry, without extracting to
// disk or trusting a path supplied by the UI. Reuse all decompression checks.
export async function readArchiveSource(file, index, name) {
  let zip;
  try {
    if (!Number.isSafeInteger(index) || index < 0 || typeof name !== "string") throw new Error("Invalid entry");
    // Use the same bounded snapshot as analysis for small archives. This
    // avoids a new Blob stream for every directory and source range. Larger
    // archives retain range reads. The snapshot dies with this request.
    const directory = await readDirectory(file, {bufferSmallArchive:true});
    zip = directory.zip;
    const entry = directory.files[index];
    if (!entry || entry.filename !== name || classify(entry) !== "Candidate") throw new Error("Entry is not eligible");
    return {name:entry.filename,source:await extract(entry,{bytes:0},DEFAULT_LIMITS)};
  } finally { await zip?.close().catch(() => undefined); }
}
