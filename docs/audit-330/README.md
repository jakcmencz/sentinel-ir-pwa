# Sentinel IR PWA • 330-minute user journey audit

**Five profiles passed. macOS remains open.** Each of the six measured sessions ran for at least 19,800 seconds after warm-up. The Intel Mac completed the timed loop but failed the final offline reload. No partial sessions are added to the counts.

[App revision b9939119](https://github.com/jakcmencz/sentinel-ir-pwa/commit/b99391190161f86548f0b71a94b07a1f2b62420d) includes [#119](https://github.com/jakcmencz/sentinel-ir-pwa/pull/119), [#120](https://github.com/jakcmencz/sentinel-ir-pwa/pull/120) and [#121](https://github.com/jakcmencz/sentinel-ir-pwa/pull/121). [Deployment](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52529344685) and [short checks on the live site](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52530852263) passed. The long tests ran on local production builds using the merged source. The audit branches add test code only.

## Direct links to the individual jobs

| Platform and evidence | Result | Completed rounds | Measured seconds | First → last median, ms |
| --- | --- | ---: | ---: | ---: |
| [PC · Chromium / Ubuntu](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52530591064/job/162522725441) | PASSED | 22668 | 19800.756 | 757 → 765 |
| [Windows · Chromium](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52530591064/job/162522724911) | PASSED | 16288 | 19805.360 | 1052 → 1037 |
| [Linux · Firefox / Ubuntu](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52530591064/job/162522725209) | PASSED | 19576 | 19806.102 | 735 → 762 |
| [Android · Chrome / API 35 emulator](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52532314187/job/162528655626) | PASSED | 18048 | 19801.266 | 965 → 1005 |
| [iOS · Safari / simulated iPhone 16, iOS 18.5](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52531650857/job/162526370240) | PASSED | 19576 | 19803.087 | 1028 → 831 |
| [macOS 26 Intel · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52592190930/job/162736276421) | FAILED | 5116 | 19858.697 | 2474 → 3427 |

[Per-job summaries and samples](./platform-results.json) retain the measurements after the Actions artifacts expire. First and last columns compare the first and last ten minutes of each timed loop. The total measured time may include finishing a group of four rounds and checking a final reload. Each round is a scripted workflow. Desktop and mobile actions differ, so timings cannot rank hardware.

## Open finding on desktop WebKit

* [Apple Silicon run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52533711564/job/162533438971) stopped after 7,191 completed rounds and 4 h 17 min. A secondary WebKit page crashed while waiting for the first 100 files of a 101-file ZIP to finish. The main draft state immediately after that crash is unknown.
* [Intel run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52592190930/job/162736276421) used the same app revision, tracked the main document by reference, disposed test handles and sampled process memory. The main document survived 5,116 rounds. No secondary crash was recorded. After the measured loop, navigation started but the load event did not arrive within 30 seconds. The final reload check failed.
* The 101-file ZIP path in the persistent tab, including continuation, rose from 2,231 to 12,074 ms median. In the temporary tab the first 100 files took 1,856 to 1,887 ms. Editor analysis moved from 81 to 83 ms. The two ZIP paths have different work and lifetimes.
* From round 1 to 5,000 the largest sampled resident set in the test's WebKit-related process group grew from 218 to 3,151 MiB. The sampled DOM count stayed at 547. The process filter also matches Playwright and MiniBrowser. RSS includes shared pages and process identity can change. These measurements do not identify a leak or assign the fault to the app, automation or browser.
* Next isolation test on the same Mac image and browser version should compare repeated 101-file scans in one tab with fresh tabs, keeping archive content and continuation identical. Include an editor-only control and track worker termination, process IDs, memory and the final reload separately. Preserve the 30-second failure threshold.

The [early Mac timing check](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/52530591064/job/162522725419) in the shared desktop workflow failed on a one-millisecond difference in WebKit time origin. It explains the red group icon. Its result is excluded. The other three desktop job links above show their own conclusions.

## Scope and limitations

* Desktop tests stopped the loopback server and put the browser context offline. They edited drafts, opened fullscreen, reviewed results, queried Czech help, refused permission after changing languages, cancelled ZIP clearing and continued a 101-file scan. A secondary tab checked synthetic clipboard operations and stale references. The test intercepted clipboard writes and counted unexpected downloads.
* The mobile tests drove DOM actions in an embedded app on Safari in the iOS simulator and Chrome in the Android emulator. The app host rejected asset requests after cache preparation. A separate local endpoint recorded measurements. Both devices attempted one service worker update while the host was disabled. The embedded AI dialog correctly stayed locked. Top-level permission and rotation behavior was checked separately in the short browser profile tests.
* Across the five passing jobs, no checked draft was lost and the test observed no page errors. No horizontal overflow was found in the sampled layouts. The checks do not cover real phones, touch keyboards, battery use, installed-app lifecycle, live models, external MCP clients or system-wide traffic.
