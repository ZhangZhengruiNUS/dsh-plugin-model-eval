import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdir,realpath,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {GeneratedAnswer,Question} from '../../src/contracts.ts';
import {createProtocolRegistry} from '../../src/evaluation/registry.ts';
import {gradeGeneral} from '../../src/evaluation/grade-general.ts';
import {CONTEST_WALL_SAFETY_ID} from '../../src/evaluation/contest-budget.ts';
import {createCodeRunner} from '../../src/runtime/runner.ts';
import {createRuleGrader} from '../../src/runtime/rule-grader.ts';
import {createToolDispatcher} from '../../src/runtime/tool-dispatcher.ts';
import {CONTEST_DIAGNOSTIC_SHA256} from '../../src/runtime/contest-diagnostic-pin.ts';
import {createContestDiagnosticRunner} from '../../src/runtime/contest-diagnostic-runner.ts';
import {verifyRuntime} from '../../src/runtime/integrity.ts';
import {selfcheckContestDriver} from '../../src/resources/selfcheck.ts';
import {withTempRoot} from '../support/temp.ts';
import {resolvePackagedResources} from '../../src/resources/catalog.ts';

// Reproduce the path the Host may receive from the local package installer.
const packageRoot=fileURLToPath(new URL('../../',import.meta.url));
const runtimeRoot=join(packageRoot,'resources','runtime');
const generalId='general-task-five-original-v1-light';

async function junction(directory:string):Promise<string>{
  const linked=join(directory,'installed-package');
  await symlink(packageRoot,linked,'junction');
  return linked;
}

test('contest grading uses the packaged diagnostic driver through an installed package junction',async()=>withTempRoot(async directory=>{
  const linked=await junction(directory);
  await assert.rejects(verifyRuntime(join(linked,'resources','diagnostics','contest'),'contest',CONTEST_DIAGNOSTIC_SHA256),{message:'RUNTIME_LINK_REJECTED'});
  const driver=join(await resolvePackagedResources(linked),'diagnostics','contest');
  const question={id:'code-contests-selected/junction-regression',datasetId:'code-contests-selected',track:'general',sourceId:'fixture',sourceHash:'fixture',
    prompt:[{role:'user',content:'fixture'}],grading:{cases:[{stdin:'21\n',expected:'42\n'}]}} as unknown as Question;
  const answer={text:'```python\nprint(int(input()) * 2)\n```',complete:true,truncated:false} as GeneratedAnswer;
  const grade=await gradeGeneral(question,answer,{code:createCodeRunner(runtimeRoot),rules:createRuleGrader(join(runtimeRoot,'rules')),signal:new AbortController().signal,
    contest:createContestDiagnosticRunner(runtimeRoot,driver,{policy:CONTEST_WALL_SAFETY_ID}),contestPolicy:CONTEST_WALL_SAFETY_ID});
  assert.equal(grade.kind,'scored',JSON.stringify(grade));
  assert.equal(grade.kind==='scored'&&grade.track==='general'&&grade.passed,true,JSON.stringify(grade));
}));

test('every local grader of the admitted light protocol accepts a junction-installed package',async()=>withTempRoot(async directory=>{
  const linked=await junction(directory),resources=await resolvePackagedResources(linked),runtime=join(resources,'runtime');
  const registry=await createProtocolRegistry(linked);
  const protocol=await registry.resolve(registry.list().find(d=>d.refs.generalId===generalId)!.refs);
  assert.equal(protocol.contestPolicy,CONTEST_WALL_SAFETY_ID);
  const signal=new AbortController().signal,canned:Record<string,string>={
    'code-contests-selected':'```python\nimport sys\nsys.stdin.read()\nprint(0)\n```',
    'ifeval':'alpha 你好','mmlu-pro-selected':'Final answer: A','olympiad-text-selected':'#### 1','longbench-v2-selected':'Final answer: A',
  };
  const graded=new Set<string>();
  for(const question of protocol.items){
    if(question.track!=='general'||graded.has(question.datasetId))continue;
    graded.add(question.datasetId);
    if(question.datasetId==='bfcl-v4-multi-turn-selected'){
      const dispatcher=await createToolDispatcher(resources,question);
      await dispatcher.initialize(signal);
      assert.equal(typeof (await dispatcher.grade((question.grading as {scenario:{question:unknown[]}}).scenario.question.map(()=>[]),signal)).passed,'boolean');
      continue;
    }
    const grade=await gradeGeneral(question,{text:canned[question.datasetId]!,complete:true,truncated:false} as GeneratedAnswer,{
      code:createCodeRunner(runtime),rules:createRuleGrader(join(runtime,'rules')),signal,
      contest:createContestDiagnosticRunner(runtime,join(resources,'diagnostics','contest'),{policy:protocol.contestPolicy}),contestPolicy:protocol.contestPolicy});
    assert.equal(grade.kind,'scored',question.datasetId+': '+JSON.stringify(grade));
  }
  assert.deepEqual([...graded].sort(),['bfcl-v4-multi-turn-selected','code-contests-selected','ifeval','longbench-v2-selected','mmlu-pro-selected','olympiad-text-selected']);
}));

test('a link inside a runtime tree stays rejected once the trusted root is canonical',async()=>withTempRoot(async directory=>{
  const copy=join(await realpath(directory),'contest');
  await cp(join(packageRoot,'resources','diagnostics','contest'),copy,{recursive:true});
  await verifyRuntime(copy,'contest',CONTEST_DIAGNOSTIC_SHA256);
  await mkdir(join(directory,'outside'));
  await symlink(join(directory,'outside'),join(copy,'linked'),'junction');
  await assert.rejects(verifyRuntime(copy,'contest',CONTEST_DIAGNOSTIC_SHA256),{message:'RUNTIME_LINK_REJECTED'});
}));

test('preparation reports an unusable packaged contest driver before any model request',async()=>withTempRoot(async directory=>{
  await selfcheckContestDriver(await resolvePackagedResources(await junction(directory)));
  const tampered=join(await realpath(directory),'package');
  await mkdir(join(tampered,'resources','diagnostics'),{recursive:true});
  await cp(join(packageRoot,'resources','diagnostics','contest'),join(tampered,'resources','diagnostics','contest'),{recursive:true});
  await writeFile(join(tampered,'resources','diagnostics','contest','runtime.json'),'{"kind":"contest","files":[]}');
  await assert.rejects(selfcheckContestDriver(join(tampered,'resources')),{message:'ENVIRONMENT_SELFCHECK_CONTEST_RUNTIME_MANIFEST_MISMATCH'});
}));
