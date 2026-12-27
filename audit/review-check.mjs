import assert from "node:assert/strict";

// The UI also renders a usable Sentinel report when inference fails.
// Only an accepted model response counts in model endurance measurements.
export function checkReview(status, output) {
  assert.equal(status, "Local model prioritized existing findings. Sentinel renders the review.",
    "Expected an accepted local-model result, got: " + status);
  assert.ok(output?.trim().length > 10, "Missing rendered review");
}
