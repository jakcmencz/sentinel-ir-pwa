import assert from "node:assert/strict";
import test from "node:test";
import { attemptServiceWorkerUpdate } from "../src/update.js";

test("service worker update reports success when the update completes", async () => {
  let called = false;
  const result = await attemptServiceWorkerUpdate(async () => { called = true; }, () => {
    assert.fail("success must not call the failure handler");
  });
  assert.equal(called, true);
  assert.equal(result, true);
});

test("service worker update exposes rejection so the UI can recover", async () => {
  const failure = new Error("simulated update rejection");
  let reported;
  const result = await attemptServiceWorkerUpdate(
    async () => { throw failure; },
    error => { reported = error; }
  );
  assert.equal(result, false);
  assert.equal(reported, failure);
});
