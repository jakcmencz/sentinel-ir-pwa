import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const code=await readFile(new URL("../src/offlineMcp.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {buildOfflineMcpConfig}=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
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
