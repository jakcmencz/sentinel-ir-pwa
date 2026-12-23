import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import testCase from "node:test";

const workflow = await readFile(".github/workflows/deploy.yml", "utf8");
const manifest = JSON.parse(await readFile("package.json", "utf8"));

testCase("PWA package is clearly versioned as 0.2.0", () => {
  assert.equal(manifest.version, "0.2.0");
});

testCase("Pages deployment checks the publishing configuration before deploying", () => {
  assert.match(workflow, /Check that GitHub Pages is enabled for Actions/);
  assert.match(workflow, /GITHUB_API_URL\/repos\/\$GITHUB_REPOSITORY\/pages/);
  assert.match(workflow, /build_type/);
  assert.match(workflow, /GitHub Pages is not enabled/);
  assert.match(workflow, /GitHub Pages is not configured for Actions/);
  assert.match(workflow, /select GitHub Actions/);
});

testCase("Pages deployment only follows a successful build and publishes its URL", () => {
  assert.match(workflow, /deploy:\s*\n\s*if: github\.event_name != 'pull_request'/);
  assert.match(workflow, /needs: build/);
  assert.match(workflow, /pages: write/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /name: github-pages\s*\n\s*url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(workflow, /id: deployment\s*\n\s*uses: actions\/deploy-pages@v5/);
});
