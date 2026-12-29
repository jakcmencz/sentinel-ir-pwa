// Run from the repository root after building. Scores free text separately from menu navigation.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium } from "playwright";

const prefix = "/sentinel-ir-pwa/";
const root = resolve("dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };
async function serve() {
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (!path.startsWith(prefix)) return res.writeHead(404).end();
      const name = decodeURIComponent(path.slice(prefix.length));
      
const file = resolve(root, !name || name.endsWith("/") ? name + "index.html" : name);
      if (relative(root, file).startsWith("..")) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }).end(await readFile(file));
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise((ok, err) => server.once("error", err).listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${server.address().port}${prefix}`, async stop() { server.closeAllConnections(); await new Promise(ok => server.close(ok)); } };
}
const launchOptions = { headless: true, ...(process.env.PWA_TEST_CHROMIUM_PATH ? { executablePath: process.env.PWA_TEST_CHROMIUM_PATH } : {}) };
const ready = page => page.waitForSelector('#offline-status[data-cache="ready"]', { timeout: 60_000 });
const done = page => page.waitForSelector('#result-panel[data-state="done"]', {timeout: 30_000});
const cases = JSON.parse(await readFile(new URL("./questions.json", import.meta.url), "utf8"));
const server = await serve();
let browser, stopped = false;
try {
  browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    hasTouch:true, isMobile:true, viewport:{ width:360, height:800 }
  });
  const page = await context.newPage();
  await page.goto(server.url);
  await ready(page);
  await server.stop();
  stopped = true;
  await context.setOffline(true);
  await page.reload();
  await done(page);
  assert.equal(await page.evaluate(() => navigator.onLine),false);
  const requests = [];
  context.on("request", r => requests.push(r.url()));
  const panel = page.locator("#assistant-panel");
  const tap = label => panel.getByText(label,{exact:true}).tap({timeout:5000});
  await page.tap(".assistant-help");
  let exact = 0, reached = 0;
  for (const language of ["en","cs"]) {
    if (language === "cs") await tap("Česky");
    for (const row of cases.filter(r => r.language === language)) {
      await page.fill("#assistant-question",row.question);
      await page.press("#assistant-question","Enter");
      const observed = await panel.locator("h2").innerText();
      await tap(language === "en" ? "Before I run code…" : "Než něco spustím…");
      await tap(row.expected);
      const viaMenu = await panel.locator("h2").innerText();
      if (observed === row.expected) exact++;
      if (viaMenu === row.expected) reached++;
      console.log(JSON.stringify({...row, observed, viaMenu}));
    }
  }
  console.log({tested:cases.length, exact, reached, requests:requests.length});
  assert.equal(requests.length,0);
  assert.equal(reached,cases.length);
} finally {
  if (!stopped) await server.stop();
  await browser?.close();
}
