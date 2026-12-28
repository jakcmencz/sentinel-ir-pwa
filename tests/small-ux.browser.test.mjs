import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium } from "playwright";

test("mobile touch targets, banner landmarks and keyboard disclosures remain usable offline", { timeout: 120_000 }, async () => {
  const root = resolve("dist"), prefix = "/sentinel-ir-pwa/";
  const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain", ".webmanifest": "application/manifest+json" };
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, "http://localhost").pathname;
      if (!pathname.startsWith(prefix)) return res.writeHead(404).end();
      const f = resolve(root, decodeURIComponent(pathname.slice(prefix.length) || "index.html"));
      if (relative(root, f).startsWith("..")) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": mime[extname(f)] || "application/octet-stream", "Cache-Control": "no-store" }).end(await readFile(f));
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}${prefix}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.PWA_TEST_CHROMIUM_PATH ? { executablePath: process.env.PWA_TEST_CHROMIUM_PATH } : {}) });
    const touch = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, serviceWorkers: "allow" });
    const page = await touch.newPage();
    await page.goto(url);
    await page.waitForSelector('#offline-status[data-cache="ready"]');
    await page.waitForSelector('#result-panel[data-state="done"]');
    const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "allow" });
    const wide = await desktop.newPage();
    await wide.goto(url);
    await wide.waitForSelector('#offline-status[data-cache="ready"]');
    await wide.waitForSelector('#result-panel[data-state="done"]');
    await Promise.all([touch.setOffline(true), desktop.setOffline(true)]);
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
    await assert.rejects(() => fetch(url));
    for (const [view, mobile] of [[page, true], [wide, false]]) {
      await view.reload(); await grant(view, "ai", "mcp");
      await view.waitForSelector('#offline-status[data-cache="ready"]');
      await view.waitForSelector('#result-panel[data-state="done"]');
      assert.equal(await view.evaluate(() => navigator.onLine), false);
      const banner = view.getByRole("banner");
      assert.equal(await banner.count(), 1);
      assert.equal(await banner.locator("#offline-check").count(), 1);
      assert.equal(await banner.locator("#offline-model-choice").count(), 1);
      assert.equal(await view.getByRole("main").count(), 1);
      await view.locator("#local-ai > summary").focus();
      await view.keyboard.press("Enter");
      assert.equal(await view.locator("#local-ai").evaluate(el => el.open), true);
      assert.equal(await view.locator("#local-ai > summary").evaluate(el => getComputedStyle(el).outlineStyle), "solid");
      await view.locator(".local-ai-prompt > summary").focus();
      await view.keyboard.press("Enter");
      assert.equal(await view.locator(".local-ai-prompt").evaluate(el => el.open), true);
      for (const selector of [".mcp-links a", ".footer a", ...(mobile ? ["#offline-check > summary", ".local-ai summary"] : [])]) {
        const rects = await view.locator(selector).evaluateAll(els => els.map(el => ({ id: el.textContent.trim(), h: el.getBoundingClientRect().height })));
        assert.ok(rects.length > 0);
        for (const { id, h } of rects) assert.ok(h >= (mobile ? 44 : 24), `${id}: ${h}px`);
      }
      for (const width of mobile ? [320, 360, 390, 800] : [1024, 1366]) {
        await view.setViewportSize({ width, height: 768 });
        assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `width ${width}`);
      }
    }
    await touch.close();
    await desktop.close();
  } finally { await browser?.close(); if (server.listening) { server.closeAllConnections(); await new Promise(ok => server.close(ok)); } }
});
