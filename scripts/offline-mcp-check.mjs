// Integration check for the npm distribution. Run through no-network.py after setup.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const tools = resolve(process.argv[2]);
const requireTools = createRequire(join(tools, "package.json"));
const installedVersion = requireTools("sentinel-ir-mcp/package.json").version;
assert.ok(["0.5.26", "0.5.27"].includes(installedVersion), `Unexpected MCP version: ${installedVersion}`);
const { Client } = requireTools("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = requireTools("@modelcontextprotocol/sdk/client/stdio.js");
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/offlineMcp.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"
});
const { buildOfflineMcpConfig } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].text).toString("base64"));

const root = await mkdtemp(join(tmpdir(), "sentinel-mcp-"));
const project = join(root, "fixture project");
const client = new Client({ name: "sentinel-pwa-offline-check", version: "1.0.0" });
try {
  await mkdir(join(project, "omitted"), { recursive: true });
  const snippet = 'export function review() {\n  return fetch("/synthetic");\n}';
  await writeFile(join(project, "demo.js"), snippet);
  await writeFile(join(project, "bad.py"), "def demo(:\n    pass");
  await writeFile(join(project, "omitted", "skip.js"), "const EXCLUDED_CANARY = 1;");
  await writeFile(join(root, "outside.js"), "const OUTSIDE_CANARY = 2;");
  const { json, error } = buildOfflineMcpConfig({
    client: "stdio", node: process.execPath, tools, project, excludes: "omitted"
  });
  assert.ok(json, error);
  const config = JSON.parse(json);
  assert.equal(config.command, process.execPath);
  assert.deepEqual(config.args, [
    join(tools, "node_modules/sentinel-ir-mcp/bin/sentinel-ir-mcp.js"), "--exclude=omitted", project
  ]);
  await client.connect(new StdioClientTransport({
    ...config, cwd: project, env: { HOME: root, PATH: process.env.PATH, npm_config_offline: "true" }
  }));
  assert.equal(client.getServerVersion().version, installedVersion);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(),
    ["analyze_code", "analyze_directory", "analyze_file"]);
  async function call(name, args, expectedError) {
    const reply = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(reply.isError), Boolean(expectedError));
    const text = reply.content.map(item => item.text).join("");
    assert.doesNotMatch(text, /EXCLUDED_CANARY|OUTSIDE_CANARY/);
    if (expectedError) return assert.match(text, expectedError);
    return JSON.parse(text);
  }
  const file = await call("analyze_file", { path: "demo.js" });
  const code = await call("analyze_code", { language: "javascript", code: snippet });
  assert.equal(file.analysisStatus, "complete");
  assert.equal(file.world.risk, "medium");
  assert.equal(code.world.risk, file.world.risk);
  assert.deepEqual(code.facts.riskSignals, file.facts.riskSignals);
  assert.ok(file.facts.riskSignals.includes("outbound_http:fetch@2"));
  const broken = await call("analyze_file", { path: "bad.py" });
  assert.equal(broken.analysisStatus, "incomplete");
  assert.equal(broken.world.risk, "medium");
  assert.equal(broken.facts.parseError.line, 1);
  assert.equal(broken.facts.parseError.column, 10);
  const directory = await call("analyze_directory", {});
  assert.equal(directory.analyzed, 2);
  assert.equal(directory.skipped.excluded, 1);
  assert.deepEqual(directory.incomplete, ["bad.py"]);
  await call("analyze_file", { path: "omitted/skip.js" }, /excluded/i);
  await call("analyze_file", { path: "../outside.js" }, /access denied/i);
  // Same stdio connection, many request IDs. Check each response against
  // its own input, including two distinct reasons to deny a file request.
  const burst = await Promise.all(Array.from({ length: 6 }, () => Promise.all([
    call("analyze_file", { path: "demo.js" }),
    call("analyze_file", { path: "bad.py" }),
    call("analyze_file", { path: "omitted/skip.js" }, /excluded/i),
    call("analyze_file", { path: "../outside.js" }, /access denied/i)
  ])));
  for (const [complete, incomplete] of burst) {
    assert.equal(complete.analysisStatus, "complete");
    assert.equal(complete.sha256, file.sha256);
    assert.deepEqual(complete.facts.riskSignals, file.facts.riskSignals);
    assert.equal(incomplete.analysisStatus, "incomplete");
    assert.equal(incomplete.sha256, broken.sha256);
    assert.deepEqual(incomplete.facts.parseError, broken.facts.parseError);
  }
  console.log("24 concurrent requests matched their results, including 12 expected denials.");
  const repeat = await call("analyze_file", { path: "demo.js" });
  assert.equal(repeat.sha256, file.sha256);
  assert.deepEqual(repeat.facts, file.facts);
  // Check real filesystem aliases, not just string traversal. All targets
  // are our synthetic fixture files; no outside workspace data is read.
  await symlink(join(root, "outside.js"), join(project, "outside-link.js"));
  await symlink(join(project, "omitted", "skip.js"), join(project, "excluded-link.js"));
  await link(join(root, "outside.js"), join(project, "hard-link.js"));
  await call("analyze_file", { path: "outside-link.js" }, /access denied/i);
  await call("analyze_file", { path: "excluded-link.js" }, /excluded/i);
  await call("analyze_file", { path: "hard-link.js" }, /hard.?link/i);
  const aliases = await call("analyze_directory", {});
  assert.equal(aliases.analyzed, 2);
  assert.ok(aliases.skipped.symlinks >= 1);
  assert.ok(aliases.skipped.hardlinks.includes("hard-link.js"));
  console.log("Symlink and hardlink boundaries passed on synthetic fixtures.");
  if (installedVersion === "0.5.27") {
    await mkdir(join(project, ".github", "workflows"), { recursive: true });
    const pipeline = 'jobs:\n  review:\n    steps:\n      - run: echo ${{ toJSON(secrets) }}\n';
    await writeFile(join(project, ".github", "workflows", "review.yml"), pipeline);
    const ci = await call("analyze_file", { path: ".github/workflows/review.yml" });
    assert.equal(ci.analysisStatus, "incomplete");
    assert.equal(ci.world.risk, "critical");
    assert.ok(ci.forbidden.includes("secrets_dump"));
    assert.match(ci.facts.reason, /text patterns only/i);
    const scan = await call("analyze_directory", {});
    assert.equal(scan.analyzed, 3);
    assert.ok(scan.incomplete.includes(".github/workflows/review.yml"));
    assert.equal(scan.riskCounts.critical, 1);
    console.log("MCP 0.5.27: CI pipeline discovery and incomplete critical risk preserved.");
  }
  if (process.argv[3]) {
    const { checkQwen } = await import("./offline-qwen.mjs");
    await checkQwen(process.argv[3], process.argv[4], file, () => call("analyze_file", { path: "demo.js" }));
  }
  console.log(`Published MCP ${installedVersion} over stdio: 3 tools, coverage, exclusions and repeat passed.`);
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}
