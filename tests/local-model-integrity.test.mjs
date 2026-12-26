import {build} from 'esbuild';import {readFile} from 'node:fs/promises';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';import test from 'node:test';
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../src/localModelReport.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'});
const {parseLocalReport,localReportPrompt,renderLocalReport}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const fixtures=JSON.parse(await readFile(new URL('./fixtures/local-model-reports.json',import.meta.url),'utf8'));

test('local review keeps checksum mismatches and unverified coverage visible without private hashes',()=>{
 const archive=structuredClone(fixtures.archive);
 archive.integrity={status:'compared',publisherVerified:false,counts:{manifests:1,validManifests:1,invalidManifests:0,skippedManifests:0,references:4,matched:1,mismatched:1,missingTargets:1,ambiguous:0,unverified:1,unlistedFiles:1,scopeFiles:4},archiveSha256:'PRIVATE_HASH_CANARY'};
 const report=parseLocalReport(JSON.stringify(archive));
 assert.ok(report);
 const output=renderLocalReport(report);
 assert.match(output,/1 mismatch/);
 assert.match(output,/1 missing target/);
 assert.match(output,/1 unverified/);
 assert.match(output,/1 unlisted/);
 assert.doesNotMatch(output+localReportPrompt(report),/PRIVATE_HASH_CANARY/);
 assert.match(renderLocalReport(parseLocalReport(JSON.stringify(fixtures.archive))),/Checksum comparison not performed/);
});

test('malformed or unsupported checksum metadata is never shown as a successful comparison',()=>{
 const archive=structuredClone(fixtures.archive);
 for(const integrity of [undefined,{status:'compared',counts:{references:1,matched:1}},{status:'compared',counts:{references:1,matched:2,mismatched:0,missingTargets:0,ambiguous:0,unverified:0,unlistedFiles:0,invalidManifests:0,skippedManifests:0}},{status:'verified',publisherVerified:true}]){
   archive.integrity=integrity;
   const report=parseLocalReport(JSON.stringify(archive));
   assert.ok(report);
   assert.match(renderLocalReport(report),/Checksum comparison metadata missing or invalid/);
   assert.match(renderLocalReport(report),/No publisher verification/);
 }
});
