# Offline expansion roadmap

Priorities: keep source local, preserve drafts, be honest about coverage, and verify offline behavior before broadening scope. Do not equate an inventory, an incomplete result, or a zero-signal result with safety.

| Stage | Scope | Acceptance gate |
| --- | --- | --- |
| 1 | ZIP inventory in PWA (implemented) | Offline cold restart; bounded inventory worker; bounded archive and entry counts; summary plus paginated detail; clear errors; existing editor unchanged. |
| 2 | Bounded ZIP analysis (implemented with initial limits) | Analyze supported entries sequentially in memory, never extract to disk or execute. Cap per-entry and total actual output bytes, count limits and elapsed time. Check local headers/CRC, refuse links, encrypted entries, ambiguous paths, unsupported compression and unexpanded nested archives. Show analyzed/total, skipped/error/incomplete counts, coverage and remaining work; separate detailed view with per-file IR, cancel and retry. Never present incomplete coverage as safe. |
| 2b | Automatic ZIP security review (implemented) | Auto-run after validated inventory, AST + original engine script/CI fallback + separate bounded instruction-like checks on repository text. Distinct coverage and indicator types/line counts, no claimed malicious percentage, text preview without executing or changing editor. |
| 2c | Continue bounded ZIP batches (implemented) | Retain completed results across explicit continuation, keep cumulative IR budget, correct CR/CRLF locations, show blocked metadata separately from engine findings. |
| 2d | ZIP path metadata review (implemented) | Offline filename instruction clues, path aliases and hidden controls, special directory markers, per-entry isolation and separate metadata coverage; no extraction or filename execution. |
| 2e | ZIP integrity and report identity | Local SHA-256 manifest comparison with explicit mismatch/absence/unsupported results; random analysis identity with revision; no publisher authenticity claim or source-derived identifier in path-free agent report. |
| 2f | Compare two ZIP versions | Bounded local byte comparison; explicit unreadable or ambiguous entries; no patch execution or proof of safety. |
| 2g | Installation and build review | Surface likely install/build/CI files, checked coverage, fixed npm lifecycle names and engine hints; never execute commands or infer actual execution. |
| 2h | Dependency inventory and review checklist (future) | Offline declared/resolved versions clearly distinguished; no claim of vulnerability database coverage. Review marks tied to report identity, reset on new scan. Consider SARIF interoperability separately. |
| 3 | Local-model guide and small offline agent tests | Document a short tool-first instruction for local clients/models; test real tool handshakes, tool selection and interpretation without internet. No claim a cloud model works offline. |
| 3a | Optional native browser AI and reviewed local-model prompt | Already available native API only; source-free typed summary, validated numeric-ID selection and deterministic rendering, no arbitrary model output, explicit generation, cancellation, no automatic downloads, no cloud fallback, preserve same-origin CSP. Path-free ZIP agent summary with stable local entry numbers; detailed export stays explicit. Direct loopback integration deferred until local-only and origin controls can be verified; SARIF export is an independent future deterministic feature. |
| 4 | Additional containers | One-level bounded npm-style gzip/USTAR inside ZIP implemented. Evaluate standalone TAR/TAR.GZ and extended TAR metadata, then RAR (including format versions, solid archives, unsupported/encrypted cases, license and WASM bundle size). Do not recurse into nested ZIP/JAR/APK/DOCX automatically. PDFs, Office and executables require separate parsers; they are not supported source languages. |
| 5 | Reproducible offline MCP bundles | Per-OS/architecture artifact with pinned runtime/dependencies, licenses, checksum/SBOM, local stdio config and offline install/doctor on clean machines. Do not claim a cached website can download a new artifact while disconnected. |
| 6 | Standalone executable proof of concept | Compare Node SEA and Bun compile against existing engine WASM and SDK. Validate clean Windows x64, Linux x64 and macOS (then ARM64 where supported), no Node/npm/PATH or network, all three tools, root boundaries, packaging, signing and provenance. Do not mistake building an executable for analyzing PE/ELF binaries. |
| 7 | Optional Git staged-file guard | Inspect actual staged content, not unstaged working tree. Explicit install only; report unsupported/incomplete; configurable blocking policy, no network, no automatic modification of commits. |

Mobile limits are deliberately conservative initially. Increase them only after measured memory/time tests on constrained devices. Feature changes remain in the GitHub PWA/MCP mirrors until reviewed, with the original Playground and GitLab releases unchanged.

References:
- [zip.js reader API](https://gildas-lormeau.github.io/zip.js/api/classes/ZipReader.html)
- [Node.js SEA](https://nodejs.org/api/single-executable-applications.html)
- [Bun executable compiler](https://bun.com/docs/compiler)
