# Offline archive replacement and editor changes

**30 December 2026 · [PR #122](https://github.com/jakcmencz/sentinel-ir-pwa/pull/122) · [tested application eab12861](https://github.com/jakcmencz/sentinel-ir-pwa/commit/eab12861fec0968ee06d4c121008a226dadfb4e2)**

Four of the seven original environments passed the rapid replacement workload for two hours. Keep the release on hold. The PR build failed in Firefox on Linux and WebKit on Apple Silicon. Safari in the iPhone simulator also returned failed analyses for valid inputs.

## What the user did

Each complete round created a multilingual draft, selected a ZIP, began reading source and edited the draft before the reply. The test declined a replacement, then picked a second archive while another source read was pending. Both archives were called `project.zip`. Each contained `src/same.js` with different content. The test rejected an editor overwrite, then explicitly accepted the new source, verified its exact contents and cleared the report. It also checked the AI and MCP controls stayed locked.

Every fourth first ZIP required continuing a 101-file analysis from page two. Every 16 rounds the second ZIP exercised the exact 2 MiB limit and one byte above it on consecutive rounds. Desktop jobs also edited a separate offline tab once per 16 rounds. The main tab retained its own text. The rapid steps intentionally occur in the same JavaScript task. This stresses event ordering beyond ordinary manual input.

## Original workload

Each profile had an independent 7,200-second target after offline preparation. The final reload kept the 30-second deadline. Counts below are fully successful rounds before the last reported step. No combination of partial runs counts as a pass.

| Profile and job | Result | Rounds | Elapsed seconds | Median round, first → last 10 min | Final load |
| --- | --- | ---: | ---: | ---: | ---: |
| [PC · Chromium / Ubuntu](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163437169) | passed | 10132 | 7201.2 | 655 → 663 ms | 252 ms |
| [Windows · Chromium](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163437662) | passed | 9644 | 7203.4 | 661 → 662 ms | 127 ms |
| [Linux · Firefox](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163436992) | failed | 3985 | 2063.5 | — | — |
| [Mac Intel · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163437112) | passed | 5776 | 7205.4 | 1208 → 1290 ms | 2890 ms |
| [Mac ARM64 · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52722620441/job/163171906572) | failed | 7598 | 6199.1 | — | — |
| [Android · Chrome](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163437000) | passed | 3816 | 7205.5 | 1703 → 1811 ms | 829 ms |
| [iPhone · Safari](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52722620441/job/163171906922) | failed | 58 | 114.8 | — | — |

Desktop load is the browser load event. The Android time includes readiness checks in the embedded page. Desktop jobs stopped the server and switched the context offline. On mobile the application host rejected assets after cache preparation. A separate local endpoint received the measurements. The Android run observed one service worker update request to the disabled host. The test did not meter device-wide traffic.

## What failed

- **Firefox 162.0.1 on Linux.** The first run stalled during replacement. [Per-file recording](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52726387346/job/163184649208) captured an inventory timeout after 3,936 successful rounds. The latest edit was present. A subsequent small archive also timed out. [Reloading after each 500 cleared reports](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52733162131/job/163207532329) still failed after 3,872 good rounds. [Waiting for the previous read to finish](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52733162131/job/163207533111) passed 9,480 rounds in two hours with a 110 ms reload. The timing of cancellation matters. These observations cannot identify which browser resource is responsible.
- **Apple Silicon.** WebKit reported a page crash during round 7,599. The last WebContent RSS sample was 1,193 MiB at round 7,500. That sample does not establish a crash cause.
- **iPhone simulator.** The first failure was a mismatch in the number of completely analyzed files after switching to B. [A rerun](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52727029015/job/163204489032) showed two failed engine calls even on A. The UI reported both failures and retained text indicators. [An instrumented synthetic build](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52742325385/job/163238392550) recorded a RangeError mentioning memory on both files in iOS 18.5. The same class of exception affected the first three entries of the following batch. The same batch recorded 98 complete entries. A [different simulator host](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52742218111/job/163238021173) received batch-start but no entry within the test's 60-second allowance. The app's own batch watchdog is 120 seconds. That event is a separate observation.

## Intel Mac isolation

The [original five-and-a-half-hour test](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52669306311) grew to 4,299 MiB by round 9,000 and missed the final reload deadline. The following checkpoints compare resident memory of the largest WebContent process. The rows use different browser sessions and workloads.

| Workload at 5,500 rounds | WebContent RSS | Final reload over its full run |
| --- | ---: | ---: |
| [Editor only](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52722691924) | 347 MiB | 204 ms |
| [Two-file ZIP only](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52722691924) | 632 MiB | 4,390 ms |
| [101 files every fourth ZIP](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52728296018) | 832 MiB | 1,308 ms |
| [New replacement workload](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720100784/job/163163437112) | 1,114 MiB | 2,890 ms after 5,776 rounds |
| Original mixed workload | 2,965 MiB | Over 30 seconds after 9,104 rounds |

[File selection comparison](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52719182174) showed 449 MiB with Playwright and 447 MiB with in-page input after 500 two-file ZIPs. [Worker lifetime comparison](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52720287082) confirmed the expected contents in 1,200 iterations per variant. Reusing the workers for groups of 16 reduced median time over the last 100 iterations from 287 to 41 ms. RSS rose by 170 MiB between rounds 200 and 1,200 with reuse, versus 65 MiB with fresh workers. The data does not establish a general memory fix.

## Separate experiments

These are separate synthetic prototypes. No change was merged or deployed.

- [Cancel the queued source read](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52741413789/job/163235299968). Scheduling the source worker for the next task and cancelling the scheduled start on replacement passed 9,044 rapid rounds in Firefox. The test verified that the superseded worker never started. It still exercised a genuine pending read during the first edit. A [macOS 15 ARM64 rerun](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52754465369/job/163288036401) crashed after 592 rounds. That run used a different OS image from the original ARM64 job.
- [Reuse an initialized batch parser](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52744610791/job/163246091120). On a simulated iPhone 16 running iOS 18.5, 8,860 rounds passed with zero recorded incidents. The prototype keeps at most one idle analysis worker, and only after all candidates were processed without failures or interruption. It retires this worker after 64 batches or 30 seconds idle, whichever comes first. Inventory and source-preview workers remain single-use.
- [Combined prototype](./combined-experiment.patch). This application-only patch is based on `eab12861`. Applying it reproduces the tested `src/archiveInventory.ts` exactly. The full harness is in the [desktop audit branch](https://github.com/jakcmencz/sentinel-ir-pwa/tree/audit/122-offline-combined). The iPhone follow-up changes workflow selection only. The original matrix also contains a cancelled iOS queue entry, so inspect the individual jobs.

| Combined build | Result | Successful rounds | Elapsed seconds | Median round, first → last 10 min | Final load |
| --- | --- | ---: | ---: | ---: | ---: |
| [Linux · Firefox](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52766219464/job/163319155799) | passed | 14136 | 7201.0 | 425 → 402 ms | 134 ms |
| [Mac ARM64 · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52766219464/job/163319155758) | passed | 10716 | 7201.2 | 522 → 689 ms | 451 ms |
| [iPhone 16 · Safari](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52769028989/job/163328738028) | failed | 7621 | 7202.6 | 923 → 807 ms | 1321 ms |

Safari completed 7,628 attempts, of which 7,621 succeeded and seven had incomplete coverage. The median round times above include only successful rounds. The final reload succeeded. The job still failed as required. All seven incidents preserved the exact draft. The last 5,375 rounds passed without another incident.

| iPhone attempts, counted from 1 | Elapsed time | Observed outcome |
| --- | --- | --- |
| 2,219–2,221 | 37:09–37:12 | Failure on B, then two failures on A |
| 2,250–2,253 | 37:44–37:49 | Failure on B, then three failures on A |

**Testable hypothesis.** Both clusters begin at a predicted parser replacement. A full normal round uses two batches. Every fourth round, starting at index zero, uses a third for continuation. The first failing B was batch 4,993, directly after 78 groups of 64. After the first cluster the next 28 successful rounds used 63 batches. The following A consumed batch 64 and B failed again. This reconstruction assumes no intervening idle eviction. A failed batch retires the worker. The final run did not capture exception names, so the RangeError seen in a separate diagnostic run is only a possible explanation.

The incident snapshots have an inconsistent worker history index (1,629) even though their outer round counters and summaries change. Use the outer counter, timestamps and visible summaries. Worker lifetime was inferred, not directly measured. For a follow-up, assign generation IDs at construction and record initialization separately from individual parses. Compare the same session with rotation after 32 and 64 batches. Keep every failure visible and retain the draft.

On ARM64 the median round went from 522 to 689 ms. WebContent RSS grew from 364 MiB at round one to 1,166 MiB at round 10,500. At round 7,500 the original and combined jobs sampled 1,193 and 1,087 MiB respectively. One successful two-hour run cannot explain the earlier crash or establish a memory plateau.

### Recommendation

Keep the combined patch experimental. Its parser can remain alive briefly across separate archives, including after clearing a report. Review how explicit clearing, cancellation, page hiding and application updates should dispose of parser state. Add regressions for a reply arriving from the previous request, explicit disposal and rapid replacement across files with different content. Run all seven environments on one reviewed build and repeat the original long Intel workload before closing the issue. No experiment here automatically reloads a user's live page to recover resources.


## Scope and reproducibility

The production PR was unchanged. Each job link identifies a dedicated branch and workflow. [Machine-readable evidence](./measurements.json) retains summaries, memory samples, selected incidents and run URLs. Jobs cancelled before assignment and a recorder startup failure are excluded from application verdicts. The file records the last observed attempt of each workflow job. It makes no claim that cancelled jobs ran a browser.

Mobile tests used Chrome in an Android API 35 emulator and Safari in simulated iPhones. UI actions used the DOM in a same-origin frame. The test does not measure a hardware keyboard, touch accuracy, device temperature, battery drain, installed-app lifecycle, live models, external MCP clients or physical phones.
