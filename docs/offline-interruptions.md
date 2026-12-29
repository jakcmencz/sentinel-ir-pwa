# Offline interruptions

Run these checks against a production build of the PWA. The runner needs the agent export feedback from #120. It never uses the live site. All ZIP contents and editor text are synthetic. Clipboard writes are intercepted in the test page and download attempts are counted and cancelled. No model is downloaded and no MCP client is started.

## Reproduce

From the repository root with Node 22.12 or newer:

```sh
npm ci
npx playwright install --with-deps chromium webkit
npm run build
node scripts/interruptions.mjs desktop smoke
node scripts/interruptions.mjs android smoke
node scripts/interruptions.mjs iphone smoke
```

The desktop uses Chromium. The Android and iPhone options use Playwright's Pixel 7 Chromium and iPhone 13 WebKit profiles on the host. They exercise touch and small screens. These are browser profiles, without native keyboards, OS task switching or physical radios.

For a sustained run use `two-hours` or `four-hours` in place of `smoke`. The timer starts after cache preparation, HTTP server shutdown and browser disconnection. A profile runs for at least 7,200 or 14,400 seconds, finishing the current group of four rounds and a final offline reload. The same browser context stays open. Each reload creates a fresh document. This tests repeated visits and does not measure continuous growth within one document.

The **Offline interruption checks** workflow runs a short matrix for relevant pull requests. Once the workflow is on the default branch, its manual duration selector can start all three profiles in parallel. Each job has its own checkpoint and a failure does not stop the other profiles.

## What must survive

1. Edit a draft. Load a 101-file ZIP and verify that the first batch inspected 100.
2. Hold a detailed clipboard write. Try an agent download and decline (also exercise Escape on desktop). On mobile replacement rounds, turn to landscape inside the dialog and back to portrait after closing it. Verify the notice in both orientations. Resolve or reject the write. The notice must still explain that no download started.
3. Pick a different ZIP with the same name and cancel replacement. Verify the original identity and continuation control. Accept AI permission for a copy. The user must still initiate the copy separately.
4. Hold that agent copy and change the report. Then finish the old write. Copy the current summary with the button near the bottom edge. Check that the entire receipt fits on screen without the floating help button covering it. Verify the fresh report, path omission, analysis identity and reference lookup.
5. Clear the ZIP. Keep the editor draft until the intentional reload. After reload, check that permissions and report state are reset. The test accepts the native unload prompt for its own synthetic draft.

| Round | Report change while agent copy is pending | Agent write | Earlier detailed write |
| --- | --- | --- | --- |
| 1 | Continue to 101 | Completes | Rejected |
| 2 | Replace with 2 files | Completes | Rejected |
| 3 | Continue to 101 | Rejected | Completes |
| 4 | Replace with 2 files | Rejected | Completes |

Continuing must retain the analysis ID and increase the revision. Replacing must issue a new ID at revision 1. Both must refuse the old reference. After replacement the new reference must open the correct file.

## Evidence

Inspect `test-results/interruptions/<profile>/summary.json` or the per-profile artifact. Only `passed` with the requested duration counts. `running`, missing or incomplete output is inconclusive. The runner stops at the first failing step and records the last completed round count. The artifact contains counts, timing and a step name, without ZIP contents or clipboard data. The external request counter covers Playwright-observed HTTP(S) requests outside the local origin. It is not a system-wide network trace.

The final summary records median, p95 and longest round in milliseconds. `firstWindowMs` and `lastWindowMs` compare medians of rounds started during the first and last ten minutes of the selected duration. These windows overlap for smoke checks. They measure whole scripted journeys, including reload and browser automation, not the latency of an individual tap.
