import {build} from 'esbuild';import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';import {createHash} from 'node:crypto';import {resolve} from 'node:path';
const out=resolve('public/local-models');await mkdir(out,{recursive:true});
// Compute the runtime identity from the actual bundled bytes with a placeholder
// for the identity itself; any asset/toolchain change produces a different cache.
const placeholder='__SENTINEL_OPTIONAL_RUNTIME_VERSION_PLACEHOLDER__';
await build({entryPoints:['src/localModelRunner.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,define:{__LOCAL_RUNTIME_BUILD__:JSON.stringify(placeholder)},outfile:resolve(out,'runner.js')});
for(const [from,to] of [['local-models/index.html','index.html'],['node_modules/@wllama/wllama/esm/wasm/wllama.wasm','wllama.wasm'],['node_modules/@wllama/wllama/LICENCE','wllama-LICENSE.txt'],['node_modules/@noble/hashes/LICENSE','noble-LICENSE.txt'],['third-party/llama-cpp-LICENSE.txt','llama-cpp-LICENSE.txt']])await copyFile(from,resolve(out,to));
// Keep the guide in the optional runtime's existing, integrity-checked stylesheet.
await writeFile(resolve(out,"style.css"), Buffer.concat([await readFile("local-models/style.css"),await readFile("src/assistant.css"),await readFile("src/permission.css")]));
const files=['index.html','style.css','runner.js','wllama.wasm','wllama-LICENSE.txt','noble-LICENSE.txt','llama-cpp-LICENSE.txt'];
const template=await readFile('local-models/sw.template.js','utf8');const versionHash=createHash('sha256');for(const path of files)versionHash.update(await readFile(resolve(out,path)));versionHash.update(template);const version=versionHash.digest('hex').slice(0,20);
const runner=await readFile(resolve(out,'runner.js'),'utf8');if(!runner.includes(placeholder))throw Error('Missing local runtime version placeholder.');await writeFile(resolve(out,'runner.js'),runner.replaceAll(placeholder,version));
const assets=[];for(const path of files){const bytes=await readFile(resolve(out,path));assets.push({path,integrity:'sha384-'+createHash('sha384').update(bytes).digest('base64')});}
await writeFile(resolve(out,'sw.js'),template.replace('__MODEL_VERSION__',JSON.stringify(version)).replace('__MODEL_ASSETS__',JSON.stringify(assets)));
console.log('Optional offline model runtime built separately',version);
