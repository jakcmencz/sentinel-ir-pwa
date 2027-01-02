import {LOCAL_MODEL_PROFILES} from '../src/localModelProfiles.ts';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, statSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const p=LOCAL_MODEL_PROFILES.find(p=>p.id===process.argv[2]);
assert(p && p.download.startsWith('https://huggingface.co/'));
const file=join(process.env.RUNNER_TEMP,'model.gguf');
execFileSync('curl',['--proto','=https','--proto-redir','=https','--fail','--silent','--show-error',
  '--location','--retry','2','--max-time','260','--output',file,p.download],{stdio:'inherit'});
assert.equal(statSync(file).size,p.size);
const hash=createHash('sha256');
for await(const chunk of createReadStream(file))hash.update(chunk);
assert.equal(hash.digest('hex'),p.sha256);
console.log('Verified',p.id,p.size,p.sha256);
