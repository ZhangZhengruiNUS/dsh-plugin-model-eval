/** A read-only preview of the two deterministic tool corrections. It never publishes a run. */
import type {GradeResult,Question} from '../contracts.ts';
import {validToolCheckpoint} from '../host/tool-checkpoint.ts';
import {fingerprintTarget} from '../model/identity.ts';
import {createToolDispatcher} from '../runtime/tool-dispatcher.ts';
import {TOOL_INTENT_SHA256} from '../runtime/tool-intent-pin.ts';
import {summarizeGeneral} from './aggregate.ts';
import type {OfflineSource} from './offline-regrade.ts';
import {identityHash,protocolKey} from './protocol-identity.ts';
import type {ResolvedProtocolSet} from './tier-contracts.ts';

const sources=new Map([
  ['general-task-five-original-v1-light',{resource:'task-five-original-v1',tier:'light',count:62}],
  ['general-task-five-original-v1-deep-r2',{resource:'task-five-original-v1-deep-r2',tier:'deep',count:348}],
]);
const oldProfiles=new Map([
  ['tools/multi_turn_base_39','filesystem-answer-list-v3'],
  ['tools/multi_turn_base_5','filesystem-evidence-v2'],
]);
const digest=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=(message:string):never=>{throw Error('TOOL_INTENT_'+message);};

export async function previewToolIntentRegrade(source:OfflineSource,protocol:ResolvedProtocolSet,resourcesRoot:string,signal:AbortSignal){
  signal.throwIfAborted();
  const {manifest}=source,{general,refs}=protocol.descriptor;
  const scope=sources.get(refs.generalId);
  const questions=protocol.items.filter(q=>q.track==='general');
  const required=questions.map(({id,track,datasetId})=>({id,track,datasetId}));
  const byId=new Map(source.items.map(row=>[row.record.itemId,row]));
  if(!scope||scope.resource!==refs.resourceVersion||scope.tier!==general.tier||protocolKey(refs)!==protocolKey({generalId:protocol.generalId,resourceVersion:protocol.resourceVersion,writingId:protocol.writingId})||
    protocolKey(manifest.protocols)!==protocolKey(refs)||manifest.regradeOrigin||manifest.reuseOrigin||
    identityHash(manifest.generalDefinition??null)!==identityHash(general)||questions.length!==scope.count||required.length!==source.items.length||byId.size!==required.length||
    identityHash(required)!==identityHash(manifest.requiredItems.filter(x=>x.track==='general'))||!digest(source.sourceEvidenceHash)||!Number.isFinite(Date.parse(source.sourceCompletedAt)))fail('SOURCE_SCOPE');
  const targetHash=fingerprintTarget(manifest.target);
  const originals:GradeResult[]=[],affected: {question:Question; checkpoint:NonNullable<OfflineSource['items'][number]['record']['toolCheckpoint']>; before:boolean}[]=[];
  for(const question of questions){
    const input=byId.get(question.id),record=input?.record,grade=record?.grade;
    const {grading,...publicQuestion}=question;
    if(!input||!digest(input.sha256)||!record||record.schemaVersion!==1||!record.answer?.complete||record.answer.error||
      record.answer.observations?.itemId!==question.id||!record.question||identityHash(record.question)!==identityHash(publicQuestion)||
      grade?.kind!=='scored'||grade.track!=='general'||grade.itemId!==question.id||typeof grade.passed!=='boolean')return fail('SOURCE_ITEM');
    originals.push(grade);
    const expected=oldProfiles.get(question.id);
    if(!expected)continue;
    const raw=grading as {toolProfile?:string;scenario?:{question?:unknown[]}};
    const checkpoint=record.toolCheckpoint,turns=raw.scenario?.question;
    if(raw.toolProfile!==expected||record.answer.truncated||!turns||!validToolCheckpoint(checkpoint,question.sourceId,turns.length)||checkpoint.stage!=='done'||checkpoint.userTurn!==turns.length||
      checkpoint.pendingCalls.length||checkpoint.scenarioHash!==identityHash(question)||checkpoint.targetHash!==targetHash||checkpoint.passed!==grade.passed)return fail('TOOL_EVIDENCE');
    affected.push({question:{...question,grading:{...(grading as Record<string,never>),toolProfile:'filesystem-intent-v4'}},checkpoint,before:grade.passed});
  }
  const before=summarizeGeneral(originals,general);
  if(affected.length!==oldProfiles.size||before.score!==source.sourceScore)return fail('SOURCE_SCORE');
  const revised=new Map<string,GradeResult>();
  const verdicts=[];
  for(const {question,checkpoint,before:old} of affected){
    signal.throwIfAborted();
    const tool=await createToolDispatcher(resourcesRoot,question);
    const verdict=await tool.grade(checkpoint.callsByTurn,signal,{messages:checkpoint.messages});
    revised.set(question.id,{kind:'scored',track:'general',itemId:question.id,passed:verdict.passed,evidence:{metric:'filesystem-intent-v4',reason:verdict.reason}});
    verdicts.push({itemId:question.id,before:old,after:verdict.passed,reason:verdict.reason});
  }
  const after=summarizeGeneral(originals.map(grade=>revised.get(grade.itemId)??grade),general);
  return {schema:'tool-intent-regrade-preview-v1' as const,sourceProtocols:structuredClone(refs),sourceRunId:manifest.runId,sourceEvidenceHash:source.sourceEvidenceHash,
    rulesHash:identityHash({worker:TOOL_INTENT_SHA256,definition:general.definitionHash,profiles:affected.map(x=>identityHash(x.question))}),
    modelCalls:0 as const,carriedItems:originals.length-affected.length,before,after,verdicts,changes:verdicts.filter(x=>x.before!==x.after)};
}
