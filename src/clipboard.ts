// All copy actions in one page share one OS clipboard. Chromium also
// supports a same-origin Web Lock, covering other Sentinel-IR tabs/windows.
// Never queue a copy past its initiating user gesture.
let writing = false;
const COPY_LOCK = "sentinel-ir-pwa:clipboard-write";

export class ClipboardBusyError extends Error {
  constructor() { super("Another copy is still pending. Try again when it finishes."); }
}

export function clipboardFailure(error: unknown, fallback: string): string {
  return error instanceof ClipboardBusyError ? error.message : fallback;
}

export async function writeClipboardText(text: string): Promise<void> {
  if (writing) throw new ClipboardBusyError();
  writing = true;
  try {
    // The Web Locks callback runs asynchronously. Keep the existing direct
    // gesture-time write on non-Chromium browsers (notably WebKit, where
    // crossing an async boundary can invalidate clipboard authorization).
    // Only claim cross-window serialization in Chromium with Web Locks.
    const locks = /\b(?:HeadlessChrome|Chrome|Chromium)\//.test(navigator.userAgent) ? navigator.locks : undefined;
    if (locks?.request) {
      await locks.request(COPY_LOCK, { mode: "exclusive", ifAvailable: true }, async lock => {
        if (!lock) throw new ClipboardBusyError();
        await navigator.clipboard.writeText(text);
      });
    } else {
      await navigator.clipboard.writeText(text);
    }
  } finally {
    writing = false;
  }
}
