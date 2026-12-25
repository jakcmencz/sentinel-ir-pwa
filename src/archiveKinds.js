const SOURCES = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py|pyi|rs)$/i;
// Same target-driven text heuristics used by Sentinel-IR 0.5.30 for scripts
// and named CI files. Do not pass an explicit unknown language to CI: that
// bypasses the engine's target-specific CI rules.
const CI_PATH = /(^|\/)(?:\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|jenkinsfile|\.github\/workflows\/[^/]+\.ya?ml|\.circleci\/config\.ya?ml|\.buildkite\/pipeline\.ya?ml)$/i;
const SCRIPT = /\.(?:sh|bash|zsh|fish|ksh|command|ps1|psm1|bat|cmd|rb|pl|php|mk)$/i;
const SCRIPT_NAME = /(?:^|\/)(?:makefile|gnumakefile|configure|(?:pre|post)?install|bootstrap|setup|(?:pre|post)build|entrypoint|rakefile|justfile|dockerfile(?:\.[^/]+)?|containerfile|build|package\.json)$/i;
const TEXT = /\.(?:md|markdown|mdx|mdc|txt|rst|adoc|json|jsonc|ya?ml|toml|ini|cfg|conf|xml|html?|prompt|rules|patch|diff|sha256|sha512)$/i;
const TEXT_NAME = /(?:^|\/)(?:\.cursorrules|\.windsurfrules|readme|license|notice|agents|claude|gemini|copilot-instructions|sha256sums|sha512sums)$/i;
export function archiveKind(name) {
  const path = name.replace(/\\/g,"/");
  if (SOURCES.test(path)) return "source";
  if (CI_PATH.test(path) || SCRIPT.test(path) || SCRIPT_NAME.test(path)) return "script";
  if (TEXT.test(path) || TEXT_NAME.test(path)) return "text";
  return undefined;
}


// Budget order is explicit and deterministic. Agent-facing instructions and
// build/CI commands are seen before ordinary code, then other repository text.
const AGENT_DOCUMENT = /(?:^|\/)(?:agents|claude|gemini|readme|copilot-instructions)(?:\.(?:md|txt|rst))?$|(?:^|\/)(?:\.cursorrules|\.windsurfrules)$|(?:^|\/)(?:\.cursor\/rules|\.windsurf\/rules|\.github\/(?:instructions|prompts))\//i;
export function archiveScanPriority(name) {
  const path = name.replace(/\\/g,"/");
  if (AGENT_DOCUMENT.test(path)) return 0;
  const kind=archiveKind(path);
  return kind === "script" ? 1 : kind === "source" ? 2 : 3;
}
