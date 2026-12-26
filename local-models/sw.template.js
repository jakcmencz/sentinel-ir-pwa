/* Optional local inference runtime only; not part of core offline readiness. */
const VERSION=__MODEL_VERSION__;
const ASSETS=__MODEL_ASSETS__;
const CACHE='sentinel-local-models-'+VERSION;
const scope=self.registration.scope;
const files=new Map(ASSETS.map(a=>[new URL(a.path,scope).href,a]));
const metaTypes={html:['text/html'],js:['text/javascript','application/javascript'],css:['text/css'],wasm:['application/wasm'],txt:['text/plain']};
function assetFor(url){const u=new URL(url);if(u.origin!==self.location.origin)return undefined;u.search='';u.hash='';if(u.href===scope)u.pathname+='index.html';return files.get(u.href);}
// Exact bytes do not guarantee that the document is rendered or decoded.
function validMetadata(response,a){
  if(!response||response.status!==200)return false;
  const ext=a.path.split('.').pop(),type=response.headers.get('content-type')||'';
  if(!metaTypes[ext]?.includes(type.split(';')[0].trim().toLowerCase()))return false;
  if(/^\s*attachment(?:\s*;|\s*$)/i.test(response.headers.get('content-disposition')||''))return false;
  if(ext==='html'||ext==='css'){
    const charset=type.match(/(?:^|;)\s*charset\s*=\s*"?([^";\s]+)"?/i);
    if(charset&&!/^utf-?8$/i.test(charset[1]))return false;
  }
  return true;
}
async function valid(response,a){if(!validMetadata(response,a))return false;try{const digest=await crypto.subtle.digest('SHA-384',await response.arrayBuffer());return 'sha384-'+btoa(String.fromCharCode(...new Uint8Array(digest)))===a.integrity;}catch{return false;}}
async function getMissing(){const c=await caches.open(CACHE);const missing=[];for(const a of ASSETS){const url=new URL(a.path,scope).href;if(!await valid(await c.match(url),a))missing.push(a);}return missing;}
let repair;
function restore(){return repair??=(async()=>{const c=await caches.open(CACHE);for(const a of await getMissing()){const url=new URL(a.path,scope).href;const abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),20000);try{const response=await fetch(url,{cache:'reload',mode:'same-origin',credentials:'same-origin',redirect:'error',integrity:a.integrity,signal:abort.signal});if(!await valid(response.clone(),a))throw Error('Runtime asset mismatch');await c.put(url,response);}finally{clearTimeout(timeout);}}})().finally(()=>{repair=undefined;});}
self.addEventListener('install',event=>event.waitUntil(restore()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('sentinel-local-models-')&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{const a=assetFor(event.request.url);if(!a)return;event.respondWith((async()=>{const c=await caches.open(CACHE);const url=new URL(a.path,scope).href;const response=await c.match(url);if(response&&await valid(response.clone(),a))return response;try{const fetched=await fetch(url,{cache:'reload',mode:'same-origin',credentials:'same-origin',redirect:'error',integrity:a.integrity});if(await valid(fetched.clone(),a)){await c.put(url,fetched.clone());return fetched;}}catch{}return new Response('Optional offline model engine is not ready. Reopen online and prepare it again.',{status:503,headers:{'Content-Type':'text/plain'}});})());});
self.addEventListener('message',event=>{if(event.data?.type==='MODEL_SKIP_WAITING'){self.skipWaiting();return;}if(event.data?.type!=='MODEL_CACHE_STATUS'||!event.ports[0])return;const port=event.ports[0];event.waitUntil((async()=>{try{if(event.data.repair===true)await restore();const missing=await getMissing();port.postMessage({version:VERSION,missing:missing.length,total:ASSETS.length});}catch{port.postMessage({version:VERSION,missing:ASSETS.length,total:ASSETS.length});}finally{port.close();}})());});
