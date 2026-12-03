import test from 'node:test';
import assert from 'node:assert/strict';
import {captureUpstreamDiagnostic} from '../../src/host/upstream-error.ts';
import {timeoutFailure} from '../../src/jobs/timeout-policy.ts';

test('preserves HTTP evidence and nested transport messages without credentials',()=>{
  const cause=Object.assign(Error('Connect Timeout Error (attempted address: private.example:443)'),{code:'UND_ERR_CONNECT_TIMEOUT'});
  const error=Object.assign(Error('fetch failed at https://private.example/?token=fixture-secret',{cause}),{
    status:504,headers:new Headers({'x-tt-logid':'0123456789abcdef0123456789abcdef','set-cookie':'session=fixture-secret'})
  });
  const upstream=captureUpstreamDiagnostic(error);
  assert.deepEqual(upstream,{codes:['UND_ERR_CONNECT_TIMEOUT'],httpStatus:504,requestId:'0123456789abcdef0123456789abcdef',
    detail:'fetch failed at https://private.example/?token=[已隐藏]\nConnect Timeout Error (attempted address: private.example:443)',detailFiltered:true});
  const reclassified=timeoutFailure({policy:'output-idle-v1',phase:'answer',observation:{timing:{firstOutputMs:42}},upstream});
  assert.equal(reclassified.code,'OBSERVED_OUTPUT_TIMEOUT');
  assert.equal(reclassified.retryable,false);
  assert.deepEqual(reclassified.upstream,upstream);
});

test('keeps the actual gateway message, including previously unrecognized transport text',()=>{
  for(const detail of ['Connection error.','terminated','HTTP2 request did not get a response','网关拒绝了本轮流式请求']){
    assert.deepEqual(captureUpstreamDiagnostic({code:'TRANSPORT',message:detail}),{codes:['TRANSPORT'],detail});
  }
  const message='502: {"ResponseMetadata":{"RequestId":"01234567-0123-0123-0123-0123456789ab","Error":{"Code":"BadGateway","Message":"Bad gateway from https://private.example/credential?api_key=fixture-secret"}}}';
  assert.deepEqual(captureUpstreamDiagnostic({code:'SERVER',message}),{codes:['SERVER','BadGateway'],httpStatus:502,statusFromMessage:true,
    requestId:'01234567-0123-0123-0123-0123456789ab',detail:'Bad gateway from https://private.example/credential?api_key=[已隐藏]',detailFiltered:true});
  assert.deepEqual(captureUpstreamDiagnostic('Error 502 Bad Gateway (request ID: req_fixture_example_123)'),{
    httpStatus:502,statusFromMessage:true,requestId:'req_fixture_example_123',detail:'Error 502 Bad Gateway (request ID: req_fixture_example_123)'
  });
  assert.equal(captureUpstreamDiagnostic('502 {"error":{"code":"BadGateway"}} (request ID: req_fixture_example_123)')?.requestId,
    'req_fixture_example_123');
  const echo='400 Invalid request. request body: prompt: Request ID: req_PRIVATE_PAYLOAD_12345678';
  assert.equal(captureUpstreamDiagnostic(echo)?.requestId,undefined);
});

test('known finish reasons are still extracted without treating general prose as control data',()=>{
  assert.deepEqual(captureUpstreamDiagnostic({code:'PI_AI_ERROR',message:'Provider finish_reason: content_filter'}),{
    codes:['PI_AI_ERROR'],finishReason:'content_filter',detail:'Provider finish_reason: content_filter'});
  assert.equal(captureUpstreamDiagnostic({message:'Provider finish_reason: network_error'})?.finishReason,'network_error');
  assert.equal(captureUpstreamDiagnostic({error:{finish_reason:'network_error'}})?.finishReason,'network_error');
  for(const message of ['Request prompt: Provider finish_reason: content_filter',
    'Provider finish_reason: network_error\nAuthorization: fixture-secret','Provider finish_reason: fixture-other']){
    const diagnosis=captureUpstreamDiagnostic({code:'PI_AI_ERROR',message});
    assert.equal(diagnosis?.finishReason,undefined);
    assert.ok(diagnosis?.detail);
    assert.doesNotMatch(diagnosis.detail,/fixture-secret/);
  }
});

test('never dumps stacks, headers, unknown fields or accessors; keeps bounded diagnostic text',()=>{
  const input={code:'UND_ERR_SECRET_CREDENTIAL',type:'UnknownClientSecret',requestId:'sk-fake-private-key',id:'req_unrelated_id_123',
    message:'gateway route failed (Bearer fixture-secret)\nCookie: private-session\ncheck https://u:url-password@private.example/v1?access_token=param-secret',
    stack:'fixture-private-stack',headers:{authorization:'private-authorization'},cause:{} as unknown};
  input.cause=input;
  Object.defineProperty(input,'status',{get(){assert.fail('read untrusted getter');}});
  const diagnostic=captureUpstreamDiagnostic(input);
  assert.match(diagnostic!.detail!,/gateway route failed/);
  assert.doesNotMatch(JSON.stringify(diagnostic),/fixture-secret|private-session|private-stack|private-authorization|url-password|param-secret|sk-fake-private-key/);
  assert.equal(diagnostic?.detailFiltered,true);
  const bounded=captureUpstreamDiagnostic({status:502,message:'gateway failed: '+'x'.repeat(17_000)});
  assert.equal(bounded?.httpStatus,502);
  assert.equal(bounded?.detail?.length,4096);
  assert.equal(bounded?.detailFiltered,true);
  assert.equal(captureUpstreamDiagnostic(undefined),undefined);
});
