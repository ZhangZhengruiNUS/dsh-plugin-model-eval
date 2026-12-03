import assert from 'node:assert/strict';
import {mkdir,writeFile,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {createProtocolRegistry} from '../../src/evaluation/registry.ts';
import {LEGACY_WRITING_ID} from '../../src/evaluation/writing-edition.ts';
import {identityHash,protocolKey} from '../../src/evaluation/protocol-identity.ts';
import {bundleCachePath,readCatalogFile,readProtocolCatalog} from '../../src/resources/catalog.ts';
import {readResourceManifest} from '../../src/evaluation/protocols.ts';
import {RESOURCE_MANIFEST_SHA256} from '../../src/resources/pins.ts';
import {prepareProtocolResources,prepareResources,switchRoot} from '../../src/resources/prepare.ts';
import {withTempRoot} from '../support/temp.ts';

const packageRoot=fileURLToPath(new URL('../../',import.meta.url));
const generalId='general-task-five-original-v1-light';

test('a junction-installed package loads resources while inner resource links stay rejected',async()=>withTempRoot(async directory=>{
  const linked=join(directory,'installed-package');
  await symlink(packageRoot,linked,'junction');
  assert.deepEqual(await readProtocolCatalog(linked),await readProtocolCatalog(packageRoot));
  const registry=await createProtocolRegistry(linked);
  const descriptor=registry.list().find(value=>value.refs.generalId===generalId)!;
  const resolved=await registry.resolve(descriptor.refs);
  assert.ok(resolved.items.length>0);

  const resources=join(directory,'resources');await mkdir(resources);
  const outside=join(directory,'outside');await mkdir(outside);
  await writeFile(join(outside,'escape.txt'),'fixture');
  await symlink(outside,join(resources,'escape'),'junction');
  await assert.rejects(readCatalogFile(resources,'escape/escape.txt'),{message:'RESOURCE_LINK_REJECTED'});
}));

test('an immutable prepared bundle is reused from its ready identity after a cold start',async()=>withTempRoot(async directory=>{
  const registry=await createProtocolRegistry(packageRoot);
  const descriptor=registry.list().find(value=>value.refs.generalId===generalId)!;
  const catalog=await readProtocolCatalog(packageRoot);
  const entry=catalog.entries.find(value=>protocolKey(value.refs)===protocolKey(descriptor.refs))!;
  const bundle=catalog.bundles.find(value=>value.id===entry.bundleId)!;
  const {path:root}=await switchRoot(join(directory,'data'),{writing:false});
  const destination=bundleCachePath(root,bundle),preparedAt='2026-12-01T00:00:00.000Z';
  await mkdir(destination,{recursive:true});
  await writeFile(join(destination,'.ready.json'),JSON.stringify({manifestHash:identityHash(bundle),preparedAt})+'\n');

  const prepared=await prepareProtocolResources(root,descriptor,packageRoot);
  assert.equal(prepared.cached,true);
  assert.equal(prepared.resourcesPath,destination);
  assert.equal(prepared.preparedAt,preparedAt);
  assert.equal(prepared.manifestHash,identityHash(bundle));

  await writeFile(join(destination,'.ready.json'),JSON.stringify({manifestHash:'0'.repeat(64),preparedAt})+'\n');
  await assert.rejects(prepareProtocolResources(root,descriptor,packageRoot),{message:'PREPARED_VERSION_MISMATCH'});
}));

test('the legacy prepared resource cache uses the same cross-restart boundary',async()=>withTempRoot(async directory=>{
  const packageResources=join(packageRoot,'resources'),manifest=await readResourceManifest(packageResources);
  const {path:root}=await switchRoot(join(directory,'data'),{writing:false});
  const destination=join(root,'resources',manifest.resourceVersion+'-'+RESOURCE_MANIFEST_SHA256.slice(0,12));
  const preparedAt='2026-12-01T00:00:00.000Z';
  await mkdir(destination,{recursive:true});
  await writeFile(join(destination,'.ready.json'),JSON.stringify({manifestHash:RESOURCE_MANIFEST_SHA256,preparedAt})+'\n');
  const prepared=await prepareResources(root,manifest,packageResources);
  assert.equal(prepared.cached,true);
  assert.equal(prepared.resourcesPath,destination);
  assert.equal(prepared.preparedAt,preparedAt);
}));

test('one registry reuses an immutable resolved protocol across separate admissions',async()=>{
  const registry=await createProtocolRegistry(packageRoot);
  const descriptor=registry.list().find(value=>value.refs.generalId===generalId)!;
  const first=await registry.resolve(descriptor.refs);
  const second=await registry.resolve({...descriptor.refs});
  assert.strictEqual(second,first);
  assert.strictEqual(await registry.resolve(descriptor.refs),first);
});

test('resolved history data is not shared across data roots',async()=>{
  let root='root-a';
  const historicalWriting=(sourceId:string)=>({id:'writing/'+sourceId,track:'writing' as const,datasetId:'writing',sourceId,sourceHash:sourceId,
    prompt:[{role:'user' as const,content:sourceId}],grading:{}});
  const registry=await createProtocolRegistry(packageRoot,async()=>[historicalWriting(root)],()=>root);
  const descriptor=registry.list().find(value=>value.refs.generalId===generalId)!;
  const refs={...descriptor.refs,writingId:LEGACY_WRITING_ID};
  const first=await registry.resolve(refs);
  assert.equal(first.items.at(-1)?.sourceId,'root-a');
  root='root-b';
  const second=await registry.resolve(refs);
  assert.equal(second.items.at(-1)?.sourceId,'root-b');
  assert.notStrictEqual(second,first);
});
