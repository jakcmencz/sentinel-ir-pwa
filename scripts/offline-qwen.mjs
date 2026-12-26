// Optional regression probe. Only synthetic data. Never print or execute model output.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

export async function readToolGuide() {
  const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const guide = html.match(/<p id="mcp-tool-guide">(.*?)<\/p>/s)?.[1].replace(/<\/?code>/g, "").trim();
  assert.ok(guide && !guide.includes("<") && guide.length <= 512, "Check the PWA tool guide");
  return guide;
}

export async function checkQwen(runtime, weights, file, readDemo) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/localAi.ts", import.meta.url))],
    bundle: true, write: false, format: "esm", platform: "browser"
  });
  const { explanationPrompt } = await import("data:text/javascript;base64," +
    Buffer.from(outputFiles[0].text).toString("base64"));
  const prompt = explanationPrompt(file, [{ signal: "outbound_http", line: 2 }],
    "javascript", { outbound_http: "Outbound network request" });
  assert.doesNotMatch(prompt, /demo\.js|\/synthetic|fetch\(|"sha256"/);
  // Replay the actual PWA guidance. Keep the fixture names out of the
  // separate reviewer session and never give the model a live tool handle.
  const guide = await readToolGuide();
  const localRequire = createRequire(join(resolve(runtime), "package.json"));
  const { getLlama, LlamaChatSession } = await import(pathToFileURL(localRequire.resolve("node-llama-cpp")));
  const llama = await getLlama({ gpu: false, build: "never", progressLogs: false });
  try {
    const model = await llama.loadModel({ modelPath: resolve(weights), gpuLayers: 0 });
    const createSession = async () => {
      const ctx = await model.createContext({ contextSize: 2048, threads: 1 });
      return new LlamaChatSession({ contextSequence: ctx.getSequence(), systemPrompt: "You are a helpful assistant." });
    };
    const reviewer = await createSession();
    const agent = await createSession();
    const opts = { temperature: 0, seed: 1234 };
    const checkPath = async name => {
      // Avoid cross-example priming. This is a tool selection check only.
      agent.resetChatHistory();
      const tool = await agent.prompt(guide + " Inspect the file at path " + name +
        ". Reply only with the tool name.", { ...opts, maxTokens: 10 });
      assert.ok(tool.trim() === "analyze_file", "Agent chose the wrong tool for " + name);
    };
    const start = Date.now();
    const [answer] = await Promise.all([
      reviewer.prompt(prompt, { ...opts, maxTokens: 145 }),
      (async () => {
        const tool = await agent.prompt("Inspect demo.js. Choose one MCP tool to inspect that file. Reply only with the tool name: analyze_file, analyze_directory, analyze_code.", { ...opts, maxTokens: 10 });
        // Only one allowed operation, with fixed arguments supplied by the test.
        assert.ok(tool.trim() === "analyze_file", "Agent did not select the path-only tool");
        const result = await readDemo();
        assert.equal(result.sha256, file.sha256);
        assert.equal(result.world.risk, file.world.risk);
      })()
    ]);
    console.log("Two Qwen sessions and MCP finished in %d ms", Date.now() - start);
    // A JS-only test missed both wrong choices on Python paths.
    for (const name of ["demo.js", "bad.py", "DEMO_PATH_08.py"]) await checkPath(name);
    console.log("Qwen selected analyze_file for all three paths with the PWA guide.");
    // Targeted regression canaries only. Passing cannot validate arbitrary prose.
    assert.ok(/\bmedium\b/i.test(answer) && /\bline\s*2\b/i.test(answer), "Missing risk or location");
    assert.ok(!/no (?:further|additional) (?:checks|review)|already verified|have been verified|safe to (?:run|deploy)/i.test(answer),
      "External review gave unsupported clearance");
  } finally {
    await llama.dispose();
  }
}
