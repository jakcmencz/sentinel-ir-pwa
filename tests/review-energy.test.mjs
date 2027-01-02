import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/reviewEnergy.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"
});
const { reviewEnergy } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("saver counts review starts, does not queue and keeps the deadline across toggles", () => {
  let now = 123;
  const energy = reviewEnergy(() => now);
  assert.equal(energy.canStart(true,true),false);
  assert.equal(energy.canStart(false,true),true);
  assert.equal(energy.canStart(true,false),true);
  energy.started();
  assert.equal(energy.remaining(),60000);
  assert.equal(energy.canStart(false,false),true);
  now += 59999;
  assert.equal(energy.canStart(true,false),false);
  assert.equal(energy.remaining(),1);
  now++;
  assert.equal(energy.canStart(true,true),false);
  assert.equal(energy.canStart(true,false),true);
  assert.equal(energy.remaining(),0);
});
test("reuse requires one accepted result for the exact report and pinned model", () => {
  const energy = reviewEnergy();
  const report = "Zpráva 🐎";
  assert.equal(energy.matches("A",report),false);
  energy.remember("A",report);
  assert.equal(energy.matches("A",report),true);
  assert.equal(energy.matches("B",report),false);
  assert.equal(energy.matches("A",report+" "),false);
  energy.forget();
  assert.equal(energy.matches("A",report),false);
  energy.remember("A",report);
  energy.started();
  assert.equal(energy.matches("A",report),false);
});
