import { grant } from "./permissions.mjs";
import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {extname,resolve,relative} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {chromium} from "playwright";
import {capArchive,mixedArchive} from "./truth-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
const prefix="/sentinel-ir-pwa/",dist=resolve("dist");
const mime={".html":"text/html",".js":"application/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain"};
const model=process.env.SENTINEL_TRUTH_MODEL; // optional local pinned Qwen3 .gguf; no model download here
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../src/localModelReport.ts",import.meta.url))],bundle:true,format:"esm",write:false,platform:"browser"});
const {parseLocalReport,localReportPrompt,renderLocalReport}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
async function serve(){
 const server=createServer(async(req,res)=>{
  try{const p=new URL(req.url,"http://127.0.0.1").pathname;if(!p.startsWith(prefix)){res.writeHead(404).end();return;}
   let name=decodeURIComponent(p.slice(prefix.length));if(!name||name.endsWith("/"))name+="index.html";const f=resolve(dist,name);
   if(relative(dist,f).startsWith("..")){res.writeHead(404).end();return;}
   res.setHeader("Content-Type",mime[extname(f)]||"application/octet-stream");res.setHeader("Cache-Control","no-store");res.end(await readFile(f));
  }catch{res.writeHead(404).end();}
 });await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
 return {url:"http://127.0.0.1:"+server.address().port+prefix,stop:async()=>{if(server.listening){server.closeAllConnections();await new Promise(ok=>server.close(ok));}}};
}
async function loadZip(page,buffer,scan){await page.locator("#archive-input").setInputFiles({name:"truth-audit.zip",mimeType:"application/zip",buffer});await page.waitForSelector('#archive-panel[data-scan="'+scan+'"]',{timeout:90000});}
async function exportAgent(page){let [d]=await Promise.all([page.waitForEvent("download"),page.locator("#archive-download-agent").click()]);return JSON.parse(await readFile(await d.path(),"utf8"));}
async function editor(page,source,language){await page.locator("#source").fill(source);await page.locator("#language-select").selectOption(language);await page.locator("#analyze-button").click();await page.waitForSelector('#result-panel[data-state="done"]');return {risk:await page.locator("#risk-pill").textContent(),guidance:await page.locator("#result-panel").innerText(),ir:JSON.parse(await page.locator("#ir-output").textContent())};}
for(const [title,viewport,mobile,offline] of [
 ["desktop online",{width:1400,height:900},false,false],
 ["desktop offline",{width:1400,height:900},false,true],
 ["mobile viewport online",{width:360,height:800},true,false],
 ["mobile viewport offline",{width:360,height:800},true,true]
]){
 test("truth of genuine exported coverage and runner import: "+title,{timeout:240000},async()=>{
  const server=await serve();let browser;try{browser=await chromium.launch({headless:true,...(process.env.SENTINEL_TEST_CHROMIUM?{executablePath:process.env.SENTINEL_TEST_CHROMIUM}:{})});}catch(e){await server.stop();throw e;}
  const ctx=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"]});
  const external=[],errors=[];ctx.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(server.url).origin)external.push(r.url())});
  const page=await ctx.newPage();page.on("pageerror",e=>errors.push(String(e)));page.on("dialog",d=>d.accept());
  try{
   await page.goto(server.url); await grant(page, "ai");await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
   const runner=await ctx.newPage();runner.on("pageerror",e=>errors.push(String(e)));await runner.goto(server.url+"local-models/?profile=qwen3"); await grant(runner, "models");
   await runner.waitForSelector('#runtime-status[data-state="unavailable"]',{timeout:15000});
   await runner.locator("#prepare").click();await runner.waitForSelector('#runtime-status[data-state="ready"]',{timeout:120000});
   if(offline){await ctx.setOffline(true);await server.stop();await assert.rejects(()=>fetch(server.url));await page.reload(); await grant(page, "ai");await runner.reload(); await grant(runner, "models");await page.waitForSelector('#offline-status[data-cache="ready"]');await runner.waitForSelector('#runtime-status[data-state="ready"]');assert.equal(await page.evaluate(()=>navigator.onLine),false);}
   const broken=await editor(page,"function greet(name {","javascript");assert.match(broken.risk,/Incomplete/i);assert.match(broken.guidance,/Some risks may be missing/i);
   const clear=await editor(page,"const answer = 42;","javascript");assert.match(clear.risk,/low/i);assert.match(clear.guidance,/cannot prove.*safe/i);
   const clearSource=await page.locator("#source").inputValue();
   await page.locator("#file-input").setInputFiles({name:"unsupported.bin",mimeType:"application/octet-stream",buffer:Buffer.from("PRIVATE_TRUTH_UNSUPPORTED")});
   assert.match(await page.locator("#error-message").innerText(),/Unsupported file extension/);assert.equal(await page.locator("#source").inputValue(),clearSource);
   await page.locator("#file-input").setInputFiles({name:"oversize.js",mimeType:"text/javascript",buffer:Buffer.alloc(2*1024*1024+1,32)});
   assert.match(await page.locator("#error-message").innerText(),/larger than 2 MiB/);assert.equal(await page.locator("#source").inputValue(),clearSource);
   const auto=await editor(page,"interface TruthRecord { label: string }","auto");assert.equal(auto.ir.analysisStatus,"complete");assert.match(await page.locator("#editor-language").innerText(),/TYPESCRIPT/);

   await loadZip(page,mixedArchive,"partial");const partial=await exportAgent(page);
   assert.equal(partial.scan,"partial");assert(partial.coverage.skipped>0);
   await page.locator("#archive-resume").click();await page.waitForSelector('#archive-panel[data-scan="finished"]',{timeout:90000});
   const mix=await exportAgent(page);assert.equal(mix.coverage.totalFiles,114);assert.equal(mix.coverage.complete,2);assert.equal(mix.coverage.incomplete,1);assert.equal(mix.coverage.failed,1);assert.equal(mix.coverage.notEligible,3);assert.equal(mix.coverage.skipped,0);assert.equal(mix.coverage.completeRisks.critical,1);assert.equal(mix.limitations.cappedTextChecks,2);
   assert.equal(mix.analysisId,partial.analysisId);assert(mix.revision>partial.revision);
   assert.doesNotMatch(JSON.stringify(mix),/PRIVATE_TRUTH|critical\.js|broken\.js/);
   await loadZip(page,capArchive,"finished");const cap=await exportAgent(page);
   assert.equal(cap.coverage.totalFiles,1);assert.equal(cap.coverage.inspected,1);assert.equal(cap.coverage.complete,0);assert.equal(cap.coverage.textChecked,1);
   assert.equal(cap.indicators.filesWithIndicators,0);assert.equal(cap.indicators.promptMatches,0);assert.equal(cap.limitations.cappedTextChecks,1);
   const ui=await page.locator("#archive-summary").innerText();await page.locator("#archive-limitations > summary").click();const limitations=await page.locator("#archive-limitations").innerText();
   assert.match(limitations,/text check hit (?:the match|a text scan) limit/); // baseline main UI discloses cap
   const normalized=parseLocalReport(JSON.stringify(cap));assert.ok(normalized);
   const output=renderLocalReport(normalized);
   await runner.locator("#report").fill(JSON.stringify(cap));assert.match(await runner.locator("#review-status").textContent(),/Report normalized locally/);
   let actualOutput=null,actualReviewStatus=null;
   if(model){
    await runner.locator("#model-file").setInputFiles(resolve(model));await runner.locator("#model-load").click();await runner.waitForSelector('#model-status[data-state="loaded"]',{timeout:180000});
    await runner.locator("#review").click();await runner.waitForSelector("#output:not([hidden])",{timeout:150000});actualOutput=await runner.locator("#output").textContent();actualReviewStatus=await runner.locator("#review-status").textContent();await runner.locator("#model-unload").click();
   }
   const forged=structuredClone(cap);forged.scan="idle";await runner.locator("#report").fill(JSON.stringify(forged));const forgedStatus=await runner.locator("#review-status").textContent();
   const evidence={platform:title,online:await page.evaluate(()=>navigator.onLine),partial:partial.coverage,finished:mix.coverage,capped:cap,ui,limitations,output,actualOutput,actualReviewStatus,forgedStatus,external,errors};console.log("TRUTH EVIDENCE",JSON.stringify(evidence));
   if(process.env.SENTINEL_TRUTH_EVIDENCE){await mkdir(process.env.SENTINEL_TRUTH_EVIDENCE,{recursive:true});await writeFile(resolve(process.env.SENTINEL_TRUTH_EVIDENCE,title.replaceAll(" ","-")+".json"),JSON.stringify(evidence,null,2));await page.screenshot({path:resolve(process.env.SENTINEL_TRUTH_EVIDENCE,title.replaceAll(" ","-")+"-main.png"),fullPage:true});}
   assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   assert.match(forgedStatus,/not a supported current Sentinel report/);
   assert.match(output,/text check.*limit/i);assert.match(localReportPrompt(normalized),/"cappedTextChecks":1/);
   assert.match(ui,/source lines in opened files|source lines; some were not checked/i);
   if(actualOutput){assert.match(actualOutput,/text check.*limit/i);assert.match(actualReviewStatus,/Local model prioritized existing findings/);}
  }finally{await ctx.close();await browser.close();await server.stop();}
 });
}
