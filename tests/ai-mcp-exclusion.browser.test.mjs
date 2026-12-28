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

test("offline MCP config refuses ambiguous exclusions without leaving a stale copy", {timeout: 90000}, async () => {
  let server = await serveBuild();
  const appUrl=server.url, browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,permissions:["clipboard-read","clipboard-write"]});
  try {
    const page=await context.newPage();await page.goto(appUrl);
    await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
    await server.stop();server=undefined;await assert.rejects(()=>fetch(appUrl));
    await context.setOffline(true);await page.reload(); await grant(page, "mcp");await page.waitForSelector('#offline-status[data-cache="ready"]');
    await page.locator('#mcp-offline > summary').tap();
    await page.locator('#mcp-offline-client').selectOption('stdio');
    await page.locator('#mcp-offline-tools').fill('/tools/sentinel-ir-local');
    await page.locator('#mcp-offline-project').fill('/work/project');
    const excludes=page.locator('#mcp-offline-excludes'), copy=page.locator('#copy-mcp-offline-config'), download=page.locator('#download-mcp-offline-config');
    await excludes.fill('private folder');assert.ok(await copy.isEnabled());
    for (const value of [' private','private ','./ private','private /',' ']) {
      await excludes.fill(value);
      assert.ok(await copy.isDisabled(),JSON.stringify(value));
      assert.ok(await download.isDisabled());
      assert.equal(await page.textContent('#mcp-offline-config'),'No configuration yet.');
      assert.match(await page.textContent('#mcp-offline-config-status'),/whitespace/i);
    }
    await excludes.fill('private folder');assert.ok(await copy.isEnabled());
    await copy.tap();await page.waitForFunction(()=>document.querySelector('#mcp-offline-config-status').textContent.includes('Copied.'));
    const cfg=JSON.parse(await page.evaluate(()=>navigator.clipboard.readText()));
    assert.ok(cfg.args.includes('--exclude=private folder'));
  } finally {await context.close();await browser.close();await server?.stop();}
});
