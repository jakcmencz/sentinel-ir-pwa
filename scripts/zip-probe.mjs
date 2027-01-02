// Insert a local measurement hook in this ephemeral runner checkout only.
import {readFileSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
const path="src/archiveInventory.ts";
let src=readFileSync(path,"utf8");
const start="  function renderSummary(): void {", end="  return { openArchive, snapshot };";
for(const needle of [start,end]) assert.equal(src.split(needle).length,2);
src=src.replace(start,`  let auditSkip=false, auditSkipped=0;
  function renderSummary(): void {
    if (auditSkip) {auditSkipped++;return;}`).replace(end,`
  Object.assign(window,{zipAudit:{
    prepare(phase:string) {
      if (snapshot().complete!==1 || detail.open) throw Error("Unexpected initial state");
      dropIdle();
      auditSkip=phase==="noSummary";
    },
    step(phase:string){
      if(phase==="serialize")return detailedJson().length+agentJson().length;
      if(phase==="render"){renderLimitations();renderSummary();renderPage();}
      return counts().complete;
    },
    check:snapshot,
    finish(){
      auditSkip=false;
      renderSummary();
      return auditSkipped;
    }
  }});
`+end);
writeFileSync(path,src);
