import { focusArchivePage } from "./archivePage";
import { isReloadRequired, RELOAD_REQUIRED_EVENT } from "./buildBoundary";
export type IntegrityCounts = {
  manifests:number; validManifests:number; invalidManifests:number; skippedManifests:number;
  references:number; matched:number; mismatched:number; missingTargets:number; ambiguous:number; unverified:number;
  unlistedFiles:number; scopeFiles:number;
};
export type ArchiveIntegrity = {
  archiveSha256:string|null; publisherVerified:false; counts:IntegrityCounts;
  manifests:{scope:string;path:string;status:"valid"|"invalid"|"skipped"}[];
  checks:{scope:string;manifest:string;path:string;expected:string;actual:string|null;
    status:"match"|"mismatch"|"missing-target"|"ambiguous"|"unverified"}[];
};
const labels = {
  valid:"Supported checksum list",invalid:"Invalid or unreadable list",skipped:"Skipped by budget",
  match:"Checksum matches",mismatch:"Checksum mismatch","missing-target":"Named target missing",
  ambiguous:"Ambiguous path or duplicate reference",unverified:"Not verified"
} as const;

// Independent, cancellable worker; never overlaps static parsing. Neither the
// raw archive hash nor supplied hashes are used to identify an agent export.
export function setupArchiveIntegrity(baseUrl:string, selectedFile:()=>File|null, onChanged:()=>void, verifyReadyAfterFailure:()=>void) {
  const panel=document.getElementById("archive-integrity")!;
  const button=document.getElementById("archive-integrity-run") as HTMLButtonElement;
  const state=document.getElementById("archive-integrity-status")!;
  const summary=document.getElementById("archive-integrity-summary")!;
  const archiveHash=document.getElementById("archive-integrity-hash")!;
  const details=document.getElementById("archive-integrity-details") as HTMLDetailsElement;
  const reference=document.getElementById("archive-integrity-reference") as HTMLInputElement;
  const referenceStatus=document.getElementById("archive-integrity-reference-status")!;
  function renderReference() {
    const value=reference.value.trim();
    referenceStatus.textContent=!value?"Comparison stays on this device and is not included in exports."
      :!result?.archiveSha256?"Compute the archive hash first."
      :!/^[a-fA-F0-9]{64}$/.test(value)?"Enter exactly 64 hexadecimal characters."
      :value.toLowerCase()===result.archiveSha256?"Archive hash matches the supplied value. Publisher identity is not verified."
      :"Archive hash does not match the supplied value.";
  }
  reference.addEventListener("input",renderReference);
  const list=document.getElementById("archive-integrity-list")!;
  const prev=document.getElementById("archive-integrity-prev") as HTMLButtonElement;
  const next=document.getElementById("archive-integrity-next") as HTMLButtonElement;
  const pageLabel=document.getElementById("archive-integrity-page")!;
  const pageSize=25;
  let result:ArchiveIntegrity|undefined,worker:Worker|null=null,timer:number|undefined,token=0,page=0,available=false;
  function stop() {
    token++;
    window.clearTimeout(timer);
    worker?.terminate();worker=null;panel.dataset.verification="idle";
  }
  function renderPage() {
    list.replaceChildren();
    if(!result)return;
    const rows=[...result.checks.filter(row=>row.status!=="match"),...result.manifests,
      ...result.checks.filter(row=>row.status==="match")];
    const pages=Math.max(1,Math.ceil(rows.length/pageSize));
    page=Math.min(Math.max(0,page),pages-1);
    for(const row of rows.slice(page*pageSize,(page+1)*pageSize)) {
      const item=document.createElement("li"),name=document.createElement("strong"),status=document.createElement("p");
      name.textContent=(row.scope?row.scope+" → ":"")+row.path;
      status.textContent=labels[row.status];
      status.dataset.checksumStatus=row.status;
      item.append(name,status);
      if("expected" in row) {
        const manifest=document.createElement("p");manifest.textContent="List: "+row.manifest;item.append(manifest);
        for(const [label,value] of [["Expected SHA-256",row.expected],["Computed SHA-256",row.actual||"Not computed"]]) {
          const key=document.createElement("p"),hash=document.createElement("code");
          key.textContent=label;hash.textContent=value;item.append(key,hash);
        }
      }
      list.append(item);
    }
    prev.disabled=page===0;next.disabled=page===pages-1;
    pageLabel.textContent=rows.length?"Page "+(page+1)+" of "+pages:"No lists or checksum records";
  }
  function render() {
    button.disabled=isReloadRequired()||(!available&&!worker);
    button.textContent=worker?"Cancel verification":result?"Verify SHA-256 again":"Verify SHA-256";
    summary.hidden=!result;
    details.hidden=!result;
    if(!result) {summary.textContent="";archiveHash.textContent="";list.replaceChildren();pageLabel.textContent="";return;}
    const c=result.counts;
    const headline=c.mismatched?"Checksum mismatch found":c.matched?"Checksum matches found":c.references?"No checksums matched":"No supported checksum records verified";
    summary.textContent=headline+" · "+c.matched+" matched · "+c.mismatched+" mismatched · "+c.missingTargets+" targets missing · "+c.ambiguous+" ambiguous · "+c.unverified+" not verified. "+c.unlistedFiles+"/"+c.scopeFiles+" non-manifest file entries not listed by accepted manifests. "+c.validManifests+"/"+c.manifests+" supported lists read · "+c.invalidManifests+" invalid · "+c.skippedManifests+" skipped.";
    summary.dataset.mismatch=String(c.mismatched>0);
    archiveHash.textContent=result.archiveSha256||"Not computed";renderReference();
    renderPage();
  }
  function fail(message:string, checkCache=true) {
    stop();result=undefined;details.open=false;state.textContent=message;
    render();onChanged();
    // Worker startup/response/timeout errors may be the first indication of
    // eviction while an already-offline tab remains visible. Do not retain
    // a stale readiness claim. User cancellation is not a cache failure.
    if(checkCache)verifyReadyAfterFailure();
  }
  button.addEventListener("click",()=>{
    if(isReloadRequired())return;
    if(worker){fail("Verification canceled. No checksum claim retained.",false);return;}
    const file=selectedFile();
    if(!file||!available)return;
    document.dispatchEvent(new Event("sentinel-archive-operation"));
    result=undefined;page=0;details.open=false;const current=++token;
    state.textContent="Verifying SHA-256 locally…";
    try {
      panel.dataset.verification="running";
      const instance=worker=new Worker(new URL(baseUrl+"archive-worker.js",window.location.origin),{name:"sentinel-ir-archive-integrity"});
      timer=window.setTimeout(()=>{if(current===token)fail("Verification timed out. No checksum claim retained.");},90_000);
      instance.onmessage=event=>{
        if(current!==token||selectedFile()!==file)return;
        if(event.data?.type!=="integrity"){fail("Could not verify this archive safely. No checksum claim retained.");return;}
        stop();result=event.data.result as ArchiveIntegrity;
        state.textContent="Checksum comparison finished. Publisher identity and signatures were not verified.";
        render();onChanged();
      };
      instance.onerror=event=>{event.preventDefault();if(current===token)fail("Could not start checksum verification. Try again after checking the offline cache.");};
      instance.onmessageerror=()=>{if(current===token)fail("Could not read the checksum response.");};
      instance.postMessage({type:"verify-integrity",file});
      render();onChanged();
    } catch {fail("Could not start checksum verification in this browser.");}
  });
  document.addEventListener(RELOAD_REQUIRED_EVENT,()=> {
    if(worker)fail("Verification stopped for app update. No checksum claim retained.",false);
    else render();
  });
  prev.addEventListener("click",()=>{page--;renderPage(); focusArchivePage(list);});
  next.addEventListener("click",()=>{page++;renderPage(); focusArchivePage(list);});
  return {
    result:()=>result,isRunning:()=>!!worker,
    setAvailable(ready:boolean,visible:boolean){if(available===ready&&panel.hidden===!visible)return;available=ready;panel.hidden=!visible;render();},
    reset(){stop();result=undefined;page=0;available=false;details.open=false;panel.hidden=true;reference.value="";renderReference();
      state.textContent="Not verified yet. Check exact file bytes against supported SHA256SUMS lists.";render();}
  };
}
