import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import type {RunSummary} from '../src/contracts.ts';
import {previewToolIntentRegrade} from '../src/evaluation/tool-intent-regrade.ts';
import {decodeFrozenJson,readFrozenFile} from '../src/evaluation/offline-regrade.ts';
import {identityHash,protocolKey} from '../src/evaluation/protocol-identity.ts';
import {createProtocolRegistry} from '../src/evaluation/registry.ts';
import type {ItemRecord,RunManifest} from '../src/history/store.ts';

const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
async function snapshot<T>(path:string){
  for(let dir=path;;){
    const stat=await lstat(dir);
    if(stat.isSymbolicLink()||await realpath(dir)!==dir)throw Error('PREVIEW_SOURCE_LINK');
    const parent=resolve(dir,'..');if(parent===dir)break;dir=parent;
  }
  const info=await lstat(path);
  if(!info.isFile()||info.size>64*1024*1024)throw Error('PREVIEW_SOURCE_FILE');
  const bytes=await readFile(path),pin={path,sha256:sha(bytes)};
  return {value:decodeFrozenJson(bytes) as T,pin};
}
async function main(){
  const [root,...ids]=process.argv.slice(2);
  if(!root||ids.length<1||ids.length>20||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)))throw Error('USAGE: node --import tsx scripts/preview-tool-intent-regrade.ts HISTORY_ROOT RUN_ID [...RUN_ID]');
  const packageRoot=resolve(import.meta.dirname,'..'),resources=join(packageRoot,'resources'),registry=await createProtocolRegistry(packageRoot),signal=new AbortController().signal;
  const outputs=[];
  for(const id of ids){
    const run=join(resolve(root),'history','runs',id);
    const manifest=await snapshot<RunManifest>(join(run,'run.json')),summary=await snapshot<RunSummary>(join(run,'summary.json'));
    const track=summary.value.tracks.general;
    if(manifest.value.runId!==id||summary.value.runId!==id||manifest.value.batchId!==summary.value.batchId||
      protocolKey(manifest.value.protocols)!==protocolKey(summary.value.protocols)||identityHash(manifest.value.target)!==identityHash(summary.value.target)||
      summary.value.details!=='available'||track?.status!=='completed'||track.score===undefined||!track.completedAt)throw Error('PREVIEW_SOURCE_NOT_COMPLETE');
    const protocol=await registry.resolve(manifest.value.protocols);
    const files=await Promise.all(manifest.value.requiredItems.filter(q=>q.track==='general').map(q=>snapshot<ItemRecord>(join(run,'details','items',sha(q.id)+'.json'))));
    const pins=[manifest.pin,summary.pin,...files.map(f=>f.pin)];
    const preview=await previewToolIntentRegrade({manifest:manifest.value,items:files.map(f=>({record:f.value,sha256:f.pin.sha256})),
      sourceCompletedAt:track.completedAt,sourceScore:track.score,sourceEvidenceHash:identityHash(pins.map(p=>p.sha256))},protocol,resources,signal);
    for(const pin of pins)await readFrozenFile(pin);
    outputs.push(preview);
  }
  console.log(JSON.stringify(outputs,null,2));
}
await main();
