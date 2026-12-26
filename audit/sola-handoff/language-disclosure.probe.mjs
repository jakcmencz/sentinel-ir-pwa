import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {extname,resolve,relative} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {chromium} from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
const prefix="/sentinel-ir-pwa/",dist=resolve("dist");
const mime={".html":"text/html",".js":"application/javascript",".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain"};
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../../src/localModelReport.ts",import.meta.url))],bundle:true,format:"esm",write:false,platform:"browser"});
const {parseLocalReport,renderLocalReport}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
// These are inert text inputs; no imports, commands, requests or source are executed.
const cases=[
 ["process","os.system('never-run')","process_spawn"],
 ["subprocess","subprocess.run(['never-run'])","process_spawn"],
 ["dynamic","exec('never-run')","dynamic_code"],
 ["deserialize","pickle.loads('never-run')","unsafe_deserialization"],
 ["marshal","marshal.loads(data)","unsafe_deserialization"],
 ["dynamic-import","__import__('os').system('never-run')","process_spawn"]
];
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
async function paste(page,source){
 await page.evaluate(s=>navigator.clipboard.writeText(s),source);
 await page.locator("#paste-code").click();
 await page.waitForFunction(s=>document.querySelector("#source").value===s&&document.querySelector("#result-panel").dataset.state==="done",source);
}
async function read(page){
 const prompt=await page.locator("#local-ai-preview").textContent();
 const summary=JSON.parse(prompt.split("\n\n")[1]);
 const report=parseLocalReport(prompt);assert.ok(report);
 return {summary,resultMeta:await page.locator("#result-meta").innerText(),warning:await page.locator("#result-panel").innerText(),checkpoint:await page.locator("#local-ai-checkpoint").textContent(),localReview:renderLocalReport(report)};
}
for(const [title,viewport,mobile,offline] of [["desktop online",{width:1400,height:900},false,false],["mobile viewport offline",{width:360,height:800},true,true]]){
 test("language provenance in actual editor/Paste and offline AI summary: "+title,{timeout:120000},async()=>{
  const server=await serve();let browser;try{browser=await chromium.launch({headless:true,...(process.env.SENTINEL_TEST_CHROMIUM?{executablePath:process.env.SENTINEL_TEST_CHROMIUM}:{})});}catch(e){await server.stop();throw e;}
  const ctx=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:"allow",permissions:["clipboard-read","clipboard-write"]});
  const external=[],errors=[];ctx.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(server.url).origin)external.push(r.url())});
  const page=await ctx.newPage();page.on("pageerror",e=>errors.push(String(e)));page.on("dialog",d=>d.accept());
  try{
   await page.goto(server.url);await page.waitForSelector('#offline-status[data-cache="ready"]',{timeout:60000});
   if(offline){await ctx.setOffline(true);await server.stop();await assert.rejects(()=>fetch(server.url));await page.reload();await page.waitForSelector('#offline-status[data-cache="ready"]');assert.equal(await page.evaluate(()=>navigator.onLine),false);}
   const results=[];
   for(const [name,source,signal] of cases){
    await paste(page,source);
    assert.equal(await page.locator("#file-name").textContent(),"untitled");
    const auto=await read(page);
    await page.locator("#language-select").selectOption("python");await page.waitForFunction(()=>document.querySelector("#result-panel").dataset.state==="done"&&document.querySelector("#result-meta").textContent.startsWith("PYTHON"));
    const explicit=await read(page);
    assert.equal(explicit.summary.status,"complete");assert.equal(explicit.summary.risk,"critical");assert.ok(explicit.summary.signals.some(r=>r.rule===signal),name);
    results.push({name,auto,explicit});
   }
   const filenameSource=cases[0][1];await page.locator("#file-input").setInputFiles({name:"truth-example.py",mimeType:"text/plain",buffer:Buffer.from(filenameSource)});
   await page.waitForFunction(()=>document.querySelector("#file-name").textContent==="truth-example.py"&&document.querySelector("#result-panel").dataset.state==="done");
   const filename=await read(page);assert.equal(filename.summary.language,"python");assert.equal(filename.summary.risk,"critical");
   // Ordinary JS control should remain a low complete parse, not a false security finding.
   await paste(page,"console.log(42)");const benign=await read(page);assert.equal(benign.summary.risk,"low");assert.equal(benign.summary.status,"complete");
   const evidence={platform:title,online:await page.evaluate(()=>navigator.onLine),results,filename,benign,external,errors};console.log("LANGUAGE TRUTH",JSON.stringify(evidence));
   if(process.env.SENTINEL_TRUTH_EVIDENCE){await mkdir(process.env.SENTINEL_TRUTH_EVIDENCE,{recursive:true});await writeFile(resolve(process.env.SENTINEL_TRUTH_EVIDENCE,title.replaceAll(" ","-")+"-language.json"),JSON.stringify(evidence,null,2));await page.screenshot({path:resolve(process.env.SENTINEL_TRUTH_EVIDENCE,title.replaceAll(" ","-")+"-language.png"),fullPage:true});}
   assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   for(const {name,auto,explicit} of results){
    assert.equal(auto.summary.languageSelection,"auto-guess",name);
    assert.match(auto.warning,/Auto guessed.*confirm.*language/i,name);
    assert.match(auto.localReview,/grammar.*auto guess.*confirm/i,name);
    assert.equal(explicit.summary.languageSelection,"explicit",name);
    assert.doesNotMatch(explicit.warning,/Auto guessed.*confirm.*language/i,name);
    assert.match(explicit.localReview,/grammar.*python.*manual/i,name);
   }
   assert.equal(filename.summary.languageSelection,"filename");assert.match(filename.localReview,/grammar.*python.*file extension/i);
   assert.equal(benign.summary.languageSelection,"auto-guess");assert.match(benign.warning,/Auto guessed.*confirm.*language/i);
  }finally{await ctx.close();await browser.close();await server.stop();}
 });
}
