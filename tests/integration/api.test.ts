import test from 'node:test';import assert from 'node:assert/strict';
import {registerHostChannel,type ChannelContext} from '../../src/host/channel.ts';
import {safeApiError} from '../../src/host/api.ts';
import type {FetchRoute} from '../../src/index.ts';
test('source-contract carrier fixture and DTO validation fence local data',async()=>{
  const routes:FetchRoute[]=[],ctx:ChannelContext={connection:{fetch:{register(route){routes.push(route);return async()=>{routes.splice(routes.indexOf(route),1);};}}}};let calls=0;
  const dispose=registerHostChannel(ctx,{async dispatch(action){calls++;return {action};},async dispose(){}});
  const route=routes.find(x=>x.methods.includes('POST'))!;
  // Mirrors the pinned official owner check. This fixture is not actual-host admission evidence.
  const carrier=(request:Request,kind:string)=>kind==='owner'?route.fetch(request):Promise.resolve(new Response('forbidden',{status:403}));
  const request=(body:string,origin?:string)=>new Request('http://localhost'+route.path,{method:'POST',headers:{'content-type':'application/json',...(origin?{origin}:{})},body});
  assert.equal((await carrier(request('{}'),'guest')).status,403);
  assert.equal((await carrier(request('{}','https://other.example'),'owner')).status,403);
  for(const body of ['{"schemaVersion":1,"requestId":"a","action":"execute","payload":{}}','{"schemaVersion":1,"requestId":"a","action":"report","payload":{"runId":"../../private"}}','{"schemaVersion":1,"requestId":"a","action":"commitCleanup","payload":{"path":"C:/private"}}','{"schemaVersion":1,"requestId":"a","action":"catalog","payload":{"__proto__":{"admin":true}}}']){
    const result=await carrier(request(body),'owner');assert.equal(result.status,400);assert.equal((await result.json()).ok,false);
  }
  assert.equal(calls,0);
  const result=await carrier(request('{"schemaVersion":1,"requestId":"a","action":"catalog","payload":{}}'),'owner');assert.equal(result.status,200);assert.equal((await result.json()).ok,true);assert.equal(calls,1);
  await dispose();assert.equal(routes.length,0);
});

test('generic host errors expose their bounded message and are logged without stacks',async()=>{
  const plain=safeApiError(Object.assign(new Error('history lock at D:/data/root Authorization: fixture-secret'),{stack:'secret-stack'}));
  assert.equal(plain.code,'OPERATION_FAILED');
  assert.match(plain.message,/history lock at D:\/data\/root/);
  assert.match(plain.message,/Authorization: \[已隐藏\]/);
  assert.doesNotMatch(plain.message,/fixture-secret|secret-stack/);
  const coded=safeApiError(Object.assign(new Error('disk full'),{code:'ENOSPC'}));
  assert.equal(coded.code,'ENOSPC');assert.match(coded.message,/disk full/);

  const routes:FetchRoute[]=[],logged:unknown[][]=[];
  const ctx:ChannelContext={connection:{fetch:{register(route){routes.push(route);return async()=>{};}}},logger:{error(...parts){logged.push(parts);}}};
  const dispose=registerHostChannel(ctx,{async dispatch(){throw Object.assign(new Error('plain startup failure Counter=1 Authorization: fixture-secret'),{stack:'secret-stack'});},async dispose(){}});
  const response=await routes[0]!.fetch(new Request('http://localhost'+routes[0]!.path,{method:'POST',headers:{'content-type':'application/json'},body:'{"schemaVersion":1,"requestId":"a","action":"catalog","payload":{}}'}));
  const body=await response.json() as {error:{message:string}};
  assert.equal(response.status,409);assert.match(body.error.message,/plain startup failure/);
  assert.deepEqual(logged,[['model-eval operation failed',body.error.message]]);
   assert.doesNotMatch(JSON.stringify(logged),/fixture-secret|secret-stack/);
  await dispose();
});
