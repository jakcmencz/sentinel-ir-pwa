/* Only the installed worker knows the precise revision of each cached asset.
 * Verify and repair against its manifest, never against arbitrary caches. */
import { cacheNames, clientsClaim } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, getCacheKeyForURL,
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
const build = import.meta.env.VITE_APP_BUILD_SHA || "local";

precacheAndRoute(assets);
cleanupOutdatedCaches();
clientsClaim();
registerRoute(new NavigationRoute(createHandlerBoundToURL("index.html")));

const missingAssets = async () => {
  const absent = await Promise.all(assets.map(async entry => {
    const response = await matchPrecache(entry.url);
    return response?.ok ? null : entry;
  }));
  return absent.filter(Boolean);
};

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
      if (response.ok) await cache.put(cacheKey, response);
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
    } catch {
      port.postMessage({ build, total: assets.length, missing: assets.length });
    } finally {
      port.close();
    }
  })());
});
