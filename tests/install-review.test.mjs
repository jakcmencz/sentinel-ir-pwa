import test from "node:test";
import assert from "node:assert/strict";
import { npmLifecycle, installationRole } from "../src/installReview.js";
import { runArchiveBatch } from "../src/archiveBatch.js";
import { makeZip } from "./archive-fixtures.mjs";

test("npm lifecycle declaration inspection keeps only fixed hook names", () => {
  const marker = "PRIVATE_COMMAND_AND_SECRET";
  assert.deepEqual(npmLifecycle(JSON.stringify({name:marker,scripts:{preinstall:marker,postinstall:marker,prepare:" ",test:marker,constructor:marker,[marker]:marker}})), {state:"parsed",hooks:["preinstall","postinstall"]});
  assert.deepEqual(npmLifecycle('{"scripts":{"install":5,"prepare":"x"}}'), {state:"invalid",hooks:["prepare"]});
  for(const malformed of ["bad","null","[]",'{"scripts":[]}','{"scripts":null}']) assert.equal(npmLifecycle(malformed).state,"invalid");
  assert.deepEqual(npmLifecycle("{}"),{state:"parsed",hooks:[]});
  assert.deepEqual(npmLifecycle('{"scripts":{"__proto__":"x","constructor":"x"}}'),{state:"parsed",hooks:[]});
});

test("installation roles are candidates, cover common nested build and CI surfaces", () => {
  for (const name of ["pkg/package.json","pkg.tgz!/package/package.json","scripts/postinstall.sh","src/setup.py","build.rs","binding.gyp","pkg/.github/workflows/test.yml","Dockerfile","pyproject.toml","Makefile","tool.ps1"]) assert.ok(installationRole(name),name);
  for(const name of ["src/app.js","README.md","other/package.json.bak"]) {
    assert.equal(installationRole(name),undefined,name);
  }
});

test("offline archive batch emits fixed lifecycle declarations even if engine result fails",async()=>{
  const marker="CANARY_PRIVATE_COMMAND";
  const blob=new Blob([makeZip([{name:"package.json",content:JSON.stringify({scripts:{install:marker}})},{name:"src/package.json",content:"not json"},{name:"normal.js",content:"const a=1;"}])]);
  const events=[];
  await runArchiveBatch(blob,async()=>{throw new Error("test failure")},m=>events.push(m));
  const results=events.filter(m=>m.type==="batch-entry");
  assert.deepEqual(results.find(r=>r.index===0).lifecycle,{state:"parsed",hooks:["install"]});
  assert.deepEqual(results.find(r=>r.index===1).lifecycle,{state:"invalid",hooks:[]});
  assert.equal(results.find(r=>r.index===2).lifecycle,undefined);
  assert.doesNotMatch(JSON.stringify(results),/CANARY_PRIVATE_COMMAND/);
});
