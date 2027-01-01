# Sentinel-IR PWA

**Offline-first code and ZIP analysis on your phone or PC.**

🛜&nbsp;**No&nbsp;Wi-Fi**&ensp; 📶&nbsp;**No&nbsp;mobile&nbsp;data**&ensp; ✈️&nbsp;**Airplane&nbsp;mode**

[🚀 **Launch the live app**](https://jakcmencz.github.io/sentinel-ir-pwa/) while connected and wait for **Offline ready**. You can then use it online or offline. Your code stays in your browser either way.

[ZIP](#zip-project-analysis-experimental) · [Local AI](#optional-offline-model-files-experimental) · [MCP](#use-with-ai-agents-mcp) · [Install on a device](#install-on-your-device)

<a href="https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/offline-stress.jpg">
    <img src="docs/offline-stress.svg" alt="Four-hour offline stress test. Two simulated phones completed 14,304 cycles. Android median cycle time rose 36%. Phone battery use and temperature were not measured.">
  </picture>
</a>

**Audit date** 1 January 2027 · **Tested build** 0.2.0 (development) · [`bbd15b7c`](https://github.com/jakcmencz/sentinel-ir-pwa/commit/bbd15b7c751dfe6909e1674fad6a83ec10d12b47)

[**View audit logs**](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495) · [**Test methodology**](https://github.com/jakcmencz/sentinel-ir-pwa/blob/770e8e372c92492305a0c18a7a8fdf5b3497f382/docs/pwa-4h.md) · [Browse the source code](https://github.com/jakcmencz/sentinel-ir-pwa)

<details>
<summary>Mobile simulations (14,304 cycles) and Qwen3</summary>

Each simulated phone ran for four hours offline. The two profiles ran in parallel. The workload included page reloads, ZIP replacement and clipboard handling. Both profiles passed the final offline reload.

| Profile | Measured result |
| --- | --- |
| ✅ [Android · Pixel 7 · Chromium](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468540820) | 7,488 cycles |
| ✅ [iPhone 13 · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468543488) | 6,816 cycles |
| ✅ [Qwen3 · Linux CPU](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468541921) | 1,972 evaluations, 124 model loads and 124 unloads |
| ✅ Network activity | The three profiles recorded zero external requests during measurement. |
| ⚠️ Android performance | Median cycle time rose from 1.63 s in the first 10 minutes to 2.22 s in the last 10 minutes (+36%). |
| ⚠️ Battery and heat | These tests did not measure power consumption or temperature on a physical phone. |

The mobile total counts repeated cycles across the two browser profiles. Qwen3 ran separately on a Linux CPU using synthetic editor and ZIP reports. Its evaluations are excluded from that total.

</details>

<details>
<summary>Desktop tests · Windows, Linux and macOS</summary>

Each profile ran for four hours offline and passed the final reload. Tests switched between ZIPs with identical names, checked that edits survived delayed reads, exercised the 2 MiB boundary and resumed a 101-file scan.

| ZIP session | Cycles | Median cycle time |
| --- | ---: | ---: |
| ✅ [Windows · Chromium](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468510526) | 36,193 | 358 ms |
| ✅ [Linux · Firefox](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468510327) | 29,768 | 395 ms |
| ✅ [macOS Intel · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468510006) | 12,913 | 1,037 ms |
| ✅ [macOS Apple Silicon · WebKit](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468509668) | 19,644 | 677 ms |

⚠️ **WebKit slowed down.** From the first to the last 10 minutes, median cycle time rose from 875 to 1,299 ms on Intel and from 499 to 974 ms on Apple Silicon.

⚠️ **WebKit memory grew.** The largest WebContent process kept the same process ID on each Mac. Its resident memory rose from 315 to 1,354 MiB on Intel and from 353 to 1,414 MiB on Apple Silicon. These samples alone cannot establish a memory leak.

**Offline reloads in Chromium on Linux.** The [first attempt](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164390079259) stopped after 7,540 cycles when an offline reload returned `net::ERR_ABORTED`. The [fresh four-hour run](https://github.com/jakcmencz/sentinel-ir-pwa/actions/runs/53087154495/job/164468509024) completed 8,356 cycles and passed the final reload. Neither desktop attempt contributes to the mobile total.

</details>

**No installation, account, or API key is required.** Sentinel-IR uses WebAssembly to analyze code locally without executing it or sending it to a server.

**Offline MCP** is optional. See [Offline MCP setup](#prepare-an-offline-mcp-server). To use the [Sentinel-IR MCP server](https://github.com/jakcmencz/sentinel-ir-mcp) with an AI agent, [prepare it separately](#prepare-an-offline-mcp-server). Node.js and dependencies must already be installed. A fully offline agent also needs a local model.

## Start here

1. **[Open Sentinel-IR PWA](https://jakcmencz.github.io/sentinel-ir-pwa/).** The first visit needs an internet connection.
2. **Try Token leak, AI model or Broken code.** Each shortcut checks an example and takes you to the findings. The example menu has 16 samples in five languages, including two simple comparisons. You can also choose **Paste code** to read your clipboard, choose **Open file or ZIP**, or drop a supported source file into the editor.
3. **Select Analyze locally after editing** or press **Ctrl / ⌘ + Enter**. Examples, opened files and code inserted with **Paste code** are analyzed automatically. If the browser denies clipboard access, use normal paste in the editor. On a phone, **Example result** or **Editor result** takes you past the editor and **Back to code** returns you to the input.
4. **Select a finding** to highlight the relevant line. If you see **Incomplete**, check the language and syntax. Try adding the missing closing parenthesis in **Broken code**, then analyze again.
5. **Wait for Offline ready before disconnecting.** This confirms that the browser cached the app shell and parser files.

**Important:** your source is not saved automatically. Copy or save your work somewhere safe before closing or reloading the page. Offline support does not mean automatic document storage.

**Application version: 0.2.0 (development).**

An installable, offline-first browser app for [sentinel-ir](https://www.npmjs.com/package/sentinel-ir). It analyzes JavaScript, TypeScript, TSX, Python and Rust in a Web Worker using WebAssembly.

**Your source code stays in the browser. It is not uploaded and is never executed by this app.** There is no hosted analysis API, server-side parser, required AI model, API key, account or analytics script. Optional on-device AI is separate from the deterministic analysis.

**Hosting privacy:** If you use the GitHub Pages version online, GitHub logs your IP address for security. Code and ZIP analysis take place in your browser. External services have their own privacy policies. See [GitHub Pages data collection](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection) and [Hugging Face privacy policy](https://huggingface.co/privacy) for those external services. Opening an external link is a separate online action.

The editor is session-only: Sentinel does not automatically persist source code. Copy or save your work elsewhere before leaving. This is not a secure-erasure guarantee: the browser's session handling, extensions, device keyboards, system clipboard and any explicitly downloaded files are outside Sentinel's control.

## Sentinel Assistant

Open **Help** or tap the round dragon in the bottom right. The shortcut stays at one anchor and temporarily hides when it would cover a control or the keyboard; the header Help button remains available. The guide opens in English regardless of browser language. Select **Česky** for Czech or **English** to switch back. Pick a topic or type a short question such as **Why did my ZIP stop?** The guide uses local keyword rules to select hand-written answers. Check the heading to see which question it matched. For example, how Sentinel handles your files and what a program could send if run are different questions. It works offline after the app is cached, with no AI, model download, chat history or remote service. Keep code and personal information out of questions.

- **Before I run code…** opens six short explanations in English or Czech. Use this menu if keyword search misses your question. These are general pointers. The guide cannot decide whether to run a program.
- **Show me where** takes you to a control and highlights it. You decide whether to use it.
- **Check status** asks for permission each time. It can read ZIP progress counts (including incomplete parses and text-only checks), the last core readiness indicator, this tab’s MCP pause state or the optional engine indicator on the model page. It never reads source text, paths, clipboard contents or report text. A snapshot can become outdated while a task runs.
- **Close** clears the current question and answer. Nothing is sent to a support team. If a question has no match, try a topic from the menu.

The guide lists model sizes from the same profiles as the model picker. Help on the separate model page is available offline once its optional engine has been prepared. After an update, check readiness before disconnecting.

## What it does

- Start with a harmless JavaScript example, use the **Paste code** button, open a supported source file, or drag and drop one. Clipboard reads are user-initiated, work offline when the browser permits, and never replace existing code after a permission refusal, empty clipboard or oversized text.
- Choose a language or use best-effort language detection. Automatic detection is a convenience, not a parser guarantee.
- The editor and file picker share a 2 MiB UTF-8 source limit. Oversized pasted text is blocked before parsing.
- **Full screen** expands the original editor without opening a separate dialog. Tap the code or **Keyboard** for typing. Use **Read only** to browse or select text without the keyboard, then **Edit** to resume. Closing full screen retains your edits.
- The footer identifies both the engine version and the frontend build (short commit SHA, including offline); a local build without a supplied SHA displays `local`.
- Read a short explanation for each example. Signals flag behavior worth checking. Select a line to inspect it. Longer lists show ten findings per page, with the full count in the Signals tab.
- Editing clears previous findings and disables copying until the next analysis. Editing part of a file keeps its filename so the engine can recognize a Cargo build script. Replacing the whole editor contents resets the filename.
- Inspect routes, imports, calls and signal IDs under **Facts**. **Size** compares UTF-8 bytes with minified JSON. **Compact IR** shows the structured result, including the original parser status and risk metadata. Review names and values before sharing the formatted JSON.
- Install the app where the browser supports it.
- Continue analyzing after the first successful visit, once the service worker has cached the app shell and all parser assets.

The analysis worker only allows same-origin fetches and rejects redirects. Its XHR, WebSocket, EventSource and WebTransport interfaces are disabled, and the page has a restrictive Content Security Policy. Source text is sent to the local Web Worker through structured cloning; it is not sent to the hosting server.

## ZIP project analysis (experimental)

Open a ZIP of up to 16 MiB using **Open file or ZIP** or **Open ZIP**. The app validates the archive directory and automatically inspects eligible source code, scripts, CI files and repository text locally. Turn off **Analyze automatically** for inventory-only mode. The 1,000-entry cap includes folders; the batch limits remain 100 files, 16 MiB actual decompressed bytes, 2 MiB per-entry, 90 seconds scheduling (120-second watchdog). The result separates complete AST parses, incomplete parses, text-only checks, skipped and failed files; rule locations and compact IR are available where supported. No files are extracted to disk or executed. One level of bounded npm-style gzip/USTAR (.tgz or .tar.gz) inside ZIP is supported; other nested archives, RAR, binary documents and encrypted files remain unsupported. Patch/diff and checksum manifests receive text-only pattern checks; patches are not applied. The separate **Verify SHA-256** action checks embedded supported checksum lists against exact file bytes locally. Nothing is declared safe simply because no patterns matched. The ZIP workers and licenses are cached offline. Canceling keeps completed results; **Continue remaining** resumes only unprocessed or budget-skipped candidates. **Analyze again** restarts after confirmation, and closing can discard the unsaved report. See **Automatic ZIP security review** below for scope and limits.

For consecutive ZIP scans in one tab, a successfully finished batch can leave one parser worker ready for the next scan. It has a 15-second idle timeout, shortened to at most 3 seconds after clearing the report. Background tabs can delay timers, so the app also checks the deadline before reuse. Canceling a scan, a worker error, or a failed entry retires that batch worker. Hiding the page via `pagehide` or requiring an update releases the idle worker. Clearing removes the ZIP report and selection immediately. It leaves the editor intact. Worker shutdown does not guarantee immediate erasure of browser memory.


The expandable **What Sentinel did not verify** panel describes actual archive coverage limits. Publisher identity, known vulnerability database checks, execution and complete cross-file data flow are outside scope.

See the [offline expansion roadmap](ROADMAP.md) for the next steps.

### Installation and build review

Open the **Installation & build review** section to find common npm manifests, install scripts, build configuration and CI entry points by filename. For readable package.json files it lists fixed lifecycle hook declarations (not their commands). The review shows existing parser/text/metadata status and available engine hints, with five priority files and a paginated inventory filter for the rest. It does not resolve actual install order, dependency hooks, implicitly executed build tooling or runtime behavior; no commands are run. The detailed report includes only fixed lifecycle names, not commands.

### Compare two ZIP versions locally

Expand **Compare two ZIPs**, choose the older and newer archive and select **Compare locally**. The comparison reads actual regular-file bytes (CRC and ZIP directory consistency checked), not just ZIP metadata or static-analysis signal counts. Added, removed, changed and same-byte results require readable content on the relevant side(s). It checks readable binary files too, without interpreting or executing them. Matching is conservative: duplicate/aliased paths and differing case or Unicode spellings are reported as unknown, as are unsupported codecs, unsafe paths, encryption and exceeded limits. Both directories must be readable before results are shown.

**Swap ZIPs** reverses the direction and repeats a finished comparison. When both ZIPs have different single top-level folders (for example GitHub branch downloads), choose **Compare inside folders** to ignore one folder on each side. Check the names first. Full paths remain visible and **Compare full paths** restores exact matching. Search indicates matches outside the current filter.

Expand **Changed lines** for a local UTF-8 preview. Minus lines show older line numbers and plus lines show newer ones. Binary data, unsupported encodings and large changes may have no preview. Limits include 64 KiB combined input per pair, 100 changed lines per preview and a shared work and output budget. These limits do not change byte comparison results.

Each ZIP is limited to 16 MiB and 1,000 entries, with up to 2 MiB per file and 16 MiB decompressed bytes per ZIP; a 90-second scheduling limit and 120-second watchdog protect mobile responsiveness. Nested containers are compared as opaque bytes, not recursively. The comparison does not examine file permissions, ZIP metadata, ordering or empty-directory differences and cannot prove that a project is safe or from a particular publisher. The file-by-file view is paginated, searchable and stays local, with no comparison data in agent exports. A replacement with an unreadable ZIP directory preserves the previous result. Clearing, accepting a replacement or canceling a comparison discards old results; the feature works after the **Offline ready** status.

## Install on your device

### Windows, macOS, Linux and Android

Use the **Install app** button when Chromium exposes its native install prompt. Otherwise open the browser menu and look for Install app or Add to Home Screen. Safari on macOS can add a site to the Dock from its File menu.

### iPhone and iPad

Use the browser's Share menu and choose **Add to Home Screen**. If your current browser does not offer that option, open the page in Safari and try again. Apple controls this final step; a website cannot force an iOS installation dialog.

PWA installation differs by browser and platform. The button gives a native prompt when the browser provides one, and an honest manual guide everywhere else. It does not pretend one click is available on every device.

## Optional permissions

Static analysis, ZIP inspection and the offline guide work without AI or MCP.
Choose **Enable AI tools** for browser model availability, reviews, AI prompt
and agent exports, or optional engine repair. After enabling, repeat the
requested export or repair. **Enable MCP setup** separately unlocks the
instructions, clipboard, pause and configuration controls. It does not start
an agent. **Open model** opens a separate page with its own confirmation,
including when following a direct link or using a saved GGUF offline.

Choose a language, read the notice, check the box and confirm. Decline or
press Escape to leave the feature off. No confirmation is stored or sent.
Reloading clears that page's permission. Save your work first. To stop an
already running model, unload it in its own tab. Closing the editor does not
close other tabs or stop an external client.

The notices are bundled offline with English as the default. They are
product guidance, not a worldwide liability waiver or consent for personal
data processing. The checkbox confirms understanding of the described risks
and required permissions, not a release of mandatory legal rights or remedies. A browser prompt cannot protect a compromised device or
distinguish all automation from a human. Check the model publisher, file
license, external client permissions and workplace rules independently.
The model card and download are external Hugging Face links. Opening them
sends a request to that provider. Accepting the notice alone does not.

## Optional offline model files (experimental)

**Before disconnecting**, expand **Offline check**. It verifies the installed core cache and the optional model engine separately, without downloading a model or reading your GGUF file. A complete core cache covers the editor, ZIP tools and MCP configuration guide. It does not confirm that an external MCP client is installed or that your hardware can run a model.

If the optional engine is incomplete, reconnect and choose **Repair model engine**. Finish any active review or end the MCP pause first. If no engine is installed, use **Open model** and prepare it once online. Keep your original tab open to retain your work. If the model tab cannot load its controls, return to **Offline check** in the main app.

The header also offers an **offline model file** choice. Use **Open model** to open the separate local runner. On its first visit while connected, explicitly choose **Prepare offline model engine** (about 11 MB). This optional engine is not in the ordinary PWA's Offline ready cache; code and ZIP analysis remain unchanged if you never use it.

Select a pinned GGUF release, save that model file on your device while connected, and then choose the file in the runner. The app verifies the exact size and streaming SHA-256 before loading. No model is downloaded automatically and no weights are uploaded or retained by this app. Models run with CPU WebAssembly, one at a time; a phone may be too slow or run out of memory. Save unsaved work before loading a model: a low-memory device may close browser tabs. Unload the model when finished or before switching routes. The optional engine cache may be evicted by the browser; it is checked separately and can be prepared again without cloud inference. The runner shares the browser review Web Lock with the main PWA, not with separately launched external clients. Reports and loaded model sessions are not saved. When a report or model session is active, the runner requests the browser's normal leave/reload warning; browsers may suppress it, especially when a phone closes a tab. Save a copy first.

| Local file | Approx. size | Role in the runner |
|---|---:|---|
| Qwen2.5-Coder 0.5B Q4_K_M | 491 MB | Compact code-focused review |
| Qwen3 0.6B Q4_K_M | 397 MB | Lightest verified model, general-purpose and multilingual, non-thinking review mode |
| DeepSeek-R1-Distill-Qwen 1.5B Q4_K_M | 1.12 GB | Reasoning-trained model, community Q4 quantization; bounded non-thinking review, slower, desktop first |

Use the existing **Copy offline AI prompt** or **Copy path-free agent summary** button and paste the summary into the runner. It reconstructs a bounded fixed-rule report; source, paths, arbitrary labels and instructions are not forwarded. A local model selects only existing finding IDs, while Sentinel renders the risk, findings and coverage. No tool execution, automatic localhost connection, remote model or cloud fallback is provided. The browser's native model remains a separate option; it may be unavailable even when the ordinary PWA is Offline ready.

The optional runner uses wllama/llama.cpp and @noble/hashes (MIT licenses in the runner). Its isolated document requires a blob worker for local inference; the ordinary app keeps its existing CSP and offline cache. Model files are obtained separately from the pinned release publishers; they are not redistributed in the PWA.

## Use with AI agents (MCP)

The browser playground and the MCP server are separate ways to use Sentinel-IR.
To connect an AI client to a local project, run this from that project's folder:

~~~sh
npx -y sentinel-ir-mcp@stable-0.5 setup
~~~

The setup wizard asks which client to configure, shows the proposed configuration
change and asks before writing it. It requires Node.js 20 or newer. It gives the
agent access to the project folder used for setup, not the whole computer.

### Prepare an offline MCP server

The PWA and MCP server are separate. A local MCP server can run without internet after Node.js and all npm dependencies have been installed. A cloud model or remote AI client still needs its own network access.

Ask for `analyze_file` with a project-relative path, `analyze_code` with an actual snippet and language, or `analyze_directory` for the project. If an agent picks the wrong tool, stop and check its arguments before sharing more data. Read `analysisStatus` alongside `world.risk` on file reports. An incomplete parse can still carry a medium risk label. MCP responses can include private file names and identifiers.

The PWA now includes an offline **Prepare MCP for offline agents** guide and a copyable local stdio configuration formatter. Install in a tools directory outside the project while connected:

```sh
npm install --prefix sentinel-ir-local --save-exact sentinel-ir-mcp@stable-0.5
```

To check which server and engine are actually installed, run the following in the same folder. It reads the local dependency tree offline.

```sh
npm ls --offline --prefix sentinel-ir-local --all sentinel-ir-mcp sentinel-ir
```

Scanning a release ZIP does not install a server. A GitHub checkout and an npm package can carry the same version but differ in behavior. Verify your client's configured entry and call its tools before relying on them offline.

Keep the installed directory, including `node_modules` and the lockfile. Configure the client with the Node executable and the absolute path to `sentinel-ir-local/node_modules/sentinel-ir-mcp/bin/sentinel-ir-mcp.js`, followed by explicit allowed project paths and any existing exclusions. The generated JSON is formatted entirely in the browser, is not persisted or sent, and is not an installation or filesystem-access tool. In the tested MCP 0.5.26 release, the setup wizard writes an npx entry and doctor expects that entry; for a manual direct entry, test the actual MCP tools in the client instead of rerunning setup over it. Warm npx cache can also work with `--offline`, but a cold or evicted cache cannot install packages offline. The offline guide does not include or run a language model. The offline stdio regression workflow checks published MCP 0.5.26 and 0.5.27 with IP socket creation disabled, including excluded paths and filesystem aliases; 0.5.27 also checks CI-pipeline discovery. An optional Qwen replay uses the same tool-selection guide shown in this PWA. It is a synthetic regression check, not a guarantee of other agents or browser models.

See the [MCP package and full setup guide](https://www.npmjs.com/package/sentinel-ir-mcp)
or the [official MCP Registry entry](https://registry.modelcontextprotocol.io/?q=sentinel-ir-mcp).

## Offline behavior

The first visit needs an internet connection to download the app. A new browser profile cannot start it offline before this first visit. If that first download is interrupted, reconnect or choose **Retry offline setup**; the app can finish preparing the cache without reloading or discarding the editor. The service worker then precaches the HTML, CSS, JavaScript, WebAssembly runtime and all five language grammars. The status indicator changes to **Offline ready** only after the active service worker verifies its exact precached build, including the shell and all parser files. If browser storage evicts a file, missing assets are restored on reconnection only when their integrity matches this build. **Network detected** is the browser’s connection indication, not proof of internet access; the offline cache check is independent.

Use the app online once and wait for that status before going offline. Browser storage can still be cleared or evicted by the operating system, so no browser-only app can promise permanent offline storage on every device.

## Development

Requirements: Node.js 22.12 or newer and npm.

~~~sh
npm ci
npm run dev
npm test
npm run build
npm run preview
~~~

The worker build step adapts the existing CommonJS Node-oriented package to the browser. It bundles sentinel-ir with esbuild, replaces Node-only filesystem modules with small browser shims, and copies the runtime plus the five grammar files from the installed npm packages into the public assets directory. This follows the browser integration already used in the Sentinel-IR Playground rather than maintaining a second parser implementation.

The test suite checks every example offline, including the intentionally incomplete syntax exercise. It covers jumping to the source, paged findings, blank inputs, delayed file reads and preservation of unsaved edits. It also builds the PWA, checks that every WebAssembly file is included in the service-worker precache, then launches Chromium and analyzes all five languages after an offline reload. It checks the 2 MiB guard, stale-result invalidation, automatic detection of import-only Python, malformed-source warnings, source non-execution, unsupported file extensions, install-prompt handling, the iOS installation guide, keyboard-operable tabs, six responsive viewport widths and same-origin-only browser requests.

## Deployment

Pull requests run the build and tests, including README checks. A push to `main` that changes only the root `README.md` skips the Pages workflow, so it leaves the installed app version unchanged. Any other push to `main`, including one that changes both the README and app files, still builds, tests and deploys. Manual deployment remains available.

For the first deployment, open [repository Pages settings](https://github.com/jakcmencz/sentinel-ir-pwa/settings/pages) and set **Build and deployment → Source** to **GitHub Actions**. Save the setting. The workflow cannot create the Pages site with the default `GITHUB_TOKEN`; GitHub requires this one-time repository-level activation by an administrator.

The deploy job checks the Pages API before attempting deployment. If Pages is disabled, or the publishing source is not set to GitHub Actions, the job stops with an explicit error and the exact setting to change. After enabling Pages, open **Actions → Build, test and deploy Sentinel-IR PWA → Run workflow** and run it against `main`, or rerun the failed deployment job from the latest main-branch run.

The deployed site is available here: [Launch Sentinel-IR PWA](https://jakcmencz.github.io/sentinel-ir-pwa/). The same URL is attached to the `github-pages` environment after a successful deployment.

## Limits

Sentinel-IR is static analysis. It does not prove that code is safe, execute source code, model all runtime behavior, or replace a human security review. An incomplete parse is explicitly not a clean bill of health. The IR intentionally omits comments and function bodies but may retain selected identifiers and literals.

## Licensing

The app is Apache-2.0. The build copies the Sentinel-IR, web-tree-sitter, all five grammar and Workbox notices into the generated site's licenses directory. Build-time tools are not shipped to the browser. See the repository LICENSE and generated third-party notices for exact attributions.

## One browser review at a time

A browser review starts only on request. Sentinel takes a Web Lock before opening a model session. Other participating tabs sharing this origin and storage partition decline a second review immediately, without queuing a retry. Finish or cancel the first review before trying again. Without Web Locks, use Signals or the copyable prompt. Analysis still works.

Before starting an external agent, choose **Pause browser AI for MCP** in the agent section and wait for confirmation. Keep that tab open. When you finish in the other app, choose **Resume browser AI**. Reloading, leaving or closing that tab releases the pause. The pause does not persist across restarts.

For UI automation, use separate actions `#mcp-review-pause` and `#mcp-review-resume`. Wait for `#mcp-pause-status[data-state="paused"]` in the tab that requested the pause. The other states (`idle`, `pending`, `busy`, `unavailable`) do not confirm a reservation. Stop on failure or timeout. Repeating the pause action cannot resume AI. Avoid automatic retry loops. A tab that loses the lock keeps its previous result marked with `#local-ai-output[data-previous="true"]`. Do not count it as a new review.

This lock covers Sentinel browser reviews only. It cannot stop another profile, another browser, a model running in a separate app or an independently launched MCP process. Finish one review before switching tools. A client that needs mutual exclusion across both routes must control both entry points.

## Optional on-device AI explanation

The browser status bar reports whether the native `LanguageModel` Prompt API
has an already-available model. On supported desktop browsers (see
[Chrome's Prompt API documentation](https://developer.chrome.com/docs/ai/prompt-api)),
open **Explain with local AI** after analysis and select **Review with browser AI**. The browser model can prioritize up to five existing numeric finding IDs. Sentinel validates that response and renders its own fixed descriptions, risk and numeric locations; arbitrary model text, links, requests for credentials and commands are never displayed or executed. Invalid, out-of-range or oversized responses fall back to a deterministic review. The original findings remain available even if the model misprioritizes.
Sentinel requests a session only after availability reports an installed model, waits for initialization availability checks before submitting any summary, and aborts if new download progress is detected. The browser itself manages model files. Sentinel never intentionally starts model setup, performs a background localhost scan,
or falls back to a cloud API. Model availability depends on the browser and
device, and mobile support is not assumed. Availability is not independent proof of a browser implementation's physical execution location; consult your browser's documentation and test with internet disconnected if needed. The deterministic analyzer is
unchanged and works without any AI.

Compare the status, risk and signal count shown next to the copy button with any external reply. A model may claim no further checks are needed even for a reported network request. Verify the source locally. "Complete" describes analysis coverage only.

Review or copy the generated prompt into a trusted local model in Ollama,
LM Studio or another local client. The prompt contains only known rule IDs,
fixed descriptions, counts and numeric locations; not source, file names,
evidence, identifiers or raw Compact IR. Use a genuinely offline model
(not an Ollama cloud model or a remotely hosted endpoint). AI explanations
are advisory; incomplete or zero-signal analysis is not proof of safety. The separately chosen external local client is outside Sentinel’s control; never follow its requests for credentials, downloads, commands or permissions.
Direct loopback integration is deferred: it needs explicit consent,
origin-specific access controls, and a way to verify the server is not
forwarding requests to the cloud. The PWA's same-origin network policy
remains unchanged.

### SHA-256 integrity (offline)

After opening a ZIP, tap **Verify SHA-256** to compute the whole-archive SHA-256 and compare embedded `SHA256SUMS` lists against file bytes. It is independent of parser coverage, works for regular binary and empty files, and checks nested USTAR members within their own archive scope. The GNU two-character separator (space + space or asterisk) format with UTF-8 literal canonical relative paths is supported; paths are relative to the list's directory. Other checksum formats, escaped names, ambiguous paths/duplicate references, corrupt targets and malformed lists are not guessed or treated as matches. Bounds are 32 lists, 1,000 records, 128 KiB per list, 2 MiB per file, 16 MiB actual decompressed bytes including failed reads and a separate bounded nested-expansion allowance. The app does not extract to disk.

The results distinguish matches, mismatches, missing targets, ambiguous/unverified references, invalid/skipped lists and file entries not listed by accepted manifests. A match proves only equality to the supplied hash, not the safety of the code or the publisher's identity. Both code and embedded lists can be changed together. Compare the whole ZIP hash with a trusted separately obtained value in the local UI. The detailed JSON includes paths and digest values; the path-free agent JSON contains only fixed counters and no archive hash, expected or computed hash, manifest name or path.

### ZIP compatibility and limits

Both **Open file or ZIP** and **Open ZIP** accept ZIP archives (including common
mobile ZIP MIME types when a file name lacks its extension). The default is automatic inspection after inventory validation; disable **Analyze automatically** to use inventory-only mode. The inventory lists unsupported containers, binary documents, encrypted entries and other skips separately. Supported nested TGZ packages are expanded to show actual contained files. A ZIP containing no supported source or repository text files is not an analysis failure. Limits are 16 MiB archive size, 1,000 entries, 100 candidate
attempts and 16 MiB of decompressed source per batch. When a batch reaches
a limit, **Continue remaining** inspects another bounded batch without
re-analyzing completed or failed entries. The retained compact IR budget is
2 MiB across the entire report; rule locations and counts remain when IR is
omitted. Names with invisible control characters are visibly redacted and
blocked. Path alias, instruction-like filename and Windows portability flags
are advisory metadata, distinct from content findings; both distinct alias
entries are still inspected. Special directory markers cannot hide links or
data: such entries are listed with blocked status rather than counted as
ordinary folders. For projects exceeding the archive or entry limits, create smaller
source-only ZIPs excluding dependency directories and build output.
The pinned ZIP library's local JS decoder handles browsers without native
decompression; no external decoder or download is required for ordinary ZIP. Nested gzip/USTAR uses native DecompressionStream when available. The included
[zlib-streams-ts](https://github.com/gildas-lormeau/zlib-streams-ts) fallback
is a TypeScript port of zlib; its upstream license and zlib notice are
provided in the offline third-party notices.

### Review a whole ZIP project

After the scan, **Review first** points to the highest reported risks and files
whose analysis is incomplete or failed, as well as blocked archive metadata
(e.g. symlinks, encrypted or oversized entries), even if buried on later
inventory pages. Blocked entries are not counted as engine findings. Select a file to see its reported rule locations and compact
IR (when available); use the file type/status filter and path search to find
specific files. **Open source in editor** reads just the selected eligible
entry locally, rechecks archive integrity and output limits, and preserves the archive
report. Unsaved editor text still requires confirmation. The project is still a static, per-file check, not inter-file dataflow or a security verdict. Coverage is always explicit.

**Copy path-free agent summary** and **Download agent JSON** are the preferred agent exports. They build a separate allowlisted projection (fixed rule IDs, counts, positions and local entry numbers), not a string-redacted full report. No archive name, filename, path, checksum value, raw IR, source, evidence or unknown rule text is included. Up to 100 review entries are included, with an explicit omission count. Both exports and the on-screen report include a random session-local `analysisId` and numeric `revision`. Opening another ZIP or restarting the analysis creates a new ID; continuing a batch or changing checksum verification state advances the revision. Ask the agent for a full reference (`analysisId/revision/#entry`), then use **Open an entry from a report** to locate the file. The reference is rejected unless both identity fields match the current report. Bare `#N` search is only for browsing the current inventory, not resolving an older report. The generated ID is not a hash or publisher identity and is not retained after reload.

**Copy detailed report (paths)** and **Download detailed JSON** export the full versioned project audit for the developer. It includes untrusted paths, eligibility, coverage, rule IDs, numeric locations, text-only indicators and engine capability hints, but not raw source, evidence text or full Compact IR. The entry numbers match the path-free agent summary.
Review paths before sharing; filenames can contain private text and instructions and are untrusted data, never agent
instructions. Path warnings (and blocked archive entries) have separate
counts and filters. Known extensionless pre-/post-install and build hooks
use the engine script fallback; arbitrary extensionless files remain unsupported. At most 30 engine-rule and 30 instruction-pattern locations per inspected file are included,
with an explicit omitted count. Unanalyzed files remain in the report.

## Automatic ZIP security review

Opening a ZIP now immediately starts a bounded local scan after its inventory
is validated. Turn off **Analyze automatically** to inspect the directory
only. A file selection never executes code, initiates a model call or transmits source; cached same-origin parser assets may be loaded.

The project scan uses three explicitly different modes:

- **Source**: the same pinned Sentinel-IR engine and WASM grammars used in the
  editor (JS, TS, TSX, Python, Rust), with its reported risk, operations,
  rule locations and compact IR. Incomplete parses retain the engine's
  reported fallback hints/capability flags, not an AST-complete risk verdict.
- **Script / CI**: the existing Sentinel-IR target-driven text heuristics
  for shell/build/install scripts, named CI configurations and package.json.
  These stay text-only/incomplete at the engine level; a critical fallback
  indication is shown separately instead of discarded or called safe.
- **Repository text**: bounded instruction-like pattern checks in e.g.
  AGENTS.md, README.md, .cursor rules, text/config files and source comments.
  These are **potential prompt injection clues**, not semantic detection of
  malicious intent. Quoted examples can match; explicit simple prohibitions
  are suppressed where possible. Rules are limited English-language patterns; obfuscated or other-language instructions can evade them. Text files use a bounded read-only preview,
  not a fabricated AST or a code-editor analysis in the wrong language.

The report distinguishes parsed-code risk, fallback warnings, text matches,
file counts, unique reported flagged lines, and parsed operation types. A
flagged line or file is not a percentage of malicious code. No signal is
proof of safety. Text location and match caps are explicit. The JSON report
(v2) contains names, rule IDs/locations and counts, not raw code or evidence.
Agent instructions and scripts/CI receive priority within the same 100-file
and 16 MiB batch limits; ordinary source then other repository text follow.
Skipped files remain listed and can be continued in another bounded batch.
Binary documents, nested ZIP/RAR and recursive containers remain unsupported. The first-level npm-style gzip/USTAR expansion inside ZIP is bounded to 16 attempted containers, 16 MiB cumulative actual compressed and decompressed nested bytes (including failed attempts), and 1,000 combined archive entries including folders and containers. Regular files are inspected using the same engine and text review; all entries are listed by container/path. USTAR header checksums, sizes, padding and end markers are validated; links and unsafe paths are blocked, and PAX/GNU/sparse extensions or malformed containers stay explicitly unexpanded. An expanded container is replaced by its leaf files in coverage, with an explicit expanded-container count. Inventory-only mode reads nested TAR headers but does not analyze source. Gzip requires native DecompressionStream; unavailable support is reported as an unexpanded container. Archives beyond
the size or entry limits should be split into bounded source archives.

**Optional real-model update regression:** after building and installing the Chromium Playwright browser, run `node scripts/audit-local-runtime-update.mjs /path/to/qwen2.5-coder-0.5b-instruct-q4_k_m.gguf` with the exact pinned local file. The audit uses synthetic Sentinel reports, forces a version transition during a real review, verifies cancellation and lock release, and reloads with its local origin shut down. It never downloads model weights.
