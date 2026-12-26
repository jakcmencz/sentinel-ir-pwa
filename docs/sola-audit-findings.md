# Independent audit notes for Sola (#87–92)

**Audit-only branch: do not merge.** Original main `375bc0a4`; combined candidate runtime from exact six PR heads, audited in commit `f5e1ae3d`. No Soliny branch or production change.

## P1: #89 has a parser/coverage regression
The 26-case actual offline Chromium A/B improved 13/26 → 15/26 overall, but broke five cases previously parsed/labelled correctly: self-closing JSX attributes containing `<`/`>` in braces, `>` in quoted attribute, multiline expression, generic TSX component. Explicit TSX works; old incorrect handling of nested/union/array TS assertions and angle tags inside JS comments/strings is still present.

A second actual offline A/B gives a material risk/coverage difference. Synthetic static fixture:

```tsx
const View = () => <Select<number> value={JSON.stringify(process.env)} onChange={()=>fetch("https://example.invalid")} />;
```

This text is never executed or sent to the address. Main Auto and explicit TSX both return COMPLETE, CRITICAL, 3 signals. On #89 Auto chooses JAVASCRIPT, returns INCOMPLETE with 0 signals. Explicit TSX still COMPLETE/CRITICAL/3. The UI correctly warns incomplete; this is a loss of analysis coverage, not a bypass that declares code safe. A generic component with a single network call similarly changes COMPLETE/MEDIUM/1 to INCOMPLETE/0. Avoid raw-text regex broadening that mistakes comparison/operators inside JSX expressions. Consider token-/parser-aware evidence and keep explicit language/filename authoritative. No product fix made in this branch.

Run `BASELINE_DIST=/path/to/baseline/dist node tests/sola-browser-pressure.mjs language` (26 cases), then `STRICT=1 BASELINE_DIST=/path/to/baseline/dist node tests/editor-auto-risk-repro.mjs` (expected failure until fixed). Both use real local service workers and stopped origin; only static synthetic source is analyzed.

## P2: #91 external report counter consistency
Real produced checksum metadata parses correctly, including mismatch/missing/ambiguous/unverified and invalid manifests. Four **synthetically malformed pasted reports** still render "Reported checksum comparison": manifest total contradiction, unlisted count greater than scope file count, 1,001 checksum references (actual exporter caps at 1,000), missing validManifests field. Main didn't display integrity at all. These are consistency gaps in new displayed metadata, not an actual archive checksum verification failure or a security verdict. All integrity strings/hashes remain excluded from model prompt. Test `STRICT=1 node tests/local-model-integrity-boundary-probe.mjs`. Consider validating fixed exporter counter relationships and cap before rendering compared. The supplied report is not authenticated, so never claim publisher or source validity even if counters are consistent.

## Verified positives
- #87 + #91: 17 stress tests; 500 counter mutation cases; 1 MiB UTF-8 limits; true exporter max observed 558,112 bytes, model prompt 1,225 bytes. Actual 101-file PWA ZIP (100 parsed, 1 text) generated 501,780-byte agent JSON; actual Qwen3 inference after one-click clipboard paste showed 1 mismatch/1 missing target. Browser server stopped and network off. Real published MCP 0.5.26 and 0.5.27: 24 mixed requests each/12 expected denials each over stdio with IP sockets blocked.
- #88: real cached worker activation race lost late comparison selection at baseline; candidate preserves `late-before.zip` and requires explicit reload. Existing archive inventory-only state (auto scan unchecked) remains unwarned in both versions, processed archive does warn. This is pre-existing UX asymmetry, not caused by PR #88. See `tests/archive-inventory-warning-probe.mjs`.
- #90: 12/12 real cached header response tests (baseline 7/12) plus actual fetched attachment rejection and recovery (`tests/local-model-cache-server-probe.mjs`). Bad metadata cannot serve bytes offline; core unaffected.
- #92: 424 locked entries all integrity/public registry; three same-host clean builds identical, including IP-disabled offline npm ci/build. Actual Linux/Windows/macOS Node 22 jobs each passed two clean same-platform builds and hashes. Reproducibility does not remove existing build-tool advisories.
- [Combined CI](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/51943957393): 206 PASS, 0 FAIL, 3 skip, all lockfile jobs green; independent A/B diagnostics still detect the five #89 regressions. CI is diagnostic evidence, not release approval. Android real model matrix [51943957785](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/51943957785) **30/30 passed** on actual Android 13 Brave emulator (see below); no physical phone thermal claims.
- More #88 stress: `tests/archive-compare-pressure.mjs`: 10 real offline 1,000-path-group runs (40 changed, 960 same, zero unknown; 3.85–4.92 s), 5 cancel/clear cycles, competing archive selection, processed ZIP warning preserved when comparison cleared, confirm refusal/accept respected. No external/JS errors.

## Final native Android evidence (13:05 CET)

[Isolated run 51943957785](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/51943957785): exact candidate runtime f5e1ae3d, actual native file chooser for pinned model weights, server removed, airplane=1, Wi-Fi=0, mobile data=0, 30/30 steps and 18 actual inferences, 0 JS exceptions or unexpected external requests. The large report is the actual synthetic desktop PWA export (imported in Android via CDP); this is not a native Android clipboard test. The small and large results preserve expected findings and checksum counts, then unload and reuse MCP lock. Timings are emulator wall time, not physical phone.

| Model | Guest RAM | Large ZIP review | Brave aggregate PSS before/peak sampled/after unload |
|---|---:|---:|---:|
| Qwen Coder | 3 GB | 28.5 s | 475/899/397 MiB |
| Qwen3 Q4 | 2 GB | 28.5 s | 351/932/403 MiB |
| DeepSeek | 4 GB | 71.9 s | 512/1521/399 MiB |

Qwen3 2 GB had substantial memory pressure (MemAvailable ~140 MiB lowest sampled), but completed all repeated reviews. No extrapolation to physical-device heating. All six Sola PRs remain open, none merged.
