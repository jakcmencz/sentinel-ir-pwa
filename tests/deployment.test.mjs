import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import testCase from "node:test";

const workflow = await readFile(".github/workflows/deploy.yml", "utf8");
const manifest = JSON.parse(await readFile("package.json", "utf8"));

testCase("PWA package is clearly versioned as 0.2.0", () => {
  assert.equal(manifest.version, "0.2.0");
});

testCase("only pushes limited to the root README skip the Pages workflow", () => {
  const triggers = workflow.match(/^on:\s*\n([\s\S]*?)^\S/m);
  assert.ok(triggers, "Expected workflow triggers");
  const lines = triggers[1].split("\n").filter(line => line.trim() && !line.trimStart().startsWith("#"));
  assert.deepEqual(lines, [
    "  push:",
    "    branches: [main]",
    "    paths-ignore:",
    "      - README.md",
    "  pull_request:",
    "    branches: [main]",
    "  workflow_dispatch:",
  ]);
});

testCase("Pages deployment checks the publishing configuration before deploying", () => {
  assert.ok(workflow.includes("Check that GitHub Pages is enabled for Actions"));
  assert.ok(workflow.includes("$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/pages"));
  assert.ok(workflow.includes("build_type"));
  assert.ok(workflow.includes("GitHub Pages is not enabled"));
  assert.ok(workflow.includes("GitHub Pages is not configured for Actions"));
  assert.ok(workflow.includes("https://github.com/$GITHUB_REPOSITORY/settings/pages"));
  assert.ok(workflow.includes("Build and deployment → Source to GitHub Actions"));

  // Check behavior, not the exact wording chosen for a human-readable error.
  assert.match(workflow, /if \[\[ "\$http_code" == "404" \]\]; then/);
  assert.match(workflow, /if \[\[ "\$http_code" != "200" \]\]; then/);
  assert.match(workflow, /if \[\[ "\$build_type" != "workflow" \]\]; then/);
});

testCase("Pages deployment only follows a successful build and publishes its URL", () => {
  assert.match(workflow, /deploy:\s*\n\s*if: github\.event_name != 'pull_request'/);
  assert.match(workflow, /needs: build/);
  assert.match(workflow, /pages: write/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /name: github-pages\s*\n\s*url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(workflow, /id: deployment\s*\n\s*uses: actions\/deploy-pages@v5/);
});


testCase("README puts the live app and first-run instructions at the top", async () => {
  const readme = await readFile("README.md", "utf8");
  const firstSection = readme.split(/^## What it does$/m, 1)[0];

  assert.ok(firstSection.startsWith("# Sentinel-IR PWA"));
  assert.match(firstSection, /\[🚀 \*\*Launch the live app\*\*\]\(https:\/\/jakcmencz\.github\.io\/sentinel-ir-pwa\/\)/);
  assert.match(firstSection, /\[Install on a device\]\(#install-on-your-device\)/);
  assert.match(firstSection, /\[Browse the source code\]\(https:\/\/github\.com\/jakcmencz\/sentinel-ir-pwa\)/);
  assert.match(firstSection, /No installation, account, or API key is required/i);
  assert.match(firstSection, /Offline ready/);
  assert.match(firstSection, /Offline-first code and ZIP analysis/);
  assert.match(firstSection, /Offline MCP.*Node\.js and dependencies must already be installed/);
  assert.match(firstSection, /fully offline agent also needs a local model/);
  assert.match(firstSection, /not saved automatically/i);
});

testCase("pull request checks are isolated from Pages deployment concurrency", () => {
  assert.ok(workflow.includes(
    "group: ${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || 'pages' }}"
  ));
  assert.ok(workflow.includes(
    "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
  ));
});
