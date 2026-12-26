import assert from "node:assert/strict";
import test from "node:test";
import { readExplicitToolExample } from "../scripts/offline-qwen.mjs";

test("explicit MCP operation example is fixed data, not automatic execution", async () => {
  const { operation } = await readExplicitToolExample();
  assert.deepEqual(operation, { name: "analyze_file", arguments: { path: "src/example.js" } });
});
