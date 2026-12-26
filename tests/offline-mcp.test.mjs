import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/offlineMcp.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"
});
const { buildOfflineMcpConfig } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const base={node:"node",tools:"/tools/sentinel-ir-local",project:"/work/project",excludes:"secrets",client:"stdio"};
test("offline MCP refuses paths that trimming would silently change",()=>{
  for(const [field,values] of Object.entries({
    project:["/work/project/ ","/work/project "," /work/project","/work/project\u00a0"],
    tools:["/tools/sentinel-ir-local ","/tools/sentinel-ir-local/ "],
    node:["/usr/bin/node "," /usr/bin/node"]
  })) for(const value of values) {
    const r=buildOfflineMcpConfig({...base,[field]:value});
    assert.equal(r.json,"",field+JSON.stringify(value));assert.ok(r.error);
  }
});
test("ordinary spaces and non-ASCII in exact local paths are preserved",()=>{
  const project="/work/žlutý project";
  const config=JSON.parse(buildOfflineMcpConfig({...base,project}).json);
  assert.equal(config.args.at(-1),project);
  assert.equal(config.args[1],"--exclude=secrets");
});
test("Windows ambiguous path segments are refused but ordinary project paths work",()=>{
  const windows={...base,tools:"C:\\Tools\\sentinel-ir-local",node:"C:\\Program Files\\nodejs\\node.exe",project:"C:\\Work Space\\project"};
  assert.equal(JSON.parse(buildOfflineMcpConfig(windows).json).args.at(-1),windows.project);
  for(const project of ["C:\\Work Space\\project.\\child","C:\\Work Space\\project \\child","C:\\Work Space\\project:stream","C:\\Work Space\\project. ","C:\\Work Space\\.. \\child"]) {
    assert.equal(buildOfflineMcpConfig({...windows,project}).json,"",project);
  }
});

test("Windows DOS device names, including superscripts and extensions, are rejected in all local paths", () => {
  const valid = {...base, tools:"C:\\Tools\\sentinel-ir-local", node:"node", project:"C:\\Work\\project"};
  for (const reserved of ["CON", "aux.txt", "NUL", "PRN", "COM1", "COM¹", "Com².js", "LPT³.txt"]) {
    for (const [field, value] of Object.entries({
      project:"C:\\Work\\"+reserved+"\\project",
      tools:"C:\\Tools\\"+reserved,
      node:"C:\\Tools\\"+reserved
    })) {
      assert.equal(buildOfflineMcpConfig({...valid,[field]:value}).json, "", field+" "+value);
    }
  }
  for (const project of ["C:\\Work\\ordinary²", "C:\\Work\\COM10", "C:\\Work\\LPT4x", "C:\\Work\\console"]) {
    assert.equal(JSON.parse(buildOfflineMcpConfig({...valid,project}).json).args.at(-1),project);
  }
  // The formatter does not impose Windows semantics on a POSIX local path.
  assert.equal(JSON.parse(buildOfflineMcpConfig({...base,project:"/work/COM¹"}).json).args.at(-1),"/work/COM¹");
});


test("offline MCP refuses exclusion whitespace that the CLI would trim to a different target", () => {
  for (const excludes of [" private", "private ", "./ private", "private /", "\tprivate", "private\u00a0", " ", "normal\n private", "./\u00a0private", "private\u00a0/"]) {
    const result = buildOfflineMcpConfig({...base, excludes});
    assert.equal(result.json, "", JSON.stringify(excludes));
    assert.match(result.error, /whitespace/i);
  }
  const valid = buildOfflineMcpConfig({...base, excludes: "\nprivate folder\nconfig/my secret.js\n./normal//dir/\n"});
  assert.ok(valid.json, valid.error);
  assert.deepEqual(JSON.parse(valid.json).args.slice(1,-1), ["--exclude=private folder", "--exclude=config/my secret.js", "--exclude=normal/dir"]);
});
