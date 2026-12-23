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

  context.on("request", request => {
    if (new URL(request.url()).origin !== origin) externalRequests.push(request.url());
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
  await page.waitForFunction(() => document.querySelector("#offline-status")?.dataset.cache === "ready", null, { timeout: 60000 });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30000 });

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

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  assert.ok(layout.scrollWidth <= layout.clientWidth + 1, "mobile layout must not scroll horizontally");
  assert.deepEqual(externalRequests, [], "the page and analysis worker must not contact external origins");
  assert.deepEqual(pageErrors, [], "the browser should not report uncaught page errors");
  await context.close();
});
