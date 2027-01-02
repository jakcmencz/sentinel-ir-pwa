import {mkdtemp, mkdir, cp, symlink, readFile, writeFile, rm} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Rebuild a separate optional engine using the repository's own integrity manifest generator.
export async function withEngine(run) {
  const stage = await mkdtemp(resolve('.ir-audit-'));
  try {
    for (const dir of ['src','third-party','local-models']) await cp(dir,join(stage,dir),{recursive:true});
    await mkdir(join(stage,'scripts'));
    await cp('scripts/build-local-models.mjs',join(stage,'scripts/build-local-models.mjs'));
    await symlink(resolve('node_modules'),join(stage,'node_modules'),'junction');
    await cp(fileURLToPath(new URL('./probe.mjs',import.meta.url)),join(stage,'src/probe.mjs'));
    const path = join(stage,'src/localModelRunner.ts');
    const src = await readFile(path,'utf8');
    if (!src.includes('currentModel.createChatCompletion(')) throw Error('Review runner changed');
    const anchor = 'model=m;timer=';
    if (src.split(anchor).length !== 2) throw Error('Missing load boundary');
    await writeFile(path,'import {makeProbe} from "./probe.mjs";\nconst attach = makeProbe();\n'+
      src.replace(anchor, 'attach(m);'+anchor));
    execFileSync(process.execPath,['scripts/build-local-models.mjs'],{cwd:stage,stdio:'inherit'});
    return await run(join(stage,'public/local-models'));
  } finally { await rm(stage,{recursive:true,force:true}); }
}
