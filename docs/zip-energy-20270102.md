# Offline ZIP memory and Qwen3 model loads · 2 January 2027

[Deployed build d6974622](https://github.com/jakcmencz/sentinel-ir-pwa/commit/d6974622f3010dd0e7be216096aeb348122d4eec) · [PR #129](https://github.com/jakcmencz/sentinel-ir-pwa/pull/129) · [Candidate PR #130](https://github.com/jakcmencz/sentinel-ir-pwa/pull/130) · [Realme GT instructions in Czech](realme-gt-cs.md)

## Decisions

- Keep the current Qwen3 idle deadlines pending phone measurements. Repeated verification and loading had a substantial CPU cost.
- Reusing ZIP summary elements reduced WebContent RSS growth by 13–14 MiB per 512 rescans in the matched short trials. Growth persisted. Check longer sessions before extrapolating.
- No physical battery readings or temperatures were collected. These were targeted checks, separate from the four-hour runs of #128.

## Public build

[Main CI](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234757700) passed 258 tests with six skipped and deployed d6974622. The [published site check](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235316729/job/164857796143) verified the build, opt-in battery controls, ZIP navigation and continuation, a second tab, source preview and offline restart. Final readiness took 302 ms in Chromium with the Pixel 7 profile and 221 ms in WebKit with the iPhone 13 profile. These are individual observations on emulated profiles. Both completed without recorded page errors, outside requests or downloads.

## Qwen3

[Six-pair run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234842615/job/164856254273) · [Script](https://github.com/jakcmencz/sentinel-ir-pwa/blob/35cd37cd004a2d84649ab7c366e16e12fc093da5/scripts/paired-load.mjs)

Chromium ran on Linux with a 390 × 844 touch viewport. After runtime preparation, browser networking was disabled and the local server stopped. Each pair used the same synthetic ZIP report. It began with an unloaded model. The test selected and verified the pinned GGUF, loaded it, ran one review, explicitly ran a second inference and unloaded the model. The browser stayed open, with OS caches intact. All 12 outputs were accepted. The final offline reload succeeded. No outside request, download or page error was observed.

Times in milliseconds. Cold totals sum file selection, verification, loading and the first inference. The warm review starts with a loaded model. Process CPU totals count matching Chromium PIDs at both sample boundaries. Short-lived processes can be omitted. The order was fixed within each pair.

| Pair | Load | First review | Cold total | Warm review | Cold CPU | Warm CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 9362 | 12371 | 21733 | 11844 | 23560 | 11900 |
| 2 | 8837 | 11865 | 20702 | 11847 | 21990 | 11690 |
| 3 | 8835 | 12348 | 21183 | 12352 | 22300 | 12010 |
| 4 | 8845 | 12342 | 21187 | 12343 | 22270 | 12110 |
| 5 | 8887 | 11845 | 20732 | 11841 | 21950 | 11690 |
| 6 | 8830 | 11857 | 20687 | 11843 | 21850 | 11690 |
| Median | 8841 | 12103.5 | 20957.5 | 11845.5 | 22130 | 11795 |

The median paired reduction was 8,849.5 ms elapsed and 10,275 ms CPU. Comparing just the two inference windows gave a median paired difference of 9 ms elapsed. Medians of differences can differ from subtracting column medians.

## WebKit memory isolation

[Test-only hook](https://github.com/jakcmencz/sentinel-ir-pwa/blob/c549a36708e1e73533f42567f410ef6b34ade952/scripts/zip-probe.mjs) · [Workload](https://github.com/jakcmencz/sentinel-ir-pwa/blob/c549a36708e1e73533f42567f410ef6b34ade952/scripts/zip-isolate.mjs)

The hook was inserted in a disposable checkout of d6974622. Each condition used a fresh WebKit browser, an offline reload and a compressed JavaScript file with Unicode text. Setup analysis finished and its idle workers were released before the baseline. Each phase ran four blocks of 128 actions. The second round used reverse order.

- Control only computed counts.
- Serialize generated both detailed and path-free JSON from an existing result. This export work is separate from ordinary rescans.
- Render refreshed limitations, summary and page from a fixed result with the file list collapsed. The first three conditions yielded to an animation frame every eight actions.
- NoSummary ran real rescans with the summary function suppressed, including its nested review, installation and control updates. The test checked actual completion counters and scan state at each block boundary and restored the summary before clearing.
- Full ran real rescans with normal summary updates.

Changes in MiB from the initial RSS of the largest WebContent process per run. Each pair of numbers gives rounds one and two.

| Mac | Phase | After 512 actions | After clear + 15 s |
| --- | --- | ---: | ---: |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529243) | control | 0 / 1 | 2 / 2 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529243) | serialize | 7 / 6 | 9 / 8 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529243) | render | 20 / 20 | 21 / 22 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529243) | noSummary | 63 / 65 | 64 / 67 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529243) | full | 100 / 98 | 102 / 99 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529592) | control | 0 / 0 | -3 / 1 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529592) | serialize | 6 / 7 | 1 / -28 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529592) | render | 17 / 17 | 19 / 19 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529592) | noSummary | 62 / 59 | 63 / 60 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53234928752/job/164856529592) | full | 94 / 97 | 95 / 99 |

All 20 offline restarts passed. The dominant PID stayed the same within each run. Additional WebContent processes appeared during some Apple Silicon samples. Each cleared page had 547 elements and zero tracked archive workers at the final checkpoint. There were 1,024 suppressed summary calls per noSummary run. Updating summaries accounted for a difference of 32–38 MiB. This also changes timing and browser scheduling. It cannot identify any single retained object. Growth of 59–65 MiB remained with summary updates disabled.

## Summary reuse

[Matched comparison](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652) · [Workload](https://github.com/jakcmencz/sentinel-ir-pwa/blob/6a4ba5dfcbceca18e1d34ad79d3d96116eafa6c2/scripts/measure-summary.mjs)

Each Mac built the original and candidate sources, then ran them in original, candidate, candidate, original order. Each run used a fresh browser, one automated setup scan of the same single-file ZIP, a 16 s wait and 512 further offline scans with the full summary enabled. The test checked summary text consistency, scan counts and element reuse. A reference to the first indicator cell was held during the workload on both versions. Times include test instrumentation.

| Mac | Order | Source | PID | Start MiB | End MiB | Growth MiB | Growth after clear + 15 s MiB | Time ms |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649726) | 1 | d6974622 | 15510 | 179 | 279 | 100 | 102 | 16821 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649726) | 2 | f897452b | 17265 | 176 | 263 | 87 | 88 | 7622 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649726) | 3 | f897452b | 18435 | 177 | 263 | 86 | 87 | 7048 |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649726) | 4 | d6974622 | 20073 | 174 | 273 | 99 | 100 | 8253 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649296) | 1 | d6974622 | 1846 | 228 | 325 | 97 | 95 | 5101 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649296) | 2 | f897452b | 2409 | 229 | 312 | 83 | 54 | 5657 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649296) | 3 | f897452b | 3433 | 231 | 307 | 76 | 77 | 3911 |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235879652/job/164859649296) | 4 | d6974622 | 4521 | 232 | 321 | 89 | 91 | 3800 |

All eight offline restarts passed. No tracked archive workers remained after clearing. Additional WebContent processes were present during the first candidate sample on Apple Silicon. The spread in elapsed time and low repeat count preclude a general throughput claim. RSS growth alone cannot establish a leak.

### Regression checks

The [initial PR job](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53235896638/job/164859704719) failed because the new test waited 45 seconds for a completed scan on an archive rejected during inventory. A [comparison with the same input](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53236443679/job/164861449233) showed the same rejection on both builds. A readable ZIP with a Windows filename warning completed on both. The [test-only follow-up](https://github.com/jakcmencz/sentinel-ir-pwa/commit/e9a0dbd77c037b5a566ca566cc64bec9f193cbfb) checks that this warning disappears on clear and replacement. The measured product source is unchanged.

[Final PR CI](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53236585332) passed 259 tests with six skips and zero failures, including the corrected test. WebKit and Firefox passed six of six each. [Interruption smoke tests](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53236585268) completed four cycles each on emulated Android, iPhone and desktop, including final offline reloads with no observed page errors, outside requests or downloads. The PR did not deploy.

## Phone follow-up

The [standalone observer](../scripts/phone-battery.mjs) passed [four synthetic tests](../scripts/phone-observer.test.mjs). A local CLI exercise used synthetic values across nine 21-sample windows. The [attended protocol](realme-gt-cs.md) compares idle, ten reviews with ten loads, and ten reviews with one load over matched 20-minute windows. The operator confirms the workload. The observer cannot control the PWA or verify radio state, screen brightness or foreground status. Use at least three complete windows per phase, inspect starting conditions and report whole-phone battery drop in percentage points and changes in battery temperature. Stop the PWA manually if the phone warns or feels unusually hot.
