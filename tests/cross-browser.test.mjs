import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import test, { after, before } from "node:test";
import { firefox, webkit } from "playwright";

const browserName = process.env.PLAYWRIGHT_BROWSER;
const browserType = { firefox, webkit }[browserName];
if (!browserType) throw new Error("PLAYWRIGHT_BROWSER must be firefox or webkit.");

const origin = "http://127.0.0.1:4174";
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
  server = spawn("npm", ["run", "preview", "--", "--port", "4174", "--strictPort"], {
    stdio: "ignore",
    env: { ...process.env, CI: "1" }
  });
  await waitForServer();
  browser = await browserType.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  server?.kill("SIGTERM");
});

test(browserName + " loads the PWA and completes local WASM analysis", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const pageErrors = [];
  const externalRequests = [];

  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) externalRequests.push(request.url());
  });

  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done",
    null,
    { timeout: 60000 }
  );

  await page.locator("#source").fill("const crossBrowserCheck = 42;");
  await page.locator("#language-select").selectOption("javascript");
  await page.locator("#analyze-button").click();
  await page.waitForFunction(
    () => document.querySelector("#result-panel")?.dataset.state === "done"
      && document.querySelector("#result-meta")?.textContent?.startsWith("JAVASCRIPT"),
    null,
    { timeout: 60000 }
  );

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    rootScrollHeight: document.scrollingElement.scrollHeight,
    rootClientHeight: document.scrollingElement.clientHeight,
    sourceFont: Number.parseFloat(getComputedStyle(document.querySelector("#source")).fontSize)
  }));

  assert.ok(layout.scrollWidth <= layout.clientWidth + 1,
    browserName + " must not introduce horizontal overflow at a 390px viewport");
  assert.ok(layout.rootScrollHeight > layout.rootClientHeight,
    browserName + " must retain document-level vertical scrolling");
  assert.ok(layout.sourceFont >= 16,
    browserName + " must preserve the mobile editor's 16px text size");
  assert.deepEqual(externalRequests, [],
    "source analysis must not require requests to another origin");
  assert.deepEqual(pageErrors, [],
    "the PWA must not produce uncaught page errors in " + browserName);

  await context.close();
});
