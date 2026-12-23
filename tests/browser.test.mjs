import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import test, { after, before } from "node:test";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:4173";
const appUrl = origin + "/sentinel-ir-pwa/";
let server;
let browser;

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(appUrl);
      if (response.ok) return;
    } catch {
      await delay(250);
    }
  }
  throw new Error("Vite preview did not start.");
}

before(async () => {
  server = spawn("npm", ["run", "preview", "--", "--port", "4173", "--strictPort"], {
    stdio: "ignore",
    env: { ...process.env, CI: "1" }
  });
  await waitForServer();
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  server?.kill("SIGTERM");
});

test("all five language grammars work offline and requests stay on this origin", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "allow"
  });
  const page = await context.newPage();
  const externalRequests = [];
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const privateSourceProbe = "SENTINEL_PWA_PRIVATE_SOURCE_PROBE";
  const sourceTransferAttempts = [];
  const executionProbePath = "/__sentinel_pwa_source_execution_probe__";
  const sourceExecutionAttempts = [];

  context.on("request", request => {
    const url = request.url();
    const postData = request.postData() || "";
    if (new URL(url).pathname === executionProbePath) sourceExecutionAttempts.push(url);
    if (url.includes(privateSourceProbe) || postData.includes(privateSourceProbe)) {
      sourceTransferAttempts.push({ url, method: request.method() });
    }
    if (new URL(url).origin !== origin) externalRequests.push(url);
  });
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("requestfailed", request => failedRequests.push({
    url: request.url(),
    error: request.failure()?.errorText
  }));

  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done",
    null,
    { timeout: 45000 }
  ).catch(async error => {
    const state = await page.evaluate(() => ({
      result: document.querySelector("#result-panel")?.getAttribute("data-state"),
      engine: document.documentElement.dataset.engine || null,
      error: document.querySelector("#error-message")?.textContent,
      meta: document.querySelector("#result-meta")?.textContent
    }));
    throw new Error("Initial browser analysis did not finish: " + JSON.stringify({
      state, pageErrors, consoleErrors, failedRequests, waitError: error.message
    }));
  });
  assert.match(await page.locator(".source-note").textContent(), /not saved automatically/i);
  assert.ok((await page.locator("#source").getAttribute("aria-describedby")).split(/\s+/).includes("source-note"));
  assert.match(await page.locator("#source-count").textContent(), /^5 lines\b/,
    "the default example should contain real source lines, not escaped newline text");
  await page.waitForFunction(() => document.querySelector("#offline-status")?.dataset.cache === "ready", null, { timeout: 60000 });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30000 });

  // Every example shown to an ordinary user must be syntactically complete.
  // This catches broken catalog snippets even when the worker itself starts.
  assert.equal(await page.locator("#incomplete-warning").isVisible(), false,
    "the default example should produce a complete analysis");
  const exampleIds = await page.locator("#example-select option").evaluateAll(options =>
    options.map(option => option.value).filter(Boolean)
  );
  assert.ok(exampleIds.length >= 5, "the example catalog should contain useful coverage");
  for (const exampleId of exampleIds.slice(1)) {
    await page.locator("#example-select").selectOption(exampleId);
    await page.waitForFunction(
      () => document.querySelector("#result-panel")?.dataset.state === "done",
      null,
      { timeout: 45000 }
    );
    assert.equal(await page.locator("#incomplete-warning").isVisible(), false,
      exampleId + " should produce a complete analysis");
  }

  const examples = [
    ["javascript", 'const value = require("path").basename("/tmp/file");'],
    ["typescript", "const value: number = 42;"],
    ["tsx", "type Props = { label: string }; export function Badge(p: Props) { return <button>{p.label}</button>; }"],
    ["python", "def answer():\n    return 42\n"],
    ["rust", "fn answer() -> i32 {\n    42\n}\n"]
  ];

  await context.setOffline(true);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.documentElement.dataset.engine === "ready"
      && document.querySelector("#result-panel")?.dataset.state === "done",
    null,
    { timeout: 45000 }
  );
  assert.equal(await page.locator("#offline-status").getAttribute("data-cache"), "ready",
    "the complete app and parser cache should still be available after an offline reload");

  for (const [language, code] of examples) {
    await page.locator("#source").fill(code);
    await page.locator("#language-select").selectOption(language);
    await page.locator("#analyze-button").click();
    await page.waitForFunction(
      selected => document.querySelector("#result-panel")?.dataset.state === "done"
        && document.querySelector("#result-meta")?.textContent?.startsWith(selected.toUpperCase()),
      language,
      { timeout: 45000 }
    );
    assert.equal(await page.locator("#error-message").isVisible(), false, language + " analysis should not fail offline");
    assert.equal(await page.locator("#incomplete-warning").isVisible(), false, language + " must produce a complete AST-backed analysis");
  }

  // Source is parsed as text, never executed inside the page.
  await page.locator("#source").fill(
    "fetch('/__sentinel_pwa_source_execution_probe__'); globalThis.__sentinelPwaExecuted = true; const marker = 'SENTINEL_PWA_PRIVATE_SOURCE_PROBE'; throw new Error('source must never run');"
  );
  await page.locator("#language-select").selectOption("javascript");
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done"
      && document.querySelector("#result-meta")?.textContent?.startsWith("JAVASCRIPT"),
    null,
    { timeout: 45000 }
  );
  assert.equal(await page.evaluate(() => window.__sentinelPwaExecuted), undefined,
    "user source must be parsed, not executed");

  // Invalid syntax must never be shown as a complete clean analysis.
  await page.locator("#source").fill("function broken( {");
  await page.locator("#analyze-button").click();
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done",
    null,
    { timeout: 45000 }
  );
  assert.equal(await page.locator("#incomplete-warning").isVisible(), true,
    "malformed code must produce an explicit incomplete-analysis warning");
  assert.match(await page.locator("#incomplete-warning").textContent(), /INCOMPLETE ANALYSIS/i);

  // The file picker accepts only source extensions supported by this engine.
  await page.locator("#file-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("this is not a supported source file")
  });
  assert.match(await page.locator("#error-message").textContent(), /Unsupported file extension/i);

  // The file picker and editor use the same exact 2 MiB limit.
  await page.locator("#file-input").setInputFiles({
    name: "large.js",
    mimeType: "text/javascript",
    buffer: Buffer.alloc(2 * 1024 * 1024 + 1)
  });
  assert.match(await page.locator("#error-message").textContent(), /larger than 2 MiB/i);

  // Opening a supported file should replace the editor only after confirmation.
  let fileReplacePrompt = false;
  page.once("dialog", async dialog => {
    fileReplacePrompt = /Replace the source/.test(dialog.message());
    await dialog.accept();
  });
  await page.locator("#file-input").setInputFiles({
    name: "sample.py",
    mimeType: "text/x-python",
    buffer: Buffer.from("import os\n")
  });
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done"
      && document.querySelector("#result-meta")?.textContent?.startsWith("PYTHON"),
    null,
    { timeout: 45000 }
  );
  assert.equal(fileReplacePrompt, true, "replacing edited source should require confirmation");
  assert.equal(await page.locator("#file-name").textContent(), "sample.py");
  assert.equal(await page.locator("#incomplete-warning").isVisible(), false);

  // Drag-and-drop must use the same local file-loading and replacement path.
  let dropReplacePrompt = false;
  page.once("dialog", async dialog => {
    dropReplacePrompt = /Replace the source/.test(dialog.message());
    await dialog.accept();
  });
  await page.locator("#editor-wrap").evaluate(node => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(
      ["export const viaDrop: number = 7;"],
      "dropped.ts",
      { type: "text/plain" }
    ));
    node.dispatchEvent(new DragEvent("dragover", {
      bubbles: true, cancelable: true, dataTransfer: transfer
    }));
    node.dispatchEvent(new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer: transfer
    }));
  });
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done"
      && document.querySelector("#result-meta")?.textContent?.startsWith("TYPESCRIPT"),
    null,
    { timeout: 45000 }
  );
  assert.equal(dropReplacePrompt, true, "dropping over edited source should require confirmation");
  assert.equal(await page.locator("#file-name").textContent(), "dropped.ts");
  assert.equal(await page.locator("#incomplete-warning").isVisible(), false);

  // Editing source invalidates the previous result and disables stale IR copying.
  await page.locator("#source").fill("import os");
  assert.equal(await page.locator("#stale-warning").isVisible(), true,
    "editing source should visibly mark the previous result as stale");
  assert.equal(await page.locator("#copy-ir").isDisabled(), true,
    "stale IR must not be copied as though it matched the current source");
  assert.equal(await page.locator("#result-panel").getAttribute("data-state"), "stale");

  // A Python file containing only an import is still Python, not JavaScript.
  await page.locator("#language-select").selectOption("auto");
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done"
      && document.querySelector("#result-meta")?.textContent?.startsWith("PYTHON"),
    null,
    { timeout: 45000 }
  );
  assert.equal(await page.locator("#incomplete-warning").isVisible(), false,
    "import-only Python should be parsed completely");
  assert.equal(await page.locator("#stale-warning").isVisible(), false,
    "a fresh analysis should clear the stale-result warning");

  // Pasted text must obey the same 2 MiB cap as an uploaded file.
  await page.locator("#source").evaluate((node, source) => {
    node.value = source;
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }, "x".repeat(2 * 1024 * 1024 + 1));
  assert.equal(await page.locator("#source-limit-warning").isVisible(), true);
  assert.equal(await page.locator("#analyze-button").isDisabled(), true);
  await page.locator("#source").press("Control+Enter");
  assert.match(await page.locator("#result-meta").textContent(), /too large/i);
  assert.notEqual(await page.locator("#result-panel").getAttribute("data-state"), "running");

  // Check responsive widths, keyboard-operable tabs and the live cache indicator.
  for (const width of [320, 360, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1,
      "layout must not overflow horizontally at " + width + "px");
  }
  assert.equal(await page.locator("#offline-status").isVisible(), true,
    "the offline-ready indicator should remain visible on mobile");

  const tabList = page.getByRole("tablist", { name: "Analysis output" });
  assert.equal(await tabList.count(), 1);
  await page.locator("#tab-button-signals").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator("#tab-button-facts").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#tab-facts").isVisible(), true);
  await page.keyboard.press("Home");
  assert.equal(await page.locator("#tab-button-signals").getAttribute("aria-selected"), "true");

  // Simulate the browser's one-shot install event to verify the in-app button
  // invokes the native prompt only after the browser says it is available.
  const promptPrevented = await page.evaluate(() => {
    window.installPromptCalled = false;
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(event, {
      prompt: { value: async () => {
        window.installPromptCalled = true;
      } },
      userChoice: { value: Promise.resolve({ outcome: "accepted", platform: "webapp" }) }
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(promptPrevented, true);
  await page.locator("#install-button").click();
  assert.equal(await page.locator("#install-button").textContent(), "Installed");
  assert.equal(await page.evaluate(() => window.installPromptCalled), true);

  assert.deepEqual(externalRequests, [], "the page and analysis worker must not contact external origins");
  assert.deepEqual(sourceTransferAttempts, [], "source code must not appear in request URLs or bodies");
  assert.deepEqual(sourceExecutionAttempts, [], "source code must not execute a network request from the page or worker");
  assert.deepEqual(pageErrors, [], "the browser should not report uncaught page errors");
  await context.close();

  // The iOS-specific guide can be checked in Chromium with an iPhone user agent.
  const iosContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
  });
  const iosPage = await iosContext.newPage();
  await iosPage.addInitScript(() => {
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  });
  await iosPage.goto(appUrl, { waitUntil: "networkidle" });
  await iosPage.locator("#install-button").click();
  assert.equal(await iosPage.locator("#install-dialog").isVisible(), true);
  assert.equal(await iosPage.locator("#install-title").textContent(), "Add to your Home Screen");
  assert.match(await iosPage.locator("#install-steps").textContent(), /Share/i);
  await iosContext.close();
});



test("cancelled source replacement preserves the user's editor contents", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.locator("#source").fill("const unsaved = 123;");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator("#example-select").selectOption("ts-route");
  assert.equal(await page.locator("#source").inputValue(), "const unsaved = 123;");
  assert.equal(await page.locator("#example-select").inputValue(), "");
  await context.close();
});

test("missing risk metadata is shown as unknown, never low", async () => {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  await context.addInitScript(() => {
    class FakeWorker {
      onmessage = null;
      onerror = null;
      postMessage(message) {
        if (message?.type !== "analyze") return;
        queueMicrotask(() => {
          this.onmessage?.({ data: { type: "worker-started", version: "0.5.30" } });
          this.onmessage?.({ data: { type: "engine-ready" } });
          this.onmessage?.({
            data: {
              type: "analysis-result",
              id: message.id,
              full: { facts: { riskSignals: [] } },
              compact: { analysisStatus: "complete", facts: {} }
            }
          });
        });
      }
      terminate() {}
    }
    Object.defineProperty(window, "Worker", { configurable: true, value: FakeWorker });
  });
  const page = await context.newPage();
  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done",
    null,
    { timeout: 15000 }
  );
  assert.equal(await page.locator("#risk-pill").textContent(), "unknown");
  assert.ok((await page.locator("#risk-pill").getAttribute("class")).includes("risk-idle"));
  await context.close();
});


test("Firefox for Windows receives current web-app installation instructions", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0"
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  });
  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.locator("#install-button").click();
  assert.equal(await page.locator("#install-dialog").isVisible(), true);
  assert.equal(await page.locator("#install-title").textContent(), "Install this site as a Firefox web app");
  const instructions = await page.locator("#install-steps").textContent();
  assert.match(instructions, /Firefox 143/);
  assert.match(instructions, /Firefox 150/);
  assert.match(instructions, /Web apps button/);
  await context.close();
});


test("touch scrolling survives pinch zoom in/out and visual viewport resizing", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  const page = await context.newPage();
  await page.goto(appUrl, { waitUntil: "networkidle" });
  const cdp = await context.newCDPSession(page);

  const before = await page.evaluate(() => {
    const shell = document.querySelector(".app-shell");
    return {
      coarse: matchMedia("(pointer: coarse)").matches,
      documentOverflow: getComputedStyle(document.documentElement).overflowY,
      bodyOverflow: getComputedStyle(document.body).overflowY,
      bodyPosition: getComputedStyle(document.body).position,
      shellPosition: getComputedStyle(shell).position,
      shellOverflow: getComputedStyle(shell).overflowY,
      shellHeight: shell.clientHeight,
      viewportHeight: document.documentElement.clientHeight,
      shellScrollHeight: shell.scrollHeight
    };
  });
  assert.equal(before.coarse, true, "the test must exercise the touch layout");
  assert.equal(before.documentOverflow, "hidden");
  assert.equal(before.bodyOverflow, "hidden");
  assert.equal(before.bodyPosition, "static",
    "the body must not be pinned to the layout viewport");
  assert.equal(before.shellPosition, "static",
    "the app shell must flow like the Playground page, not use fixed positioning");
  assert.equal(before.shellOverflow, "auto");
  assert.equal(before.shellHeight, before.viewportHeight);
  assert.ok(before.shellScrollHeight > before.shellHeight,
    "the app shell must own the vertical overflow");

  // Change Chromium's real page scale factor. This drives VisualViewport
  // through the browser zoom path without depending on headless gesture input.
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await page.waitForFunction(() => visualViewport.scale > 1.2, null, { timeout: 10000 });
  const zoomedScale = await page.evaluate(() => visualViewport.scale);
  assert.ok(zoomedScale > 1.2, "the browser must enter a zoomed visual viewport");

  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await page.waitForFunction(() => Math.abs(visualViewport.scale - 1) < 0.05, null, { timeout: 10000 });

  // Simulate the visual viewport growing/shrinking as browser chrome moves.
  for (const height of [720, 844, 760, 844]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390, height, deviceScaleFactor: 1, mobile: true
    });
    await page.waitForFunction(
      expected => document.querySelector(".app-shell").clientHeight === expected,
      height,
      { timeout: 5000 }
    );
  }

  // Exercise real input, not only programmatic scrollTop assignment.
  const shell = page.locator(".app-shell");
  await shell.evaluate(node => { node.scrollTop = 0; });
  await page.mouse.move(190, 420);
  await page.mouse.wheel(0, 520);
  await page.waitForFunction(() => document.querySelector(".app-shell").scrollTop > 0);
  const mouseScrollTop = await shell.evaluate(node => node.scrollTop);
  assert.ok(mouseScrollTop > 0, "mouse wheel input must scroll the app shell");

  await shell.evaluate(node => { node.scrollTop = 0; });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: 190, y: 700, id: 1 }]
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove", touchPoints: [{ x: 190, y: 230, id: 1 }]
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction(() => document.querySelector(".app-shell").scrollTop > 0);
  const touchScrollTop = await shell.evaluate(node => node.scrollTop);
  assert.ok(touchScrollTop > 0, "finger swipe input must scroll the app shell");

  const after = await page.evaluate(() => {
    const shell = document.querySelector(".app-shell");
    shell.scrollTop = shell.scrollHeight;
    const footer = document.querySelector(".footer").getBoundingClientRect();
    return {
      documentScrollY: window.scrollY,
      shellScrollTop: shell.scrollTop,
      footerBottom: footer.bottom,
      visualViewportHeight: visualViewport.height,
      visualViewportOffsetTop: visualViewport.offsetTop,
      scale: visualViewport.scale,
      shellHeight: shell.clientHeight,
      layoutViewportHeight: document.documentElement.clientHeight
    };
  });
  assert.equal(after.scale, 1, "the browser must be back at its original zoom");
  assert.equal(after.documentScrollY, 0,
    "the document must stay stationary after zooming back out");
  assert.ok(after.shellScrollTop > 0, "the app shell must still own scrolling");
  assert.equal(after.shellHeight, after.layoutViewportHeight,
    "the shell must track the viewport after toolbar-like size changes");
  assert.ok(after.footerBottom <= after.visualViewportOffsetTop + after.visualViewportHeight + 1,
    "the footer must remain reachable after zoom and viewport resizing");

  await context.close();
});
