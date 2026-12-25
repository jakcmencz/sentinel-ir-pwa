// A tab can retain its original JS after another window activates a new
// service worker. Stable worker/grammar URLs then belong to the new build.
// Keep its draft and completed reports readable, but don't start new analysis.
export const RELOAD_REQUIRED_EVENT = "sentinel-build-reload-required";
export const RELOAD_REQUIRED_MESSAGE = "A new app version is active. Save your source and reports, then reload to continue analysis.";
let required = false;
export function isReloadRequired(): boolean { return required; }
export function requireReload(): void {
  if (required) return;
  required = true;
  document.documentElement.dataset.reloadRequired = "true";
  document.dispatchEvent(new Event(RELOAD_REQUIRED_EVENT));
}
