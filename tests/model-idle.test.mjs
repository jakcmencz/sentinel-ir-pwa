import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/modelIdle.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"
});
const { modelIdle } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

function setup() {
  const state = { wall: 0, mono: 0, count: 0, alarm: undefined };
  const idle = modelIdle(() => state.count++, {
    wall: () => state.wall, mono: () => state.mono,
    schedule(fn, ms) { assert.equal(state.alarm, undefined); state.alarm = {fn, ms}; return 0; },
    cancel() { state.alarm = undefined; }
  });
  return { idle, state };
}
test("a hidden session expires on resume even with suspended timers and a frozen monotonic clock", () => {
  const { idle, state } = setup();
  idle.start(false);
  assert.equal(state.alarm.ms, 300000);
  state.wall = 10000;
  idle.check(true);
  assert.equal(state.alarm.ms, 60000);
  state.wall += 59999;
  idle.check(true);
  assert.equal(state.alarm.ms, 1);
  state.wall++;
  idle.check(false);
  idle.check(false);
  assert.equal(state.count, 1);
  assert.equal(state.alarm, undefined);
});
test("tab switching cannot extend the overall limit, even with wall clock rollback", () => {
  const { idle, state } = setup();
  idle.start(true);
  state.mono = 30000;
  idle.check(false);
  assert.equal(state.alarm.ms, 270000);
  state.wall = -100000;
  state.mono = 299999;
  idle.check(true);
  assert.equal(state.alarm.ms, 1);
  state.mono++;
  state.alarm.fn();
  assert.equal(state.count, 1);
});
test("no alarm while reviewing or unloading, and stale callbacks cannot close the next session", () => {
  const { idle, state } = setup();
  idle.start(false);
  const old = state.alarm.fn;
  idle.stop();
  state.mono = 600000;
  old();
  idle.check(true);
  assert.equal(state.alarm, undefined);
  idle.start(false);
  old();
  assert.equal(state.alarm.ms, 300000);
  assert.equal(state.count, 0);
});
