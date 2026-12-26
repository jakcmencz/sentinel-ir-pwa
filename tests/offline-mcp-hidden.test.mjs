import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const { outputFiles } = await build({entryPoints:[fileURLToPath(new URL('../src/offlineMcp.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'});
const {buildOfflineMcpConfig}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const base={node:'node',tools:'/tools/sentinel-ir-local',project:'/work/project',excludes:'private',client:'stdio'};
test('offline MCP refuses invisible or direction-changing scope characters rather than copying ambiguous JSON',()=>{
  const invisible=['\u200b','\u0000','\u007f','\u0085','\u00ad','\u061c','\u180e','\u200c','\u200d','\u200e','\u200f','\u2028','\u2029','\u202a','\u202e','\u2060','\u2066','\u2069','\ufeff'];
  for(const char of invisible) for(const [field,value] of Object.entries({node:'/usr/bin/no'+char+'de',tools:'/tools/sen'+char+'tinel-ir-local',project:'/work/pro'+char+'ject',excludes:'pri'+char+'vate'})) {
    const result=buildOfflineMcpConfig({...base,[field]:value});assert.equal(result.json,'',field+' U+'+char.codePointAt(0).toString(16));assert.match(result.error,/invisible or control/);
  }
  const valid=buildOfflineMcpConfig({...base,project:'/work/žlutý مشروع',excludes:'složka s mezerou\r\n日本語\r\nملفات'});
  assert.ok(valid.json,valid.error);assert.deepEqual(JSON.parse(valid.json).args.slice(1),['--exclude=složka s mezerou','--exclude=日本語','--exclude=ملفات','/work/žlutý مشروع']);
});
