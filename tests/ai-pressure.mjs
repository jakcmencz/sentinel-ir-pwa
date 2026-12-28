import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";

// Isolate model timing. Locks, app code and browser contexts are real.
export async function pressureTest(browser, appUrl, scenario) {
  const context = await browser.newContext({ viewport: { width: 360, height: 760 } });
  try {
    await context.addInitScript(() => {
      const probe = window.pressure = { checks: 0, creates: 0, prompts: 0, destroys: 0, progress: 0 };
      Object.defineProperty(globalThis, "LanguageModel", { configurable: true, value: {
        availability: () => {
          probe.checks++;
          if (probe.pending) return probe.pending;
          return Promise.resolve("available");
        },
        create: async ({ monitor }) => {
          probe.creates++;
          const events = new EventTarget();
          monitor(events);
          for (let i = 0; i < probe.progress; i++) {
            events.dispatchEvent(new ProgressEvent("downloadprogress", { loaded: 0, total: 1 }));
          }
          return {
            async prompt() {
              probe.prompts++;
              if (probe.hold) await new Promise(resolve => { probe.finish = resolve; });
              return '{"focus":[]}';
            },
            destroy() { probe.destroys++; }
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
    const first = await open();
    await first.waitForSelector('#offline-status[data-cache="ready"]', { timeout: 60000 });
    await context.setOffline(true);
    await scenario(first, open);
  } finally { await context.close(); }
}

export const repeat = (page, selector, count = 40) => page.evaluate(({ selector, count }) => {
  const button = document.querySelector(selector);
  for (let i = 0; i < count; i++) button.click();
}, { selector, count });

export const settled = page => page.waitForFunction(() =>
  !document.querySelector("#local-ai-explain").disabled);
