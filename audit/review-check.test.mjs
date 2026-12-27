import {test} from "node:test";
import assert from "node:assert/strict";
import {checkReview} from "./review-check.mjs";

const ok = "Local model prioritized existing findings. Sentinel renders the review.";
const body = "A nonempty Sentinel report is still displayed";
test("accept a rendered model review", () => checkReview(ok, body));
test("a successful status alone is insufficient", () => {
  for (const empty of [null, "", " ".repeat(20)]) assert.throws(() => checkReview(ok, empty));
});
for (const status of [
  "Model output rejected. Showing Sentinel’s own review.",
  "No eligible findings for the model to rank. Showing Sentinel’s own review.",
  "Review canceled or timed out. Showing Sentinel’s own review.",
  "Model worker failed. Showing Sentinel’s own review.",
  "Local model could not complete its review. Showing Sentinel’s own review.",
]) test("exclude fallback: " + status, () => assert.throws(() => checkReview(status, body)));
