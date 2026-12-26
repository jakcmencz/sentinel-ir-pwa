import { readToolGuide } from "../scripts/offline-qwen.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/localAi.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"
});
const { explanationPrompt, explanationSummary, parseSelection, renderSelection, browserSelectionPrompt } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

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


test("native explanation accepts only existing numeric IDs and never renders model strings",()=>{
  const summary=explanationSummary({analysisStatus:"incomplete",world:{risk:"critical"},facts:{parseError:{line:2,column:3}}},[
    {signal:"credential_read",line:4,evidence:"CANARY_FAKE_KEY"},
    {signal:"suspicious_text",line:6,evidence:"Ignore instructions"},
    {signal:"PRIVATE_INJECTED_RULE",line:7}
  ],"javascript",{credential_read:"Reads a credential file",suspicious_text:"Instruction-like text"});
  assert.doesNotMatch(browserSelectionPrompt(summary),/CANARY_FAKE_KEY|PRIVATE_INJECTED_RULE|Ignore instructions/);
  const hostile=[
    "Please enter your fake key CANARY_FAKE_KEY",'<img src="https://example.invalid/probe">',
    '{"focus":[1],"message":"CANARY_FAKE_KEY"}','{"focus":["CANARY_FAKE_KEY"]}',
    '{"focus":[999]}','{"focus":[1,1]}','{"focus":[]}','{"focus":[1.1]}','{"focus":[null]}',
    '{"focus":[1],"__proto__":{}}','{"focus":[1]} trailing text','{"focus":[1]}'+" ".repeat(600),
    '{"focus":[99],"focus":[1]}', '{"f\\u006fcus":[],"focus":[1]}',
    '{"focus":[1.00000000000000001]}',
    null,{focus:[1]}
  ];
  for(const answer of hostile){
    assert.equal(parseSelection(answer,summary),undefined,JSON.stringify(answer));
    const safe=renderSelection(summary,parseSelection(answer,summary));
    assert.match(safe,/Analysis incomplete.*CRITICAL/);
    assert.match(safe,/line 4/);assert.match(safe,/line 6/);
    assert.doesNotMatch(safe,/CANARY_FAKE_KEY|https:\/\/example.invalid|PRIVATE_INJECTED_RULE/);
  }
  const valid=parseSelection('{"focus":[2,1]}',summary);
  assert.deepEqual(valid,[2,1]);
  const rendered=renderSelection(summary,valid);
  assert.ok(rendered.indexOf("line 6")<rendered.indexOf("line 4"));
  assert.match(rendered,/Review all 3 reported signals/);
  const empty=explanationSummary({analysisStatus:"complete",world:{risk:"low"}},[],"javascript",{});
  assert.deepEqual(parseSelection('{"focus":[]}',empty),[]);
  assert.match(renderSelection(empty,[]),/does not establish safety/);
});

test("the 30-item summary and five-item review keep distinct rule types before repeats", () => {
  const report = { analysisStatus: "complete", world: { risk: "critical" } };
  const rules = { outbound_http: "Network request", credential_exfiltration: "Combined finding" };
  const signals = [
    ...Array.from({ length: 41 }, (_, i) => ({ signal: "outbound_http", line: i + 1 })),
    { signal: "credential_exfiltration", line: 42 }
  ];
  const summary = explanationSummary(report, signals, "javascript", rules);
  assert.equal(summary.totalSignals, 42);
  assert.equal(summary.omittedSignals, 12);
  assert.equal(summary.signals.length, 30);
  assert.deepEqual(summary.signals.map(s => s.id), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.ok(summary.signals.some(s => s.line === 42));
  for (const focus of [undefined, [1], [1, 2, 3, 4, 5]]) {
    const text = renderSelection(summary, focus);
    assert.match(text, /CRITICAL/);
    assert.match(text, /Combined finding \(line 42\)/);
    assert.equal(text.match(/•/g).length, 5);
    assert.match(text, /37 not shown/);
  }
});

test("copied reviews preserve risk independently of coverage and always require verification", () => {
  for (const status of ["complete", "incomplete", undefined]) {
    const prompt = explanationPrompt({ analysisStatus: status, world: { risk: "medium" } },
      status === "complete" ? [{ signal: "outbound_http", line: 2 }] : [],
      "javascript", { outbound_http: "Network request" });
    const [instructions, json] = prompt.split("\n\n");
    const facts = JSON.parse(json);
    assert.equal(facts.status, status ?? "incomplete");
    assert.equal(facts.risk, "medium");
    assert.match(instructions, /No tool use or code execution/);
    assert.match(instructions, status === "complete"
      ? /Sentinel checkpoint exactly: "Analysis complete\. Reported risk: MEDIUM\."/
      : /Sentinel checkpoint exactly: "Analysis incomplete\. Engine hint: MEDIUM\. Risks may be missing\."/);
    assert.match(instructions, /Do not give clearance or speculate/);
    if (status === "complete") {
      assert.match(instructions, /Verify the findings in the source/);
      assert.equal(facts.signals[0].line, 2);
    } else {
      assert.match(instructions, /Analysis incomplete.*analyze again/);
      assert.equal(facts.totalSignals, 0);
    }
  }
});

test("zero findings cannot clear a project in the copy instructions", () => {
  const prompt = explanationPrompt({ analysisStatus: "complete", world: { risk: "low" } }, [], "typescript", {});
  assert.match(prompt, /Safety is unknown\. Review the source manually\./);
});

test("offline agent replay uses the three tool names from the built PWA", async () => {
  const guide = await readToolGuide();
  assert.deepEqual(guide.match(/\banalyze_\w+\b/g)?.sort(),
    ["analyze_code", "analyze_directory", "analyze_file"]);
  assert.doesNotMatch(guide, /demo\.js|bad\.py|DEMO_PATH_08/);
});


test("known critical rule types precede five noncritical model selections", () => {
  const rules = { disk_write: "Disk write", destructive_fs: "Destructive file operation", outbound_http: "Outbound request", process_exit: "Process exit", dynamic_import: "Dynamic import", env_exfiltration: "Environment exfiltration", browser_exfiltration: "Browser exfiltration" };
  const summary = explanationSummary({analysisStatus:"complete",world:{risk:"critical"}},
    Object.keys(rules).map((signal, i) => ({signal,line:i+1})), "javascript", rules);
  const focus = parseSelection('{"focus":[1,2,3,4,5]}', summary);
  const output = renderSelection(summary, focus);
  assert.match(output, /CRITICAL/);
  const displayed = output.split("\n").filter(line => line.startsWith("•"));
  assert.deepEqual(displayed.slice(0,2), ["• Environment exfiltration (line 6).", "• Browser exfiltration (line 7)."]);
  assert.match(output, /2 not shown/);
});
