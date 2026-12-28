import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";

// Real Web Locks and two pages. Only the optional browser model is a test double.
export async function checkReviewLock(browser, appUrl) {
  const context = await browser.newContext({ viewport: { width: 360, height: 760 } });
  try {
    await context.addInitScript(() => {
      window.probe = { creates: 0, destroys: 0, prompts: 0 };
      Object.defineProperty(globalThis, "LanguageModel", { configurable: true, value: {
        availability: async () => "available",
        create: async () => {
          window.probe.creates++;
          return {
            prompt() {
              window.probe.prompts++;
              // Ignore abort to exercise a late reply from the losing session.
              return new Promise(resolve => { window.reply = () => resolve('{"focus":[]}'); });
            },
            destroy() { window.probe.destroys++; }
          };
        }
      } });
    });
    const open = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto(appUrl); await grant(page, "ai", "mcp");
      await page.waitForSelector('#result-panel[data-state="done"]');
      await page.waitForSelector('#local-ai-status[data-state="available"]');
      await page.click("#local-ai > summary");
      return page;
    };
    const first = await open(), second = await open();
    const snapshot = page => page.textContent("#ir-output");
    const original = await snapshot(second);
    const start = page => page.click("#local-ai-explain");
    const busy = page => page.waitForFunction(() =>
      document.querySelector("#local-ai-message").textContent.includes("Another Sentinel tab"));
    const idle = page => page.waitForFunction(() => !document.querySelector("#local-ai-explain").disabled);
    if (browser.browserType().name() === "chromium") {
      await first.waitForSelector('#offline-status[data-cache="ready"]', { timeout: 60000 });
      await context.setOffline(true);
    }

    const pause = "#mcp-review-pause";
    await second.click(pause);
    await second.waitForSelector('#mcp-pause-status[data-state="paused"]');
    assert.ok(await second.isDisabled(pause));
    await second.evaluate(() => document.querySelector("#mcp-review-pause").click());
    assert.ok(await second.isDisabled("#local-ai-explain"));
    assert.ok(await second.isVisible("#local-ai-paused"));
    await start(first);
    await busy(first);
    await idle(first);
    assert.equal(await first.evaluate(() => window.probe.creates), 0);
    await second.click("#mcp-review-resume");
    await idle(second);
    await start(first);
    await first.waitForFunction(() => window.probe.prompts === 1);
    await second.click(pause);
    await second.waitForFunction(() => document.querySelector("#mcp-pause-status").textContent.includes("Could not pause"));
    assert.ok(await first.isDisabled("#local-ai-copy"));
    await start(second);
    await busy(second);
    await idle(second);
    assert.equal(await second.evaluate(() => window.probe.creates), 0);
    assert.equal(await snapshot(second), original);
    await first.click("#local-ai-cancel");
    await first.evaluate(() => window.reply());
    assert.equal(await first.evaluate(() => window.probe.destroys), 1);
    assert.equal(await second.evaluate(() => window.probe.creates), 0);
    await start(second);
    await second.waitForFunction(() => window.probe.prompts === 1);
    assert.ok(await first.isHidden("#local-ai-output"));
    await start(first);
    await busy(first);
    await idle(first);
    await second.close();
    await first.waitForFunction(async () => !(await navigator.locks.query()).held
      .some(lock => lock.name === "sentinel-ir-pwa:browser-review"));
    await start(first);
    await first.waitForFunction(() => window.probe.prompts === 2);
    await first.evaluate(() => window.reply());
    await idle(first);
    assert.ok(await first.isEnabled("#local-ai-copy"));
    assert.equal(await first.evaluate(() => window.probe.destroys), 2);

    // A real timer with only the model deadline shortened for this test.
    await first.evaluate(() => {
      const original = window.setTimeout.bind(window);
      window.setTimeout = (fn, delay, ...args) => original(fn, delay === 45000 ? 500 : delay, ...args);
    });
    await start(first);
    await first.waitForFunction(() => window.probe.prompts === 3);
    await idle(first);
    assert.match(await first.textContent("#local-ai-message"), /timed out/);
    assert.equal(await first.evaluate(() => window.probe.destroys), 3);
    assert.ok(await first.evaluate(() => navigator.locks.request(
      "sentinel-ir-pwa:browser-review", { ifAvailable: true }, lock => Boolean(lock))));

    // Denied or missing lock support must not downgrade to unlocked inference.
    await first.evaluate(() => Object.defineProperty(navigator, "locks", { value: undefined }));
    await start(first);
    await idle(first);
    assert.match(await first.textContent("#local-ai-message"), /cannot coordinate/);
    assert.equal(await first.evaluate(() => window.probe.creates), 3);
    assert.ok(await first.isEnabled("#local-ai-copy"));
  } finally { await context.close(); }
}
