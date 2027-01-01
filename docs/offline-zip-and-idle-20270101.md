# Offline reliability measurements · 1 January 2027

[PR #128](https://github.com/jakcmencz/sentinel-ir-pwa/pull/128) · [baseline 49cf9e6b](https://github.com/jakcmencz/sentinel-ir-pwa/commit/49cf9e6be8ff1700bfd063ec913de3cfba207640) · [first iteration f42b75ea](https://github.com/jakcmencz/sentinel-ir-pwa/commit/f42b75eaeab981413b634580a02d758b9cbc7ddd) · [candidate b700e200](https://github.com/jakcmencz/sentinel-ir-pwa/commit/b700e20089bde435e21827d7966c4892f221aa8f)

Use the job links to inspect log records. These are count-based comparisons using synthetic data, separate from the [previous four-hour run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53150985516). No four-hour pass is claimed here. Each revision has its own browser and offline session. Paired builds share a runner within each job. Avoid comparisons of absolute times across separate runners.

## WebKit · which part matters?

In the [isolation job](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53187860007), each condition used a fresh context and 480 operations with two same-named ZIPs, alternating expected content. Times cover the whole loop including the sampling harness. The array-buffer variant transferred bytes and reconstructed a Blob in the worker. The control only read a File on the page. A worker was recycled after 128 reads at most.

| Test | [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53187860007/job/164706157583) time / RSS change | [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53187860007/job/164706157357) time / RSS change |
| --- | ---: | ---: |
| New worker, File | 69.53 s / +103 MiB | 10.85 s / +104 MiB |
| Bounded reuse, File | 14.77 s / +34 MiB | 2.09 s / +41 MiB |
| New worker, transferred bytes | 67.64 s / +103 MiB | 12.07 s / +101 MiB |
| Bounded reuse, transferred bytes | 13.54 s / +33 MiB | 2.08 s / +40 MiB |
| Page-only control | 4.08 s / 0 MiB | 0.52 s / +2 MiB |

Worker lifetime had the largest observed effect. The product keeps File transport. It separates inventory, analysis and source workers and reuses a worker only after a successful terminal reply. Failed or canceled operations terminate it. A request identifier protects same-name replacements. Idle workers expire after 15 seconds, shortened to 3 seconds on clear, and are dropped on backgrounding, connectivity changes or a required reload. The code keeps the existing lazy inventory, editor revision check and explicit replacement confirmation.

## Reproducing the iPhone warning

The [earlier published-build check](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53150985516/job/164589870479) failed on a page error. [Ten local repeats per build](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188317387/job/164707599455) passed on the baseline and first iteration. The [rotation diagnostic](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188730109/job/164708899249) then reproduced it on the baseline. Its red result remains visible. Look for `EVENT` and `OBSERVED primary inventory 0`. The last printed stage is where the accumulated error was asserted.

- WebKit 27.2 with iPhone 13 emulation reported an undelivered ResizeObserver notification at 1,721 ms in a partial scan, focus on `archive-detail-title`, viewport 390 × 664. Two body deliveries recorded heights of about 4,963 and 5,085 CSS pixels. This locates the symptom during lazy inventory expansion. The trace cannot identify a specific internal engine bug or prove the launcher wrote the change.
- The final version schedules Help placement from DOM, font and viewport changes, outside body resize delivery. Its own style writes are excluded. It does not filter page errors. The [final run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143254) recorded zero ResizeObserver deliveries and zero errors over 24 ZIP/Help cycles, 96 timed viewport changes and a final offline reload. Ten additional two-tab smoke checks passed. These are viewport changes on Linux WebKit, not tests of Safari hardware or a physical keyboard.

## Full offline ZIP cycles

Each cycle uses two archives, three preview reads, a canceled pending read, same-name replacement and draft protection. The workload includes 101-entry continuation, 2 MiB boundary cases and a second offline tab every 16 cycles. Preview time is the sum of three postMessage-to-reply intervals per cycle, excluding construction. Whole-cycle timing includes UI work. The previous four-hour campaign used different timing boundaries.

The first iteration ran 320 cycles per revision on [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188317387/job/164707599451) and [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188317387/job/164707599156). Combined median preview time fell from 302 to 53 ms and 172 to 39 ms respectively. Both reduced 960 preview worker starts to eight. The final candidate also uses the existing bounded batch reader for previews up to 2 MiB, retaining range reads above that threshold.

Final paired runs, 160 cycles per build, 480 previews each. Intel ran baseline first, Apple Silicon candidate first. No retries or concatenated sessions. Each row tracks the largest observed WebContent process by RSS. Each observed PID stayed constant within its session. Windows cover the first and last 32 cycles.

| WebKit host / build | PID | RSS MiB first → last | Cycle median / p95 ms | Three previews median ms | Preview windows ms | Final offline ready ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Intel / 49cf9e6b | 2606 | 326 → 663 | 769 / 1755 | 304 | 255 → 351 | 362 |
| Intel / b700e200 | 6126 | 335 → 546 | 384 / 1839 | 27 | 24 → 24 | 292 |
| Apple Silicon / 49cf9e6b | 2858 | 358 → 666 | 485 / 1190 | 172 | 242 → 139 | 222 |
| Apple Silicon / b700e200 | 1616 | 372 → 582 | 250 / 1097 | 15 | 22 → 15 | 197 |

In each final pair, preview starts fell from 480 to four. The Intel cycle median halved, while p95 **increased** from 1,755 to 1,839 ms. There were no reported incidents, unexpected page errors, outside requests, downloads or failed final offline reloads. [Intel job](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143251) · [Apple Silicon job](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710142946).

## Sustained single-entry previews

Each session opened one small deflated Unicode source 10,240 times through the app button. The observer checked the content of every response, declined the editor overwrite every time and verified the original draft at each checkpoint. All 80 workers retired at 128 reads each. Each page reloaded offline at the end. Measurements span the first and last 256-action blocks, with RSS measured at their ends. This isolates repeated preview work. It excludes multiple large archives, repeated acceptance into the editor and extended idle periods.

| WebKit | Build | PID | RSS MiB | Median ms | p95 ms | Whole loop |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188580158/job/164708424407) | First iteration | 2368 | 203 → 341 | 20 → 37 | 30 → 56 | 305.84 s |
| [Intel](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143268) | Final | 2351 | 205 → 289 | 7 → 7 | 23 → 17 | 112.52 s |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53188580158/job/164708424687) | First iteration | 1789 | 253 → 353 | 9 → 16 | 16 → 25 | 133.85 s |
| [Apple Silicon](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143206) | Final | 1639 | 266 → 353 | 4 → 3 | 8 → 6 | 44.15 s |

Early-to-late median slowdown was absent in the final preview-only runs. Separate runners and two simultaneous code changes prevent isolating the snapshot's exact contribution. **Residual RSS growth remains open.** RSS includes caches, native allocations and allocator reservations. It does not identify a leak or establish a hard memory ceiling. Next measure retained allocations across quiet windows and large mixed ZIPs against the same baseline over several hours. Keep tracking Intel tail latency.

## Mobile interruptions

[Final Android profile](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143142) and [final iPhone profile](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143172). Each build completed 32 cycles, 32 first batches and 33 ready measurements per profile, including final offline reload. No reported page errors, crashes, downloads or off-origin requests. Pixel 7 Chromium and iPhone 13 WebKit were Playwright device profiles on Linux. All rows show baseline → candidate, in milliseconds. The harness uses the upper middle observation as the median.

| Profile | Median cycle | p95 cycle | Median ready | Median first batch |
| --- | ---: | ---: | ---: | ---: |
| iPhone | 2,571 → 2,673 | 3,163 → 3,126 | 173 → 179 | 302 → 304 |
| Android | 1,383 → 1,382 | 1,632 → 1,663 | 152 → 150 | 189 → 190 |

The iPhone median rose 4.0% while p95 fell 1.2%. Total time for 32 cycles went from 80.77 to 81.33 seconds. This short, fixed-order sample gives no evidence of a consistent mobile speedup. The candidate's first and last eight iPhone cycle medians were 2,722 and 2,673 ms. Keep tracking on physical hardware and longer runs.

## Regression checks

The [final PR build](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189080771/job/164710004934) passed 255 tests with zero failures. The six skipped cross-browser tests ran separately in [WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189080771/job/164710005148) and [Firefox](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189080771/job/164710005217), 6/6 in each. The [desktop and mobile interruption checks](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189080721) also passed. Deployment was skipped. Synthetic timer tests cover sleep, clock rollback, session replacement and disarming. Browser tests include injected late replies and an obstacle appearing over the Help anchor without a window resize.

## Local model inactivity

The [final Qwen3 check](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188/job/164710143207) verified the pinned 396,704,416-byte GGUF and used single-thread CPU inference in Chromium on Linux. Model preparation took place before disconnecting. The local server was stopped for the workload. Three loads, two automatic unloads, one manual unload, six accepted rankings of synthetic editor and ZIP reports, zero rejections, no page errors, outside requests or downloads. Final offline reload passed. Median review latency was 9.35 s and p95 was 9.36 s across six observations. The recorded 7.70 s load time is the last load. The script's workMs covers only the initial pair of reviews. Idle waits and subsequent checks are included in elapsedMs.

| Condition | Unload observed | Browser process CPU delta | Report and result retained | Other tab acquired review lock |
| --- | ---: | ---: | --- | --- |
| Visible | 300.02 s | 0.31 CPU s over 270.10 s | Yes | Yes |
| Simulated hidden flag and visibility event | 60.35 s | 0.03 CPU s over 45.01 s | Yes | Yes |

The check used real elapsed time. The hidden transition was injected, without real OS suspension. Sampling used summed Chromium process CPU counters, not a model-only profiler. Counters may change with process churn. Inference is a different workload from idle. The timer only arms while a loaded GGUF model is idle. It rechecks expiry on return, preserves active review timeouts and never reloads automatically. The browser may defer callbacks in a suspended page. The inactivity policy is independent of device temperature.

## What remains unverified

No real phone, battery sensor, native Safari, thermal throttling or physical keyboard was available. [Android observation protocol](phone-measurement.md) · [standalone observer](../scripts/phone-battery.mjs) · [synthetic validation tests](../scripts/phone-observer.test.mjs). No device results have been inferred from CI.

Evidence for this report came from job logs, including per-block observations, and the workflow sources. Artifact names were checked through the GitHub API. ZIP artifact contents were not used. [Final diagnostic workflow](https://github.com/jakcmencz/sentinel-ir-pwa/blob/16eaec039093530d52574f7af7de9b1cd0073f5d/.github/workflows/offline-pairs.yml) · [Final run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53189124188).
