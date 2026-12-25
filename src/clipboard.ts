// One page shares one OS clipboard across the source editor, ZIP reports,
// local AI and MCP setup. Do not queue a write after its user gesture expires,
// or let an earlier raw/private copy finish after a later path-free export.
let writing = false;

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
    await navigator.clipboard.writeText(text);
  } finally {
    writing = false;
  }
}
