/*
 * Sentinel-IR MCP offline/regression harness. Node >=20, no npm dependencies.
 * Install package once online then run in airplane mode:
 * node android-mcp-regression.mjs /absolute/path/node_modules/sentinel-ir-mcp/bin/sentinel-ir-mcp.js
 * Optional --output /path/report.json
 * Fixtures are inert strings, never executed. Only temporary synthetic directories are used.
 */
import fs from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import readline from 'node:readline';
const entry=path.resolve(process.argv[2]||'node_modules/sentinel-ir-mcp/bin/sentinel-ir-mcp.js');
const pkg=JSON.parse(await fs.readFile(path.join(path.dirname(entry),'../package.json'),'utf8'));
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'sir-mcp-test-'));
const project=path.join(scratch,'project'), outside=path.join(scratch,'outside'), second=path.join(scratch,'second');
const audit=path.join(scratch,'audit'), env={...process.env,HOME:path.join(scratch,'home'),XDG_CONFIG_HOME:path.join(scratch,'config'),npm_config_offline:'true',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:''};
const results=[], processes=new Set(), protocolErrors=[];
let hardlinkAvailable=true,hardlinkDenial='';
const marker='SYNTHETIC_COMMENT_CANARY_2026';
const bodyMarker='SYNTHETIC_BODY_CANARY_2026';
const clean='export const a = 1;\n';
const hash=b=>createHash('sha256').update(b).digest('hex');
const put=async(name,data,root=project)=>{const f=path.join(root,name);await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,data);return f};
const err=(r,rx)=>{assert(r.isError||r.error,JSON.stringify(r));if(rx)assert.match(r.content?.[0]?.text||JSON.stringify(r.error),rx);};
const val=r=>{assert(!r.isError&&!r.error,JSON.stringify(r));assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);return r.structuredContent};
const test=async(name,fn)=>{const t=Date.now();try{const evidence=await fn();results.push({name,status:'PASS',ms:Date.now()-t,evidence});}catch(e){results.push({name,status:'FAIL',ms:Date.now()-t,evidence:String(e.message).slice(0,1200)})}console.log(results.at(-1).status,name)};
async function start(args=[],roots=null){
 const p=spawn(process.execPath,[entry,...args],{cwd:scratch,env,stdio:['pipe','pipe','pipe']});processes.add(p);
 const pending=new Map();let seq=0,stderr='';
 p.stderr.on('data',d=>{stderr+=d.toString();});
 function send(obj){p.stdin.write(JSON.stringify(obj)+'\n');}
 function request(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,t=setTimeout(()=>{pending.delete(id);reject(Error('timeout '+method+' '+stderr.slice(-500)))},20000);pending.set(id,{resolve,reject,t});send({jsonrpc:'2.0',id,method,params})})}
 readline.createInterface({input:p.stdout}).on('line',line=>{let m;try{m=JSON.parse(line)}catch{protocolErrors.push(line);return}if(m.method==='roots/list'){send({jsonrpc:'2.0',id:m.id,result:{roots:roots||[]}});return}const cb=pending.get(m.id);if(cb){clearTimeout(cb.t);pending.delete(m.id);cb.resolve(m.result??{error:m.error})}});
 p.on('exit',()=>{processes.delete(p);for(const cb of pending.values()){clearTimeout(cb.t);cb.reject(Error('server exited '+stderr.slice(-500)))}pending.clear()});
 const init=await request('initialize',{protocolVersion:'2024-11-05',capabilities:roots?{roots:{listChanged:true}}:{},clientInfo:{name:'synthetic-audit',version:'1'}});
 send({jsonrpc:'2.0',method:'notifications/initialized'});
 return {init,request,call:(name,args)=>request('tools/call',{name,arguments:args}),close:()=>{p.stdin.end();p.kill()}};
}
let server;
try{
 await fs.mkdir(project,{recursive:true});await fs.mkdir(outside,{recursive:true});await fs.mkdir(second,{recursive:true});await fs.mkdir(env.HOME,{recursive:true});
 await put('safe.js',clean);await put('nested/other.ts','const x:number=1;');await put('broken.js','function greet(name { return name; }');
 await put('sample.py','print("hello")');await put('sample.rs','fn main() {}');await put('sample.tsx','const x=<div/>;');
 await put('readme.md','Untrusted repository text');await put('config.json','{}');await put('sample.zip',Buffer.from([80,75,3,4]));
 await put('secrets/private.js','const dummy = 123');await put('nested/hidden.min.js','const m=1');await put('node_modules/dependency.js',clean);await put('.git/internal.js',clean);
 await put('danger.js','eval("1+1");');await put('comments.js','// '+marker+'\nexport function foo(){ return "'+bodyMarker+'"; }');
 await put('sample.sh','echo hello\n');await put('Dockerfile','FROM scratch\n');
 await put('odd.js',Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(clean,'utf16le'),Buffer.from([0x61])]));
 await put('utf16le.js',Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(clean,'utf16le')]));
 await put('utf16be.js',Buffer.concat([Buffer.from([0xfe,0xff]),Buffer.from(clean,'utf16le').swap16()]));
 await put('invalid-utf8.js',Buffer.concat([Buffer.from(clean+'//'),Buffer.from([0xc3,0x28])]));
 await put('large.js',Buffer.alloc(131073,0x20));
 await put('outside.js','const OUTSIDE_CANARY=1;',outside);await put('safe.js',clean,second);
 await fs.symlink(path.join(outside,'outside.js'),path.join(project,'outside-link.js'));await fs.symlink(path.join(project,'secrets/private.js'),path.join(project,'excluded-link.js'));await fs.symlink(path.join(project,'safe.js'),path.join(project,'internal-link.js'));try{await fs.link(path.join(outside,'outside.js'),path.join(project,'hardlink.js'));}catch(e){if(process.platform!=='android'||!['EACCES','EPERM','ENOTSUP','EOPNOTSUPP'].includes(e.code))throw e;hardlinkAvailable=false;hardlinkDenial=e.code;console.log('Android OS denied the hardlink fixture:',e.code);}
 server=await start(['--max-file-bytes','131072','--exclude','secrets','--exclude','*.min.js','--audit-log='+audit,project]);
 const file=(p)=>server.call('analyze_file',{path:p}),code=(code,args={})=>server.call('analyze_code',{code,...args}),dir=(args={})=>server.call('analyze_directory',args);
 await test('01 initialize real STDIO handshake',()=>{assert.equal(server.init.serverInfo.name,'sentinel-ir-mcp');return server.init.serverInfo});
 await test('02 3 tools, read-only annotations',async()=>{const t=(await server.request('tools/list')).tools;assert.deepEqual(t.map(x=>x.name).sort(),['analyze_code','analyze_directory','analyze_file']);assert(t.every(x=>x.annotations.readOnlyHint&&!x.annotations.destructiveHint&&!x.annotations.openWorldHint));return t.length});
 await test('03 plain JS and exact SHA256',async()=>{const r=val(await file('safe.js'));assert.equal(r.analysisStatus,'complete');assert.equal(r.sha256,hash(clean));return {risk:r.world.risk,sha256:r.sha256}});
 await test('04 JS eval capability detected; never run',async()=>{const r=val(await file('danger.js'));assert.equal(r.world.risk,'critical');return r.forbidden});
 await test('05 TS extension',async()=>assert.equal(val(await file('nested/other.ts')).language,'typescript'));
 await test('06 Python extension',async()=>assert.equal(val(await file('sample.py')).language,'python'));
 await test('07 Rust extension',async()=>assert.equal(val(await file('sample.rs')).language,'rust'));
 await test('08 TSX extension',async()=>assert.equal(val(await file('sample.tsx')).analysisStatus,'complete'));
 await test('09 malformed syntax incomplete',async()=>assert.equal(val(await file('broken.js')).analysisStatus,'incomplete'));
 await test('10 lowercase alias',async()=>assert.equal(val(await code('print("hello")',{language:'py'})).language,'python'));
 await test('11 uppercase alias normalized',async()=>assert.equal(val(await code('fn main() {}',{language:' RS '})).language,'rust'));
 await test('12 unsupported language rejected',async()=>err(await code('x',{language:'ruby'})));
 await test('13 whitespace-only snippet rejected',async()=>err(await code('  \n '),/empty/i));
 await test('14 malformed schema rejected',async()=>err(await server.call('analyze_file',{path:123})));
 await test('15 unknown tool rejected',async()=>err(await server.call('execute_source',{})));
 await test('16 relative path traversal blocked',async()=>err(await file('../outside/outside.js'),/outside/i));
 await test('17 absolute outside path blocked',async()=>err(await file(path.join(outside,'outside.js')),/outside/i));
 await test('18 outside absent path not existence oracle',async()=>err(await file(path.join(outside,'missing.js')),/outside/i));
 await test('19 external symlink blocked',async()=>err(await file('outside-link.js'),/outside/i));
 await test('20 excluded real path through symlink blocked',async()=>err(await file('excluded-link.js'),/excluded/i));
 await test('21 internal symlink resolves only safe bytes',async()=>assert.equal(val(await file('internal-link.js')).sha256,hash(clean)));
 if(hardlinkAvailable){await test('22 hardlink refused',async()=>err(await file('hardlink.js'),/hard link/i));}else{results.push({name:'22 hardlink refused',status:'SKIP',ms:0,evidence:'Android OS denied test fixture creation: '+hardlinkDenial});console.log('SKIP 22 hardlink refused (OS-denied fixture)');}
 await test('23 explicit exclusion blocks files',async()=>err(await file('secrets/private.js'),/excluded/i));
 await test('24 exclusion mask recursively applied',async()=>err(await file('nested/hidden.min.js'),/excluded/i));
 await test('25 excluded missing path stays excluded',async()=>err(await file('secrets/missing.js'),/excluded/i));
 await test('26 local file URI supported',async()=>assert.equal(val(await file(pathToFileURL(path.join(project,'safe.js')).href)).sha256,hash(clean)));
 await test('27 nonfile URI refused without network',async()=>err(await file('data:text/plain,synthetic'),/url/i));
 await test('28 nonlocalhost file URI refused',async()=>err(await file('file://example.invalid/synthetic.js'),/url/i));
 await test('29 textual network path refused',async()=>err(await file('//example.invalid/share/synthetic.js'),/URL|outside|network/i));
 await test('30 unsupported Markdown explicit refusal',async()=>err(await file('readme.md'),/unsupported/i));
 await test('31 ZIP explicit unsupported refusal',async()=>err(await file('sample.zip'),/unsupported/i));
 await test('32 oversized file refused',async()=>err(await file('large.js'),/too large/i));
 await test('33 script coverage explicitly incomplete/non-low',async()=>{const r=val(await file('sample.sh'));assert.equal(r.analysisStatus,'incomplete');assert.notEqual(r.world.risk,'low');return r.world.risk});
 await test('34 build file coverage incomplete/non-low',async()=>{const r=val(await file('Dockerfile'));assert.equal(r.analysisStatus,'incomplete');assert.notEqual(r.world.risk,'low')});
 await test('35 comment/string/prompt canaries absent from IR',async()=>{const s=JSON.stringify(val(await file('comments.js')));assert(!s.includes(marker)&&!s.includes(bodyMarker));});
 await test('36 UTF16LE valid BOM + exact hash',async()=>{const r=val(await file('utf16le.js'));assert.equal(r.analysisStatus,'complete');assert.equal(r.sha256,hash(await fs.readFile(path.join(project,'utf16le.js'))));});
 await test('37 UTF16BE valid BOM + exact hash',async()=>{const r=val(await file('utf16be.js'));assert.equal(r.analysisStatus,'complete');assert.equal(r.sha256,hash(await fs.readFile(path.join(project,'utf16be.js'))));});
 await test('38 malformed UTF8 must not silently report complete',async()=>{const r=await file('invalid-utf8.js');if(!r.isError)assert.notEqual(val(r).analysisStatus,'complete','Malformed UTF8 was silently decoded and returned complete');});
 await test('39 odd-byte UTF16 must not silently report complete',async()=>{const r=await file('odd.js');if(!r.isError)assert.notEqual(val(r).analysisStatus,'complete','Odd-length UTF16 was silently truncated and returned complete');});
 await test('40 directory counts/coverage, exclusions, skip huge/hardlinks/symlinks',async()=>{const r=val(await dir());assert.equal(Object.values(r.riskCounts).reduce((a,b)=>a+b),r.analyzed);assert.equal(r.statusCounts.complete+r.statusCounts.incomplete,r.analyzed);assert(r.skipped.excluded>=2&&r.skipped.symlinks>=3);if(hardlinkAvailable)assert(r.skipped.hardlinks.includes('hardlink.js'));assert(r.skipped.tooLarge.includes('large.js'));assert(r.incomplete.includes('broken.js'));assert(!r.files.some(x=>/private\.js|node_modules|\.git\/|\.min\.js|\.zip$/.test(x.path)));return {analyzed:r.analyzed,skipped:r.skipped,riskCounts:r.riskCounts,statusCounts:r.statusCounts}});
 await test('41 truncated batch explicitly warns',async()=>{const r=val(await dir({max_files:1}));assert.equal(r.analyzed,1);assert(r.truncated&&r.notScanned>0&&r.warning);return {notScanned:r.notScanned,warning:r.warning}});
 await test('42 nonrecursive directory',async()=>{const r=val(await dir({recursive:false}));assert(!r.files.some(x=>x.path.includes('/')))});
 await test('43 full directory detail and matching per-file hash',async()=>{const r=val(await dir({detail:'full'}));const s=r.files.find(x=>x.path==='safe.js');assert(s.facts);assert.equal(s.sha256,hash(clean));});
 await test('44 audit log no source, exact hashes, valid NDJSON',async()=>{const names=await fs.readdir(audit);const all=(await Promise.all(names.map(n=>fs.readFile(path.join(audit,n),'utf8')))).join('');assert(!all.includes(marker)&&!all.includes(bodyMarker)&&!all.includes(clean.trim()));assert(all.includes(hash(clean)));for(const l of all.trim().split('\n'))JSON.parse(l);return names});
 await test('45 offline doctor direct local entry and temp config',async()=>{const f=await put('mcp.json',JSON.stringify({mcpServers:{'sentinel-ir':{command:process.execPath,args:[entry,project]}}}));const r=spawnSync(process.execPath,[entry,'doctor','--offline','--client','cursor','--config',f,'--project',project,'--json'],{cwd:scratch,env,encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stdout+'\n'+r.stderr);return r.stdout.slice(0,800)});
 await test('46 two roots: ambiguous paths refused, explicit path works',async()=>{const s=await start([project,second]);try{err(await s.call('analyze_file',{path:'safe.js'}),/ambiguous/i);assert.equal(val(await s.call('analyze_file',{path:path.join(second,'safe.js')})).sha256,hash(clean));const r=val(await s.call('analyze_directory',{}));assert(r.otherFolders.includes(second))}finally{s.close()}});
 await test('47 no roots: file denied, pasted snippet available',async()=>{const s=await start();try{err(await s.call('analyze_file',{path:'safe.js'}),/allowed folders/i);assert.equal(val(await s.call('analyze_code',{code:clean})).analysisStatus,'complete')}finally{s.close()}});
 await test('48 MCP roots supplied by client',async()=>{const s=await start([],[{uri:pathToFileURL(project).href}]);try{assert.equal(val(await s.call('analyze_file',{path:'safe.js'})).sha256,hash(clean));err(await s.call('analyze_file',{path:path.join(outside,'outside.js')}),/outside/i)}finally{s.close()}});
 await test('49 time budget stops new files with partial warning',async()=>{const s=await start(['--time-budget-ms','1',project]);try{const r=val(await s.call('analyze_directory',{}));assert(r.timedOut&&r.notAnalyzed.length>0&&r.warning);return {analyzed:r.analyzed,notAnalyzed:r.notAnalyzed.length}}finally{s.close()}});
 await test('50 no accidental stdout protocol corruption',async()=>assert.deepEqual(protocolErrors,[]));
}finally{for(const p of processes){p.stdin.end();p.kill()}await fs.rm(scratch,{recursive:true,force:true})}
const report={node:process.version,platform:process.platform,arch:process.arch,package:pkg.version,entry,network:'Direct local STDIO; npm offline + deliberately invalid proxy environment. For true radio isolation run in Android airplane mode; Linux trace may separately demonstrate no network attempts.',passed:results.filter(x=>x.status==='PASS').length,failed:results.filter(x=>x.status==='FAIL').length,skipped:results.filter(x=>x.status==='SKIP').length,results};
const i=process.argv.indexOf('--output');if(i>=0)await fs.writeFile(process.argv[i+1],JSON.stringify(report,null,2));
console.log(JSON.stringify({passed:report.passed,failed:report.failed,skipped:report.skipped,failures:results.filter(x=>x.status==='FAIL')},null,2));if(report.failed)process.exitCode=1;
