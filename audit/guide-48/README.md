# Free text and touch navigation

Exploratory results from build 22f4fd7ca6895262f28bcff41b3ec57ac8eb94c7. This is a separate set from the 164 regression questions. I wrote 24 new pairs of synthetic prompts after the build was fixed, assigned one of six target topics before running them, and kept all results including misses. No user messages or telemetry were used.

At 360 × 800 in touch-enabled Chromium with the local server stopped and browser offline, 14 of 24 English and 12 of 24 Czech prompts opened the target heading directly. Of the 22 other responses, 11 returned the fallback and 11 opened a different topic. A different topic may still be useful, for example the general signals guide also explains low risk. This measures exact routing, not correctness of every sentence.

After each response the script tapped the decision menu and the known target. All 48 attempts reached that heading. That is a reachability check with a known destination. It says nothing about whether a first-time user would find or understand it. There were no observed requests during the questions.

From the repo root, with Node and Playwright Chromium installed, run `npm ci`, `npm run build` and `node audit/guide-48/replay.mjs`. Optionally set PWA_TEST_CHROMIUM_PATH to your Chromium executable. The script prints fresh observations. Missing menu navigation or network requests fail the run. Free-text misses are printed for review, not hidden behind a passing exit code. Use fresh prompts for future evaluations.
