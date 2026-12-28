import { grant } from "./permissions.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, relative } from "node:path";
import { chromium } from "playwright";
import test from "node:test";

const dist = resolve("dist"), prefix = "/sentinel-ir-pwa/";
const mime = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".wasm":"application/wasm",
  ".webmanifest":"application/manifest+json", ".png":"image/png", ".svg":"image/svg+xml", ".txt":"text/plain" };
async function serveBuild() {
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
      const path = resolve(dist, decodeURIComponent(url.pathname.slice(prefix.length) || "index.html"));
      if (relative(dist,path).startsWith("..")) { res.writeHead(404).end(); return; }
      const bytes = await readFile(path);
      res.setHeader("Content-Type", mime[extname(path)] || "application/octet-stream");
      res.setHeader("Cache-Control", "no-store");
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  return { url:`http://127.0.0.1:${server.address().port}${prefix}`,
    async stop() {server.closeAllConnections(); await new Promise(ok=>server.close(ok));} };
}

test("offline AI review retains known engine rules and cannot rank away critical finding types", { timeout: 90_000 }, async () => {
  let server = await serveBuild();
  const appUrl = server.url;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  try {
    await context.addInitScript(() => {
      Object.defineProperty(globalThis, "LanguageModel", { configurable: true, value: {
        availability: async () => "available",
        create: async () => ({ prompt: async () => '{"focus":[1,2,3,4,5]}', destroy() {} })
      } });
    });
    const page = await context.newPage();
    await page.goto(appUrl); await grant(page, "ai");
    await page.waitForSelector('#offline-status[data-cache="ready"]', { timeout: 60000 });
    await page.waitForSelector('#result-panel[data-state="done"]');
    await server.stop(); server = undefined;
    await assert.rejects(() => fetch(appUrl));
    await context.setOffline(true);
    // These are static analysis fixtures. The PWA never executes them.
    const source = `const fs = require('node:fs');
fs.writeFileSync('never-written.txt','fixture');
fs.unlinkSync('never-deleted.txt');
fetch('/synthetic');
process.exit(0);
const target = 'example';
import(target);
const bag = JSON.stringify(process.env);
fetch('/synthetic', {body:bag});
const cookies = document.cookie;
fetch('/synthetic', {body:cookies});`;
    await page.locator('#source').fill(source);
    await page.locator('#analyze-button').click();
    await page.waitForSelector('#result-panel[data-state="done"]');
    assert.match(await page.textContent('#risk-pill'), /critical/i);
    const before = await page.textContent('#ir-output');
    const summary = JSON.parse((await page.textContent('#local-ai-preview')).split('\n\n')[1]);
    assert.equal(summary.totalSignals, 11);
    assert.equal(summary.unknownSignalCount, 0, 'all four known rule IDs must be mapped');
    for (const id of ['env_dump','env_exfiltration','browser_storage_dump','browser_exfiltration']) {
      assert.ok(summary.signals.some(s => s.rule === id), id);
    }
    await page.locator('#local-ai > summary').click();
    await page.locator('#local-ai-explain').click();
    await page.waitForSelector('#local-ai-output:not([hidden])');
    const review = await page.textContent('#local-ai-output');
    assert.match(review, /Environment data sent outside the app/);
    assert.match(review, /Browser storage read plus outbound activity/);
    assert.match(review, /Review all 11 reported signals/);
    assert.equal(await page.textContent('#ir-output'), before);
    // Rust proc-macro metadata is known even when it does not raise risk.
    await page.locator('#language-select').selectOption('rust');
    await page.locator('#source').fill('#[proc_macro]\npub fn synthetic(input: TokenStream) -> TokenStream { input }');
    await page.locator('#analyze-button').click();
    await page.waitForSelector('#result-panel[data-state="done"]');
    const rust = JSON.parse((await page.textContent('#local-ai-preview')).split('\n\n')[1]);
    assert.equal(rust.unknownSignalCount, 0);
    assert.ok(rust.signals.some(s => s.rule === 'compile_time_code'));
  } finally { await context.close(); await browser.close(); await server?.stop(); }
});
