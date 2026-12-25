// Fixed npm lifecycle names only. Never copy commands, arbitrary script names,
// package names or values into a worker result / agent summary.
const LIFECYCLE = Object.freeze(["preinstall","install","postinstall","prepare","prepublish","prepublishOnly","prepack","postpack","dependencies"]);
export function npmLifecycle(source) {
  try {
    const data = JSON.parse(source);
    if (!data || typeof data !== "object" || Array.isArray(data)) return {state:"invalid",hooks:[]};
    if (!Object.hasOwn(data,"scripts")) return {state:"parsed",hooks:[]};
    const scripts = data.scripts;
    if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return {state:"invalid",hooks:[]};
    const hooks = LIFECYCLE.filter(name => Object.hasOwn(scripts,name) && typeof scripts[name] === "string" && scripts[name].trim().length > 0);
    // npm may reject invalid lifecycle values; don't claim a successful
    // declaration inspection when we saw an unexpected shape.
    const invalid = LIFECYCLE.some(name => Object.hasOwn(scripts,name) && typeof scripts[name] !== "string");
    return {state:invalid ? "invalid" : "parsed",hooks};
  } catch { return {state:"invalid",hooks:[]}; }
}

// Filename-based review queue, not proof that any file is invoked during
// installation. Includes only common build/install/CI surfaces and indicates
// the status of the existing static check rather than rerunning anything.
export function installationRole(name) {
  const path = name.replace(/\\/g,"/");
  if (/(?:^|\/)package\.json$/i.test(path)) return "npm manifest";
  if (/(?:^|\/)(?:binding\.gyp|build\.rs|setup\.py|setup\.cfg|pyproject\.toml|cargo\.toml|makefile|gnumakefile|cmakelists\.txt|dockerfile(?:\.[^/]+)?|containerfile|rakefile|justfile)$/i.test(path)) return "Build / package configuration";
  if (/(?:^|\/)(?:\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|jenkinsfile|\.github\/workflows\/[^/]+\.ya?ml|\.circleci\/config\.ya?ml|\.buildkite\/pipeline\.ya?ml)$/i.test(path)) return "CI configuration";
  if (/(?:^|\/)(?:(?:pre|post)?install|bootstrap|setup|configure|(?:pre|post)?build|entrypoint)(?:\.[^/]+)?$/i.test(path) || /\.(?:sh|bash|zsh|fish|ksh|command|ps1|psm1|bat|cmd)$/i.test(path)) return "Possible install / shell script";
  return undefined;
}
