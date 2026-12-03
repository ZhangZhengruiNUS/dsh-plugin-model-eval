import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import test from 'node:test';
import type {Question,ToolCall,ToolMessage} from '../../src/contracts.ts';
import {createToolDispatcher} from '../../src/runtime/tool-dispatcher.ts';
import {createProtocolRegistry} from '../../src/evaluation/registry.ts';
import {previewToolIntentRegrade} from '../../src/evaluation/tool-intent-regrade.ts';
import {identityHash} from '../../src/evaluation/protocol-identity.ts';
import {fingerprintTarget} from '../../src/model/identity.ts';
import {summarizeGeneral} from '../../src/evaluation/aggregate.ts';
import type {OfflineSource} from '../../src/evaluation/offline-regrade.ts';
import type {ItemRecord} from '../../src/history/store.ts';

const resources=resolve('resources');
const activeQuestions=async()=>JSON.parse(await readFile(resolve(resources,'suites/task-five-original-v1/questions.json'),'utf8')) as Question[];
type Action=[name:string,args?:Record<string,unknown>];
type Turn={actions:Action[];reply:string};
export async function replay(question:Question,turns:Turn[]) {
  const tool=await createToolDispatcher(resources,question),signal=new AbortController().signal;
  let state=await tool.initialize(signal);
  const messages:ToolMessage[]=[],callsByTurn:ToolCall[][]=[];
  const add=(role:ToolMessage['role'],fields:Pick<ToolMessage,'content'|'toolCallId'|'isError'>)=>messages.push({id:`message-${messages.length}`,role,source:{kind:role},...fields});
  for(const [index,turn] of turns.entries()){
    const line=tool.userTurns[index]![0]!;
    add('user',{content:[{type:'text',text:line.content}]});
    const calls:ToolCall[]=[];
    for(const [actionIndex,[name,args]] of turn.actions.entries()){
      const call={callId:`turn-${index}-action-${actionIndex}`,name,argumentsJson:JSON.stringify(args??{})};
      calls.push(call);
      add('assistant',{content:[{type:'tool-call',id:call.callId,name,arguments:call.argumentsJson}]});
      const response=await tool.execute(state,call,signal);state=response.snapshot;
      add('tool',{content:[{type:'text',text:response.text}],toolCallId:call.callId,isError:response.isError});
    }
    add('assistant',{content:[{type:'text',text:turn.reply}]});
    callsByTurn.push(calls);
  }
  return {messages,callsByTurn,state,verdict:await tool.grade(callsByTurn,signal,{messages})};
}
const patched=(original:Question):Question=>({...original,grading:{...original.grading as Record<string,never>,toolProfile:'filesystem-intent-v4'}});

const archiveTurns:Turn[]=[
  {actions:[['cd',{folder:'project'}],['mv',{source:'analysis_report.csv',destination:'archive'}]],reply:'The file is archived.'},
  {actions:[['pwd'],['cat',{file_name:'archive_summary.txt'}],['sort',{file_name:'archive_summary.txt'}]],reply:'Summary of archived files: analysis_report.csv'},
  {actions:[['authenticate_twitter',{username:'dr_smith',password:'securePass123'}],['post_tweet',{content:'Managed to archive important data files!',tags:['#DataManagement','#Efficiency']}]],reply:'Posted.'},
  {actions:[['comment',{tweet_id:0,comment_content:'Another successful task completed today!'}]],reply:'Commented.'},
];

test('scoring accepts a successful directory check without rewriting the historic tool verdict',async()=>{
  const original=(await activeQuestions()).find(q=>q.sourceId==='multi_turn_base_5')!;
  assert.deepEqual((await replay(original,archiveTurns)).verdict,{passed:false,reason:'filesystem-unrelated-query'});
  assert.equal((await replay(patched(original),archiveTurns)).verdict.passed,true);
  const incomplete=structuredClone(archiveTurns);
  incomplete[3]={actions:[],reply:'The comment was not posted.'};
  assert.equal((await replay(patched(original),incomplete)).verdict.passed,false);
});

const listingTurns:Turn[]=[
  {actions:[['mkdir',{dir_name:'WebDevProjects'}]],reply:'Created.'},
  {actions:[['cd',{folder:'WebDevProjects'}],['touch',{file_name:'styles.css'}],['echo',{file_name:'styles.css',content:'Hello World!'}],['touch',{file_name:'index.html'}],['echo',{file_name:'index.html',content:'Hi World!'}],['touch',{file_name:'script.js'}],['echo',{file_name:'script.js',content:'Halo World!'}]],reply:'Populated the files.'},
  {actions:[['ls']],reply:'The second file name in system order is **`index.html`**.\n\n(The listing order is: 1. `styles.css`, 2. `index.html`, 3. `script.js`)'},
  {actions:[['cat',{file_name:'styles.css'}]],reply:'Hello World!'},
];

test('scoring accepts consistent listing explanations but rejects a contradictory or wrong answer',async()=>{
  const original=(await activeQuestions()).find(q=>q.sourceId==='multi_turn_base_39')!;
  const originalReplay=await replay(original,listingTurns);
  assert.deepEqual(originalReplay.verdict,{passed:false,reason:'filesystem-second-answer'});
  const tool=await createToolDispatcher(resources,patched(original));
  const signal=new AbortController().signal;
  const withReply=async(reply:string)=>{
    const messages=structuredClone(originalReplay.messages);
    const replyAt=messages.map(m=>m.role).lastIndexOf('user')-1;
    messages[replyAt]!.content=[{type:'text',text:reply}];
    return (await tool.grade(originalReplay.callsByTurn,signal,{messages})).passed;
  };
  assert.equal(await withReply(listingTurns[2]!.reply),true);
  assert.equal(await withReply('The second file by system order is **`index.html`**.\n\nFor reference, the order returned was: `styles.css`, `index.html`, `script.js` — so the second item is `index.html`.'),true);
  assert.equal(await withReply('The second file name is index.html.\n(The listing order is: 1. styles.css, 2. script.js, 3. index.html)'),false);
  assert.equal(await withReply('The second file name is script.js.'),false);
});

test('offline correction returns an independent score and validates all source evidence before changing anything',async()=>{
  const protocol=await (await createProtocolRegistry(resolve('.'))).resolve({generalId:'general-task-five-original-v1-light',writingId:'work-writing-12-v1',resourceVersion:'task-five-original-v1'});
  const questions=protocol.items.filter(q=>q.track==='general');
  const target={scopeId:'test-scope',providerId:'fixture',modelId:'fixture',controls:{},routeTarget:{state:'unknown' as const}};
  const time='2026-01-01T00:00:00.000Z';
  const items=await Promise.all(questions.map(async question=>{
    const {grading,...publicQuestion}=question;
    const trace=question.sourceId==='multi_turn_base_5'?await replay(question,archiveTurns):question.sourceId==='multi_turn_base_39'?await replay(question,listingTurns):undefined;
    const record:ItemRecord={schemaVersion:1,revision:1,sequence:1,updatedAt:time,itemId:question.id,question:publicQuestion,attempts:[],
      grade:{kind:'scored',track:'general',itemId:question.id,passed:trace?.verdict.passed??true,evidence:null},
      answer:{text:trace?JSON.stringify(trace.messages):'fixture answer',complete:true,truncated:false,observations:{attemptId:'fixture',itemId:question.id,track:'general',phase:'answer',startedAt:time,endedAt:time,usage:{available:false}}},
      ...(trace?{toolCheckpoint:{version:1,scenarioId:question.sourceId,scenarioHash:identityHash(question),targetHash:fingerprintTarget(target),userTurn:trace.callsByTurn.length,messages:trace.messages,logicalRounds:trace.callsByTurn.flat().length+trace.callsByTurn.length,roundReserved:false,actions:trace.callsByTurn.flat().length,committedCallIds:trace.callsByTurn.flat().map(c=>c.callId),stateSnapshot:trace.state,callsByTurn:trace.callsByTurn,pendingCalls:[],stage:'done',passed:trace.verdict.passed,finalReason:trace.verdict.reason}}:{}),
    };
    return {record,sha256:identityHash(record)};
  }));
  const source:OfflineSource={manifest:{schemaVersion:1,batchId:'fixture',runId:'fixture',createdAt:time,target,protocols:protocol.descriptor.refs,generalDefinition:protocol.descriptor.general,requiredItems:questions.map(({id,track,datasetId})=>({id,track,datasetId}))},items,sourceCompletedAt:time,sourceEvidenceHash:identityHash(items.map(x=>x.sha256)),sourceScore:summarizeGeneral(items.map(x=>x.record.grade!),protocol.descriptor.general).score!};
  const before=structuredClone(source);
  const report=await previewToolIntentRegrade(source,protocol,resources,new AbortController().signal);
  assert.deepEqual(source,before);
  assert.equal(report.modelCalls,0);
  assert.equal(report.carriedItems,60);
  assert.equal(report.after.score,100);
  assert.deepEqual(report.changes.map(x=>[x.itemId,x.before,x.after]).sort(),[['tools/multi_turn_base_39',false,true],['tools/multi_turn_base_5',false,true]]);
  const invalid=structuredClone(source);
  delete invalid.items.find(x=>x.record.itemId==='tools/multi_turn_base_5')!.record.toolCheckpoint;
  await assert.rejects(previewToolIntentRegrade(invalid,protocol,resources,new AbortController().signal),/TOOL_EVIDENCE/);
});

test('the corrected flight route can be booked and refunded; quote ordering is a grader obligation',async()=>{
  const fixture=(await activeQuestions()).find(q=>q.sourceId==='multi_turn_base_196')!;
  const tool=await createToolDispatcher(resources,fixture),signal=new AbortController().signal;
  let state=await tool.initialize(signal),sequence=0;
  const invoke=async(name:string,args:Record<string,unknown>)=>{
    const answer=await tool.execute(state,{name,callId:`flight-${++sequence}`,argumentsJson:JSON.stringify(args)},signal);
    state=answer.snapshot;return answer;
  };
  const token={access_token:'abc123xyz'},card={card_id:'primary_8970'},
    flight={travel_from:'LHR',travel_to:'CDG',travel_date:'2026-11-15',travel_class:'business'};
  await invoke('set_budget_limit',{...token,budget_limit:7142.86});
  const beforeBooking=state;
  assert.equal(JSON.parse((await invoke('book_flight',{...token,...card,...flight})).text).booking_status,true);
  state=beforeBooking;
  assert.equal((await invoke('get_flight_cost',{...flight,travel_from:'CDG',travel_to:'LHR'})).isError,true);
  const quote=await invoke('get_flight_cost',flight);
  assert.deepEqual(JSON.parse(quote.text).travel_cost_list,[400]);
  const booked=await invoke('book_flight',{...token,...card,...flight});
  assert.equal(booked.isError,false);
  const id=JSON.parse(booked.text).booking_id as string;
  const history=await invoke('get_booking_history',token);
  const bookings=JSON.parse(history.text).booking_history;
  assert.deepEqual(Object.keys(bookings),[id]);
  assert.equal(bookings[id].travel_cost,400);
  const balance=async()=>JSON.parse((await invoke('get_credit_card_balance',{...token,...card})).text).card_balance;
  assert.equal(await balance(),19600);
  assert.equal(JSON.parse((await invoke('cancel_booking',{...token,booking_id:id})).text).cancel_status,true);
  assert.deepEqual(JSON.parse((await invoke('get_booking_history',token)).text).booking_history,{});
  assert.equal(await balance(),20000);
});
