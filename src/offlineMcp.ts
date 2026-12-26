import { windowsReservedName } from "./windowsPath.js";

export const OFFLINE_MCP_INSTALL_COMMAND =
  "npm install --prefix sentinel-ir-local --save-exact sentinel-ir-mcp@stable-0.5";

type LocalPath = { value: string; windows: boolean };

// Match the archive reader's invisible/control path policy. These characters
// can make two different permission scopes look identical in the preview.
// Refuse rather than normalize them away; visible Unicode names remain valid.
const HIDDEN_SCOPE_CHAR = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;

// This is only a formatter. We cannot inspect the user's device, resolve
// environment variables, symlinks or home directories, or grant access.
function localAbsolutePath(raw: string): LocalPath | null {
  // Never trim a filesystem path: "/project/ " can name a different (and
  // narrower) folder than "/project". Reject ambiguous surrounding whitespace
  // instead of silently granting the parent folder to the local MCP server.
  const value = raw;
  if (!value || value !== value.trim() || /[\u0000-\u001f]/.test(value)) return null;
  const windows = /^[a-zA-Z]:[\\/]/.test(value);
  // UNC/network roots and shell placeholders are not local absolute paths.
  if (!windows && (!value.startsWith("/") || value.startsWith("//"))) return null;
  const normalized = windows ? value.replace(/\//g, "\\").replace(/[\\]+$/, "") : value.replace(/\/+$/, "");
  const parts = normalized.split(windows ? "\\" : "/");
  if (parts.includes(".") || parts.includes("..")) return null;
  // Win32 can normalize trailing dots/spaces in path segments. Reject those
  // aliases and invalid filename characters instead of guessing the target.
  if (windows && parts.slice(1).some(part => /[ .]$|[<>:"|?*]/.test(part) || windowsReservedName(part))) return null;
  if (!normalized || /^[a-zA-Z]:$/.test(normalized)) return null;
  return { value: normalized, windows };
}

export type ConfigInput = {
  node: string;
  tools: string;
  project: string;
  excludes: string;
  client: string;
};

export function buildOfflineMcpConfig(input: ConfigInput): { json: string; error: string } {
  if ([input.node, input.tools, input.project, ...input.excludes.split(/\r?\n/)].some(value => HIDDEN_SCOPE_CHAR.test(value)))
    return { json: "", error: "Paths and exclusions cannot contain invisible or control characters (including hidden whitespace). Verify the exact folder names on your device." };
  const tools = localAbsolutePath(input.tools);
  const project = localAbsolutePath(input.project);
  if (!tools || !project) return { json: "", error: "Enter exact absolute local folder paths without surrounding whitespace, ambiguous Windows names, whole disks or network shares." };
  if (tools.windows !== project.windows) return { json: "", error: "Use paths from the same operating system." };
  const node = input.node;
  if (!/^node(?:\.exe)?$/i.test(node)) {
    const executable = localAbsolutePath(node);
    if (!executable || executable.windows !== tools.windows || /[\\/]$/.test(node))
      return { json: "", error: "Enter node or the absolute path to the Node.js executable." };
  }
  const separator = tools.windows ? "\\" : "/";
  const entrypoint = [tools.value, "node_modules", "sentinel-ir-mcp", "bin", "sentinel-ir-mcp.js"].join(separator);
  // The MCP CLI trims each pattern. A private folder can legitimately begin
  // or end with whitespace on POSIX. Silently trimming changes which files
  // are excluded; reject ambiguous entries rather than grant wider access.
  const rawPatterns = input.excludes.split(/\r?\n/).filter(line => line !== "");
  if (rawPatterns.length > 100) return { json: "", error: "Use at most 100 exclusion patterns." };
  const patterns: string[] = [];
  for (const raw of rawPatterns) {
    if (raw !== raw.trim())
      return { json: "", error: "Exclusion patterns cannot start or end with whitespace. MCP trims them, which may exclude a different path." };
    // Match the published MCP CLI's relative exclusion format.
    let pattern = raw.normalize("NFC").replace(/\\/g, "/");
    if (pattern.length > 256 || /["&|<>^%!\u0000-\u001f]/.test(pattern) ||
        pattern.startsWith("/") || /^[a-z]:/i.test(pattern))
      return { json: "", error: "Use relative exclusion patterns of at most 256 characters." };
    while (pattern.startsWith("./")) pattern = pattern.slice(2);
    pattern = pattern.replace(/\/+/g, "/").replace(/\/$/, "");
    // A ./ prefix or trailing slash can expose whitespace that the CLI
    // would trim during its second normalization of our generated argument.
    if (pattern !== pattern.trim())
      return { json: "", error: "Exclusion patterns cannot normalize to surrounding whitespace. Use a narrower allowed folder if needed." };
    // Validate again after stripping ./ and collapsing separators. Otherwise
    // .//secret or ./C:/private becomes an absolute exclusion that MCP rejects.
    if (!pattern || pattern.startsWith("/") || /^[a-z]:/i.test(pattern) ||
        pattern.split("/").some(part => part === "." || part === ".."))
      return { json: "", error: "Exclusions must name paths inside the project." };
    patterns.push(pattern);
  }
  const config = { command: node, args: [entrypoint, ...patterns.map(pattern => "--exclude=" + pattern), project.value] };
  const document = input.client === "vscode"
    ? { servers: { "sentinel-ir": { type: "stdio", ...config } } }
    : input.client === "stdio" ? config : { mcpServers: { "sentinel-ir": config } };
  return { json: JSON.stringify(document, null, 2), error: "" };
}
