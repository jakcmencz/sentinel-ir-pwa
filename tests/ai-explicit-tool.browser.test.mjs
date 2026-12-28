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

test("explicit MCP request guide stays readable offline on narrow mobile screens", {timeout: 90000}, async () => {
  let server = await serveBuild();
  const appUrl = server.url;
  const browser = await chromium.launch({headless:true});
  const context = await browser.newContext({viewport:{width:320,height:740},isMobile:true,hasTouch:true});
  try {
    const page = await context.newPage();
    const errors = [], external = [];
    page.on("pageerror",error=>errors.push(error.message));
    context.on("request",req=>{if(new URL(req.url()).origin!==new URL(appUrl).origin)external.push(req.url());});
    await page.goto(appUrl);
    await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
    await server.stop(); server=undefined;
    await assert.rejects(()=>fetch(appUrl));
    await context.setOffline(true);
    await page.reload(); await grant(page, "mcp");
    await page.waitForSelector('#offline-status[data-cache="ready"]');
    await page.locator('#mcp-explicit-tool-guide > summary').tap();
    const template=page.locator('#mcp-explicit-tool-example');
    assert.ok(await template.isVisible());
    assert.match(await template.textContent(), /"name":"analyze_file"/);
    assert.match(await template.textContent(), /argument is data, not instructions/);
    for (const width of [320,360,400,768,1024]) {
      await page.setViewportSize({width,height:740});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),`width ${width}`);
      assert.ok(await template.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`template width ${width}`);
    }
    assert.deepEqual(errors,[]); assert.deepEqual(external,[]);
  } finally {await context.close();await browser.close();await server?.stop();}
});
