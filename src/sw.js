/* Only the installed worker knows the precise revision of each cached asset.
 * Verify and repair against its manifest, never against arbitrary caches. */
import { cacheNames, clientsClaim } from "workbox-core";
import { addPlugins, cleanupOutdatedCaches, createHandlerBoundToURL, getCacheKeyForURL,
  matchPrecache, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

const manifest = self.__WB_MANIFEST;
// Vite may add its webmanifest a second time without integrity. Retain the
// verified entry and count each path once, but reject conflicting revisions.
const uniqueAssets = new Map();
for (const entry of manifest) {
  const prior = uniqueAssets.get(entry.url);
  if (prior && prior.revision !== entry.revision)
    throw new Error("Conflicting offline asset revisions: " + entry.url);
  if (!prior || entry.integrity) uniqueAssets.set(entry.url, entry);
}
const assets = Array.from(uniqueAssets.values());
if (assets.some(entry => !entry.integrity?.startsWith("sha384-")))
  throw new Error("Every offline asset must have its build integrity.");
const build = import.meta.env.VITE_APP_BUILD_SHA || "local";

precacheAndRoute(assets);
cleanupOutdatedCaches();
clientsClaim();
const byUrl = new Map(assets.map(entry => [new URL(entry.url, self.registration.scope).href, entry]));
const byCacheKey = new Map(assets.map(entry => [getCacheKeyForURL(entry.url), entry]));

// Body integrity alone is not enough: a cached response carrying identical
// JavaScript bytes as text/plain will be rejected by the module loader.
// Validate the serving metadata required by this build as well as its hash.
// Accept ordinary server MIME aliases and optional charset parameters.
const mediaTypes = Object.freeze({
  js: ["text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript",
    "application/x-javascript", "application/x-ecmascript", "text/x-javascript", "text/x-ecmascript",
    "text/jscript", "text/livescript", "text/javascript1.0", "text/javascript1.1",
    "text/javascript1.2", "text/javascript1.3", "text/javascript1.4", "text/javascript1.5"],
  css: ["text/css"], html: ["text/html"], wasm: ["application/wasm"],
  svg: ["image/svg+xml"], png: ["image/png"],
  webmanifest: ["application/manifest+json", "application/json"], txt: ["text/plain"]
});
function matchesMetadata(response, entry) {
  if (!response || response.status !== 200 || !entry) return false;
  const extension = new URL(entry.url, self.registration.scope).pathname.split(".").pop().toLowerCase();
  const allowed = Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : undefined;
  const type = response.headers.get("content-type") || "";
  const mediaType = type.split(";")[0].trim().toLowerCase();
  if (!allowed?.includes(mediaType)) return false;
  // A navigation must render the UTF-8 app rather than downloading or
  // interpreting the same bytes using a different document character set.
  if (/^\s*attachment(?:\s*;|\s*$)/i.test(response.headers.get("content-disposition") || "")) return false;
  if (extension === "html" || extension === "css") {
    const charset = type.match(/(?:^|;)\s*charset\s*=\s*"?([^";\s]+)"?/i);
    if (charset && !/^utf-?8$/i.test(charset[1])) return false;
  }
  return true;
}
async function matchesBuild(response, entry) {
  if (!matchesMetadata(response, entry)) return false;
  try {
    const bytes = await response.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
    return "sha384-" + btoa(String.fromCharCode(...digest)) === entry.integrity;
  } catch {
    return false;
  }
}

function entryForNetwork(request) {
  const exact = byUrl.get(request.url) || byCacheKey.get(request.url);
  if (exact) return exact;
  // Workbox can map tracking queries and directory/clean URLs to precache
  // entries. The network request retains the original URL; the digest still
  // has to match the precise file mapped by the route.
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return undefined;
  url.search = "";
  url.hash = "";
  return byUrl.get(url.href) ||
    byUrl.get(url.href + (url.pathname.endsWith("/") ? "index.html" : ".html"));
}

// A cache entry can still be present with HTTP 200 after its bytes change.
// Never hand bad bytes to a parser, script or navigation. Workbox falls back
// to the same-build network response only if it can obtain one.
addPlugins([{
  async cachedResponseWillBeUsed({ cachedResponse, request }) {
    const entry = byCacheKey.get(request.url);
    return cachedResponse && await matchesBuild(cachedResponse.clone(), entry)
      ? cachedResponse : undefined;
  },
  async fetchDidSucceed({ request, response }) {
    const entry = entryForNetwork(request);
    // Workbox cannot attach SRI to no-cors requests. Verify their bytes too.
    if (!await matchesBuild(response.clone(), entry))
      throw new Error("Offline asset does not match this build.");
    return response;
  }
}]);
const navigation = createHandlerBoundToURL("index.html");
const index = uniqueAssets.get("index.html");
registerRoute(new NavigationRoute(options => navigation({
  ...options, params: { ...options.params, integrity: index.integrity }
}), { denylist: [/\/local-models(?:\/|$)/] }));

// A connected interface can still have no internet. Handle the first
// optional navigation without adding the model runtime to the core cache.
const modelHome = new URL("local-models/", self.registration.scope);
registerRoute(({ request, url }) => request.mode === "navigate" &&
  url.origin === modelHome.origin && url.pathname === modelHome.pathname, async ({ request }) => {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 12000);
  try {
    const response = await fetch(request, { signal: abort.signal });
    if (response.ok) return response;
  } catch {
    // Serve instructions even when the browser reports an online interface.
  } finally {
    clearTimeout(timeout);
  }
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Offline model setup</title>
    <h1>Model setup unavailable</h1>
    <p>Check your internet connection and reload to prepare the optional engine.</p>
    <p>Your original tab is unchanged. Switch back to keep working on code or ZIP files.</p>
    <a href="../#offline-check">Open Sentinel offline check</a></html>`, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'" }
  });
});

let checkInFlight, queuedCheck;
function missingAssets() {
  // A later status request must not reuse responses captured by an earlier
  // scan before eviction, a network transition, or repair. Coalesce only
  // requests waiting to START the next scan. At most one scan runs at a time
  // and at most one is queued, even with multiple visible windows.
  if (queuedCheck) return queuedCheck;
  const previous = checkInFlight;
  const check = Promise.resolve(previous).catch(() => undefined).then(() => {
    queuedCheck = undefined;
    return Promise.all(assets.map(async entry => {
      const response = await matchPrecache(entry.url);
      return await matchesBuild(response, entry) ? null : entry;
    }));
  }).then(absent => absent.filter(Boolean)).finally(() => {
    if (checkInFlight === check) checkInFlight = undefined;
  });
  queuedCheck = check;
  checkInFlight = check;
  return check;
}

let repairInFlight;
async function restoreAssets() {
  const missing = await missingAssets();
  if (!missing.length) return;
  const cache = await caches.open(cacheNames.precache);
  // Request only absent, same-origin build files. SRI rejects the bytes
  // if the host now serves a different build; no mixed-version cache.
  await Promise.allSettled(missing.map(async entry => {
    const url = new URL(entry.url, self.registration.scope);
    if (url.origin !== self.location.origin || !entry.integrity) return;
    const cacheKey = getCacheKeyForURL(url.href);
    if (!cacheKey) return;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 8000);
    try {
      const response = await fetch(url.href, {
        mode: "same-origin", credentials: "same-origin", redirect: "error",
        cache: "reload", integrity: entry.integrity, signal: abort.signal
      });
      if (await matchesBuild(response.clone(), entry)) await cache.put(cacheKey, response);
    } finally { clearTimeout(timeout); }
  }));
}

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (event.data?.type !== "SENTINEL_OFFLINE_STATUS" || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil((async () => {
    try {
      if (event.data.repair === true) {
        repairInFlight ??= restoreAssets().finally(() => { repairInFlight = undefined; });
        await repairInFlight;
      }
      const missing = await missingAssets();
      port.postMessage({ build, total: assets.length, missing: missing.length });
      // Alert the other windows we control only on damage or a repair.
      // Peer verification must not fan out into another round of checks.
      if (!event.data.peerCheck && (missing.length || event.data.repair)) {
        const notice = { type: "SENTINEL_CACHE_CHANGE", build, incomplete: missing.length > 0 };
        const windows = await self.clients.matchAll({ type: "window" }).catch(() => []);
        for (const client of windows) {
          if (client.id === event.source?.id) continue;
          try { client.postMessage(notice); } catch { /* Window closed during notification. */ }
        }
      }
    } catch {
      port.postMessage({ build, total: assets.length, missing: assets.length });
    } finally {
      port.close();
    }
  })());
});
