// Session-only state. Reuse the already rendered output, never keep another
// copy of a pasted report, and never enqueue a review for later execution.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export function reviewEnergy(now = () => performance.now()) {
  let lastStart = -Infinity;
  let accepted: { model: string; digest: string } | undefined;
  const digest = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));
  function remaining() {
    return Math.max(0, Math.ceil(lastStart + 60_000 - now()));
  }
  return {
    remaining,
    canStart(saver: boolean, hidden: boolean) {
      return !saver || (!hidden && !remaining());
    },
    started() {
      lastStart = now();
      accepted = undefined;
    },
    remember(model: string, text: string) {
      accepted = { model, digest: digest(text) };
    },
    matches(model: string, text: string) {
      return accepted?.model === model && accepted.digest === digest(text);
    },
    forget() { accepted = undefined; }
  };
}
