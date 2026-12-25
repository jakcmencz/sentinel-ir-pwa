// The built-in JS fallback from the pinned zip.js package handles browsers
// without native DecompressionStream. It never needs a worker or network fetch.
import { configure } from "@zip.js/zip.js/lib/zip-core-native.js";
import { ArchiveLimitError, classify, MAX_SOURCE_BYTES, readDirectory } from "./archiveReader.js";

configure({ useWebWorkers: false, workerURI: null, wasmURI: null });

const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 100,
  maxTotalBytes: 16 * 1024 * 1024,
  maxEntryBytes: MAX_SOURCE_BYTES,
  maxReportBytes: 2 * 1024 * 1024,
  maxDetailBytes: 256 * 1024,
  maxElapsedMs: 90_000
});
const risks = new Set(["low", "medium", "high", "critical"]);

class OutputLimitError extends Error {}

function languageFor(name) {
  if (/\.tsx$/i.test(name)) return "tsx";
  if (/\.(ts|mts|cts)$/i.test(name)) return "typescript";
  if (/\.(py|pyi)$/i.test(name)) return "python";
  if (/\.rs$/i.test(name)) return "rust";
  return "javascript";
}

function decode(bytes) {
  let encoding = "utf-8";
  if (bytes[0] === 255 && bytes[1] === 254) encoding = "utf-16le";
  if (bytes[0] === 254 && bytes[1] === 255) encoding = "utf-16be";
  const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (!source.trim() || source.includes("\u0000")) throw new Error("Source is empty or binary");
  if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) throw new OutputLimitError("Decoded source exceeds 2 MiB");
  return source;
}

async function extract(entry, budget, limits) {
  let size = 0;
  const chunks = [];
  // Bound actual output, not merely the attacker-controlled ZIP header.
  // Never write to disk. Failed output still counts against the batch budget.
  const sink = new WritableStream({
    write(chunk) {
      size += chunk.byteLength;
      budget.bytes += chunk.byteLength;
      if (size > limits.maxEntryBytes || budget.bytes > limits.maxTotalBytes) throw new OutputLimitError("Actual decompressed byte limit");
      chunks.push(chunk.slice());
    }
  });
  await entry.getData(sink, {
    useWebWorkers: false, useCompressionStream: true, checkCrc32: true,
    checkAmbiguity: true, checkLocalDirectory: true, checkOverlappingEntry: true
  });
  if (size !== entry.uncompressedSize) throw new Error("Incorrect output length");
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return decode(data);
}

// The worker passes the actual parser and its fixed limits. Tests may supply
// smaller limits directly, but no user message can raise the production caps.
export async function runArchiveBatch(file, analyze, send, limits = DEFAULT_LIMITS) {
  let zip;
  try {
    const directory = await readDirectory(file);
    zip = directory.zip;
    const files = directory.files;
    const states = files.map(classify);
    const candidates = states.filter(state => state === "Candidate").length;
    send({ type: "batch-start", total: files.length, candidates });
    const budget = { bytes: 0 };
    const started = Date.now();
    let attempts = 0, reportBytes = 0;
    for (let index = 0; index < files.length; index++) {
      if (states[index] !== "Candidate") continue;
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
      try {
        const source = await extract(entry, budget, limits);
        const compact = await analyze(source, {language: languageFor(entry.filename), target: entry.filename});
        if (!compact || !["complete", "incomplete"].includes(compact.analysisStatus)) {
          result("Failed", "Parser did not return a valid result"); continue;
        }
        const complete = compact.analysisStatus === "complete";
        // Never use an incomplete parse to imply a risk verdict.
        const risk = complete && risks.has(compact.world?.risk) ? compact.world.risk : "unknown";
        const json = JSON.stringify(compact);
        const bytes = new TextEncoder().encode(json).length;
        if (bytes <= limits.maxDetailBytes && reportBytes + bytes <= limits.maxReportBytes) {
          reportBytes += bytes;
          result(complete ? "Complete" : "Incomplete", "", { risk, compact: json });
        } else {
          result(complete ? "Complete" : "Incomplete", "IR detail omitted by report size limit", { risk });
        }
      } catch (error) {
        result("Failed", error instanceof OutputLimitError ? "Output limit exceeded" : "Unreadable, damaged or unsupported source");
      }
    }
    send({ type: "batch-done" });
  } catch (error) {
    send({type:"batch-error", message:error instanceof ArchiveLimitError ? error.message
      : "ZIP analysis could not finish safely."});
  } finally { await zip?.close().catch(() => undefined); }
}
