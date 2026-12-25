import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const code = await readFile(new URL("../src/localAi.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { explanationPrompt } = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));

test("explanation summary caps findings and excludes source-derived strings including unknown rule IDs", () => {
  const marker = "PRIVATE_SOURCE_IGNORE_SYSTEM_PROMPT";
  const report = {
    analysisStatus: "incomplete", world: { risk: marker },
    source: marker, facts: { parseError: { line: 3, column: 8, expected: marker }, env: [marker] }
  };
  const signals = [{ signal: marker, line: 42, evidence: marker }, { signal: "__proto__", line: 9 },
    ...Array.from({ length: 999 }, (_, n) => ({ signal: "outbound_http", line: n + 1, evidence: marker }))];
  const prompt = explanationPrompt(report, signals, marker, { outbound_http: "Network request" });
  assert.doesNotMatch(prompt, /PRIVATE_SOURCE|__proto__/);
  const decoded = JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2));
  assert.equal(decoded.language, "unknown");
  assert.equal(decoded.status, "incomplete");
  assert.equal(decoded.risk, "unknown");
  assert.equal(decoded.totalSignals, 1001);
  assert.equal(decoded.unknownSignalCount, 2);
  assert.equal(decoded.omittedSignals, 971);
  assert.equal(decoded.signals.length, 30);
  assert.deepEqual(decoded.parseLocation, { line: 3, column: 8 });
  assert.ok(prompt.length < 5000);
});

test("production content security policy remains same-origin-only even with optional AI", async () => {
  const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const policy = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(policy, /(?:^|; )connect-src 'self'(?:;|$)/);
  assert.doesNotMatch(policy, /localhost|127\.0\.0\.1|https:|\*/);
});
