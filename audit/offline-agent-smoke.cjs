"use strict";

// No model or network service is involved. This test launches only the
// explicitly selected Sentinel-IR entrypoint via the current Node executable.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

const defaultEntry = path.join(__dirname, "..", "bin", "sentinel-ir-mcp.js");
const argv = process.argv.slice(2);
if (argv.length && (argv.length !== 2 || argv[0] !== "--entrypoint" ||
    !path.isAbsolute(argv[1]) || path.basename(argv[1]) !== "sentinel-ir-mcp.js")) {
    console.error("Usage: node scripts/offline-agent-smoke.cjs [--entrypoint /absolute/path/sentinel-ir-mcp.js]");
    process.exitCode = 2;
} else {
    main(argv[1] || defaultEntry).catch(error => {
        console.error("Offline MCP smoke failed:", error.message);
        process.exitCode = 1;
    });
}

async function main(entrypoint) {
    await fs.access(entrypoint);
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "sentinel-ir-local-agent-")));
    const project = path.join(base, "project");
    const privateDir = path.join(project, "private");
    const outside = path.join(base, "outside.js");
    const source = 'export const greeting = "offline";\n';
    let client;
    try {
        await fs.mkdir(privateDir, { recursive: true });
        for (const dir of ["home", "empty-path", "npm-cache"]) await fs.mkdir(path.join(base, dir));
        await fs.writeFile(path.join(project, "clean.js"), source);
        await fs.writeFile(path.join(project, "broken.js"), "function greet(name { return name; }");
        await fs.writeFile(path.join(privateDir, "excluded.js"), "const excluded = true;");
        await fs.writeFile(outside, "const outside = true;");

        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [entrypoint, "--exclude=private/**", project],
            env: {
                HOME: path.join(base, "home"), USERPROFILE: path.join(base, "home"),
                PATH: path.join(base, "empty-path"), npm_config_cache: path.join(base, "npm-cache")
            },
            stderr: "pipe"
        });
        client = new Client({ name: "sentinel-ir-local-agent-smoke", version: "1.0.0" });
        await client.connect(transport);
        assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(),
            ["analyze_code", "analyze_directory", "analyze_file"]);

        const call = (name, args) => client.callTool({ name, arguments: args });
        const success = result => {
            assert.notEqual(result.isError, true);
            return result.structuredContent || JSON.parse(result.content[0].text);
        };
        const directory = success(await call("analyze_directory", { max_files: 10, detail: "summary" }));
        assert.deepEqual(directory.files.map(f => f.path).sort(), ["broken.js", "clean.js"]);
        assert.equal(directory.statusCounts.complete, 1);
        assert.equal(directory.statusCounts.incomplete, 1);
        assert.equal(directory.skipped.excluded > 0, true);

        const clean = success(await call("analyze_file", { path: "clean.js" }));
        assert.equal(clean.analysisStatus, "complete");
        assert.equal(clean.sha256, crypto.createHash("sha256").update(source).digest("hex"));
        const broken = success(await call("analyze_file", { path: "broken.js" }));
        assert.equal(broken.analysisStatus, "incomplete");
        const snippet = success(await call("analyze_code", { code: "def greet():\n    return 'offline'\n", target: "snippet.py" }));
        assert.equal(snippet.analysisStatus, "complete");
        assert.equal((await call("analyze_file", { path: "private/excluded.js" })).isError, true);
        assert.equal((await call("analyze_file", { path: outside })).isError, true);
        assert.equal(await fs.readFile(path.join(project, "clean.js"), "utf8"), source);
        console.log("PASS: stdio handshake, three tools, complete/incomplete, SHA-256, exclusion and outside-path refusal.");
        console.log("This verifies the MCP protocol only; no local language model was used.");
    } finally {
        try { await client?.close(); } finally { await fs.rm(base, { recursive: true, force: true }); }
    }
}
