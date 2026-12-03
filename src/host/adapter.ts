import { randomUUID } from 'node:crypto';
import type { GeneratedAnswer, GenerationInput, HostAdapter, JsonValue, ModelChoice, ModelReasoningOptions, ParamValue, TargetSnapshot, TechnicalError } from '../contracts.ts';
import { fingerprintTarget } from '../model/identity.ts';
import {nativeToolTurn} from './tool-turn.ts';
import {captureUpstreamDiagnostic,configFailureCodes,diagnosticBlocksRetry,hasInferredOverload,upstreamFailureCause} from './upstream-error.ts';
import {chunkHasModelOutput,chunkHasText,knownStreamFinishReason} from './stream-output.ts';

export interface DshCallConfig { provider:string;model:string;temperature?:number;maxTokens?:number;reasoningEffort?:string;stop?:string[] }
export interface DshGenerateOptions extends DshCallConfig {
  messages:({role:'user';content:{type:'text';text:string}[]}|import('../contracts.ts').ToolMessage)[];system?:string;signal:AbortSignal;purpose?:string;tools?:readonly import('../contracts.ts').NativeTool[];
}
interface Failure {code?:string;status?:number;providerRetryAfterMs?:number;message?:string;requestId?:string}
export type DshChunk = {type:'text-delta';index:number;text:string}
  | {type:'block-end';index:number;block:{type:string;text?:string}}
  | {type:'usage';usage:{inputTokens:number;outputTokens:number;reasoningTokens?:number;cacheReadTokens?:number;cacheWriteTokens?:number;totalTokens?:number}}
  | {type:'finish';reason:{kind:string;failure?:Failure}}
  | {type:'tool-call-delta';index:number;id?:string;name?:string;argumentsDelta?:string}
  | {type:'block-start'|'reasoning-delta';index:number};
interface ProviderDirectory {provider:string;settingsNs:string;settingsPath:readonly string[];defaultBaseURL?:string;baseURLEnv?:readonly string[]}
type DshCallControls=Omit<DshCallConfig,'provider'|'model'>;
type ConfigureCall=(controls:Readonly<DshCallControls>,model:Readonly<{reasoning?:ModelReasoningOptions}>)=>DshCallControls;
export interface AdapterContext {
  scopeId:string;
  settings:{describe(options:{redactSecrets:true}):{ns:string;revision:number;value:unknown}[]};
  llm:{listProviders():{id:string;name?:string}[];listModels(provider:string):Promise<{id:string;name?:string}[]>;
    listConfigurableProviders():ProviderDirectory[];
    prepareCall(config:DshCallConfig,signal?:AbortSignal,configure?:ConfigureCall):Promise<{config:DshCallConfig;stream(options:DshGenerateOptions):AsyncIterable<DshChunk>}>};
  subscribeChanges?(callback:()=>void):()=>void;
  effect?(install:()=>()=>void,label?:string):unknown;
}
const FIELDS=['temperature','maxTokens','reasoningEffort','stop'] as const;
type Field=typeof FIELDS[number];
function fault(code:string,message=code):never {throw Object.assign(new Error(message),{code});}
const paramKey=(value:ParamValue|undefined)=>JSON.stringify(value?.state==='known'?['known',value.value]:[value?.state]);
function verifyTarget(saved:TargetSnapshot,current:TargetSnapshot):void {
  if(fingerprintTarget(saved)===fingerprintTarget(current)){
    if(saved.routeTarget.state==='known')return;
    const prior=saved.origin,next=current.origin;
    if(prior&&next&&prior.adapterInstance===next.adapterInstance&&prior.adapterEpoch===next.adapterEpoch&&
      prior.settingsNs===next.settingsNs&&prior.settingsRevision===next.settingsRevision)return;
    fault('TARGET_CHANGED','无法确认当前模型仍使用本轮原来的服务地址，未发出请求。请另建评测。');
  }
  const fields=[...(saved.scopeId!==current.scopeId?['宿主配置来源']:[]),
    ...(saved.providerId!==current.providerId||saved.modelId!==current.modelId?['供应商或模型']:[]),
    ...(paramKey(saved.routeTarget)!==paramKey(current.routeTarget)?['服务地址']:[]),
    ...FIELDS.filter(field=>paramKey(saved.controls[field])!==paramKey(current.controls[field]))];
  fault('TARGET_CHANGED',`本轮保存的模型配置与当前配置不一致${fields.length?'：'+fields.join('、'):''}。恢复原配置后可继续；如要使用新配置，请另建评测。`);
}
function assign(config:DshCallConfig,field:Field,value:JsonValue):void {
  if (field==='temperature') {if (typeof value!=='number'||!Number.isFinite(value)||value<0)fault('INVALID_PARAMETER');config.temperature=value;}
  else if (field==='maxTokens') {if (typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)fault('INVALID_PARAMETER');config.maxTokens=value;}
  else if (field==='reasoningEffort') {if (typeof value!=='string'||!value)fault('INVALID_PARAMETER');config.reasoningEffort=value;}
  else {if (!Array.isArray(value)||!value.every(x=>typeof x==='string'&&x.length>0))fault('INVALID_PARAMETER');config.stop=value as string[];}
}
function safeFailure(failure:Failure|undefined,phase:'answer'|'judge',sawOutput=false):TechnicalError {
  const allowed=new Set([...configFailureCodes,'NETWORK_ERROR','TIMEOUT','LLM_STREAM_IDLE_TIMEOUT','RATE_LIMIT','RATE_LIMITED','OVERLOADED','SERVICE_UNAVAILABLE','AUTHENTICATION_ERROR','AUTHENTICATION_FAILED','PERMISSION_DENIED','INVALID_REQUEST','MODEL_NOT_FOUND','ABORTED','INCOMPLETE_STREAM']);
  const status=failure?.status, retryAfterMs=failure?.providerRetryAfterMs;
  const providerCode=failure?.code;
  if(providerCode==='TARGET_CHANGED')return {code:'TARGET_CHANGED',phase:'config',retryable:false,
    message:'模型配置不一致，未发出请求。',upstream:captureUpstreamDiagnostic(failure)!};
  const code=status===403?'PERMISSION_DENIED':status===401||providerCode==='AUTH'?'AUTHENTICATION_ERROR':
    providerCode&&allowed.has(providerCode)?providerCode:'UPSTREAM_ERROR';
  const authenticationError=['AUTHENTICATION_ERROR','AUTHENTICATION_FAILED','PERMISSION_DENIED'].includes(code);
  const upstream=captureUpstreamDiagnostic(failure);
  const upstreamCause=upstreamFailureCause(code,providerCode,status,upstream);
  const retryableOverload=code==='UPSTREAM_ERROR'&&hasInferredOverload(status,upstream);
  const retryableStatus=status===429||(typeof status==='number'&&status>=500&&status<=599);
  const effectiveStatus=status??upstream?.httpStatus;
  const retryableTransport=providerCode==='TRANSPORT'&&code==='UPSTREAM_ERROR'&&!sawOutput&&
    (effectiveStatus===undefined||Number.isInteger(effectiveStatus)&&effectiveStatus>=500&&effectiveStatus<=599)&&!diagnosticBlocksRetry(upstream);
  const retryableCode=['NETWORK_ERROR','TIMEOUT','LLM_STREAM_IDLE_TIMEOUT','RATE_LIMIT','RATE_LIMITED','OVERLOADED','SERVICE_UNAVAILABLE','INCOMPLETE_STREAM'].includes(code);
  return {code,phase:configFailureCodes.has(code)?'config':phase,
    retryable:!configFailureCodes.has(code)&&(upstreamCause==='transport'?retryableTransport:retryableCode||retryableStatus||retryableOverload),
    message:authenticationError?'模型接口拒绝访问。请在 DSH 中检查模型凭据或访问权限，恢复后继续本轮。':
      ['CONTEXT_LENGTH_EXCEEDED','CONTEXT_WINDOW_EXCEEDED'].includes(code)?'模型上下文容量不足，无法同时容纳题目与当前最大输出设置。请核对供应商限制和本轮配置。':configFailureCodes.has(code)?'模型接口不支持当前配置或凭据不可用，请核对本轮设置。':code==='ABORTED'?'调用已中断。':'模型接口未完成本次回答。',
    ...(upstream?{upstream}:{}),
    ...(upstreamCause?{upstreamCause}:{}),
    ...(typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?{status}:{}),
    ...(typeof retryAfterMs==='number'&&Number.isFinite(retryAfterMs)&&retryAfterMs>=0?{retryAfterMs:Math.min(retryAfterMs,60_000)}:{})};
}

/** Source-observed DSH prepared-call adapter. It owns NO retry or fallback. */
export function createHostAdapter(ctx:AdapterContext):HostAdapter {
  const instance=randomUUID();let epoch=0,known=new Set<string>();
  if (ctx.subscribeChanges&&ctx.effect)ctx.effect(()=>ctx.subscribeChanges!(()=>{epoch++;known.clear();}),'model-eval: adapter changes');
  const key=(provider:string,model:string)=>JSON.stringify([provider,model]);
  async function catalog():Promise<ModelChoice[]> {
    const providers=ctx.llm.listProviders();
    const results=await Promise.allSettled(providers.map(async provider=>(await ctx.llm.listModels(provider.id)).map(model=>({
      scopeId:ctx.scopeId,providerId:provider.id,modelId:model.id,displayName:model.name??model.id,
      capabilities:{temperature:true,maxTokens:true,reasoningEffort:true,stop:true},
    }))));
    const choices=results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
    known=new Set(choices.map(x=>key(x.providerId,x.modelId)));return choices;
  }
  function route(provider:string):{target:ParamValue;ns?:string;revision?:number} {
    const entry=ctx.llm.listConfigurableProviders().find(x=>x.provider===provider);
    if (!entry)return {target:{state:'unknown'}};
    const descriptor=ctx.settings.describe({redactSecrets:true}).find(x=>x.ns===entry.settingsNs);
    let value:unknown=descriptor?.value;
    for (const part of entry.settingsPath)value=value&&typeof value==='object'&&Object.hasOwn(value,part)?(value as Record<string,unknown>)[part]:undefined;
    const configured=value&&typeof value==='object'?(value as Record<string,unknown>).baseURL:undefined;
    const endpoint=typeof configured==='string'&&configured?configured:entry.baseURLEnv?.length?undefined:entry.defaultBaseURL;
    let target:ParamValue={state:'unknown'};
    if (endpoint) {
      try {
        const url=new URL(endpoint);
        // Keep nonsecret service paths so same-host deployments never merge.
        // Query/userinfo may carry credentials; unresolved endpoints stay unknown.
        if (['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash)
          target={state:'known',value:url.href,source:typeof configured==='string'?'user':'adapter'};
      }catch { /* no raw endpoint is returned or logged */ }
    }
    return {target,ns:entry.settingsNs,...(descriptor?{revision:descriptor.revision}:{})};
  }
  async function prepare(choice:ModelChoice,overrides:Record<string,ParamValue>,signal?:AbortSignal,configure?:ConfigureCall) {
    if (!known.size)await catalog();
    if (choice.scopeId!==ctx.scopeId||!known.has(key(choice.providerId,choice.modelId)))fault('MODEL_NOT_CONFIGURED');
    const config:DshCallConfig={provider:choice.providerId,model:choice.modelId};
    for (const [field,param] of Object.entries(overrides)) {
      if (!FIELDS.includes(field as Field))fault('UNSUPPORTED_PARAMETER');
      if (param.state==='known')assign(config,field as Field,param.value);
      else if (param.state!=='unset')fault('UNKNOWN_PARAMETER_OVERRIDE');
    }
    const before=route(choice.providerId),capturedEpoch=epoch;
    const prepared=await ctx.llm.prepareCall(config,signal,configure);
    const after=route(choice.providerId);
    if (paramKey(before.target)!==paramKey(after.target)||before.ns!==after.ns||
      before.target.state!=='known'&&(capturedEpoch!==epoch||before.revision!==after.revision))
      fault('TARGET_CHANGED','准备调用时模型服务地址或配置来源发生变化，请重试。');
    const controls:Record<string,ParamValue>={};
    for (const field of FIELDS) {
      const value=prepared.config[field];
      controls[field]=value===undefined?{state:'unset'}:{state:'known',value,source:overrides[field]?.state==='known'?'override':'adapter'};
    }
    const target:TargetSnapshot={scopeId:ctx.scopeId,providerId:choice.providerId,modelId:choice.modelId,routeTarget:after.target,controls,
      origin:{adapterInstance:instance,adapterEpoch:epoch,...(after.ns?{settingsNs:after.ns}:{}),...(after.revision!==undefined?{settingsRevision:after.revision}:{})}};
    fingerprintTarget(target);
    return {prepared,target};
  }
  async function prepareSaved(saved:TargetSnapshot,signal:AbortSignal){
    if(saved.scopeId!==ctx.scopeId)fault('TARGET_CHANGED','本轮保存的宿主配置来源与当前宿主不同。请回到原宿主继续，或另建评测。');
    const choice:ModelChoice={scopeId:saved.scopeId,providerId:saved.providerId,modelId:saved.modelId,displayName:saved.modelId,capabilities:{}};
    const current=await prepare(choice,saved.controls,signal);
    if(saved.deployment)current.target.deployment=structuredClone(saved.deployment);
    // Settings events invalidate discovery, not saved runs. DSH pins each prepared
    // stream to its resolved adapter generation; compare the actual request instead.
    verifyTarget(saved,current.target);
    return current.prepared;
  }
  const generateTurn=nativeToolTurn(async input=>{
    const prepared=await prepareSaved(input.target,input.signal);
    return {config:prepared.config,stream:options=>prepared.stream(options)};
  },(error,sawOutput)=>safeFailure(error as Failure,'answer',sawOutput));
  return {catalog,generateTurn,async snapshot(choice,overrides){return (await prepare(choice,overrides)).target;},
    async snapshotWithOptions(choice,overrides){
      let reasoning:ModelReasoningOptions|undefined;
      // Read the same adapter generation that resolves defaults and validates overrides.
      const {target}=await prepare(choice,overrides,undefined,(controls,model)=>{
        if(model.reasoning?.efforts.length){
          const {efforts,defaultEffort}=model.reasoning;
          reasoning={efforts:efforts.map(({id,name})=>({id,name})),...(defaultEffort===undefined?{}:{defaultEffort})};
        }
        return controls;
      });
      return {target,...(reasoning?{reasoning}:{})};
    },
    async generateOnce(input:GenerationInput):Promise<GeneratedAnswer> {
      const invocationStarted=performance.now();
      const prepared=await prepareSaved(input.target,input.signal);
      const system=input.messages.filter(x=>x.role==='system').map(x=>x.content).join('\n\n');
      if (input.messages.some(x=>x.role==='assistant'))fault('UNSUPPORTED_PROMPT_ROLE');
      const messages=input.messages.filter(x=>x.role==='user').map(x=>({role:'user' as const,content:[{type:'text' as const,text:x.content}]}));
      const observations:GeneratedAnswer['observations']={...input.context,startedAt:new Date().toISOString(),endedAt:'',usage:{available:false}};
      const streamStarted=performance.now();const timing:NonNullable<GeneratedAnswer['observations']['timing']>={prepareMs:streamStarted-invocationStarted,streamMs:0,totalMs:0,sawReasoning:false,outputTokenScope:'unknown'};observations.timing=timing;
      const blocks=new Map<number,string>();let complete=false,truncated=false,sawOutput=false,error:TechnicalError|undefined;
      try {
        observations.textReceived=false;
        for await (const chunk of prepared.stream({...prepared.config,messages,...(system?{system}:{}),signal:input.signal,purpose:'model-evaluation'})) {
          sawOutput||=chunkHasModelOutput(chunk);
          const hasText=chunkHasText(chunk);
          if(hasText)observations.textReceived=true;
          if(chunk.type==='reasoning-delta'||hasText)input.onActivity?.();
          if((chunk.type==='text-delta'&&chunk.text)||chunk.type==='reasoning-delta'){const elapsed=performance.now()-streamStarted;timing.firstOutputMs??=elapsed;timing.lastOutputMs=elapsed;if(chunk.type==='reasoning-delta')timing.sawReasoning=true;else timing.firstTextMs??=elapsed;}
          if (chunk.type==='text-delta') {if (chunk.text&&!observations.firstContentAt)observations.firstContentAt=new Date().toISOString();blocks.set(chunk.index,(blocks.get(chunk.index)??'')+chunk.text);}
          else if (chunk.type==='block-end'&&chunk.block.type==='text'&&typeof chunk.block.text==='string')blocks.set(chunk.index,chunk.block.text);
          else if (chunk.type==='usage') {
            const usage:GeneratedAnswer['observations']['usage']={available:true};
            for (const field of ['inputTokens','outputTokens','reasoningTokens','cacheReadTokens','cacheWriteTokens','totalTokens'] as const) {
              const value=chunk.usage[field];if (typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)usage[field]=value;
            }
            if (usage.inputTokens===undefined&&usage.outputTokens===undefined)usage.available=false;
            observations.usage=usage;
          }else if (chunk.type==='finish') {
            const finishReason=knownStreamFinishReason(chunk.reason.kind);
            if(finishReason)observations.streamFinishReason=finishReason;
            complete=['stop','max-tokens','tool-calls'].includes(chunk.reason.kind);truncated=chunk.reason.kind==='max-tokens';
            if (!complete)error=safeFailure(chunk.reason.failure,input.context.phase,sawOutput);
            break;
          }
        }
      }catch (thrown) {error=safeFailure(thrown as Failure,input.context.phase,sawOutput);}
      timing.streamMs=performance.now()-streamStarted;timing.totalMs=performance.now()-invocationStarted;
      observations.endedAt=new Date().toISOString();
      const upstream=error?.upstream;
      if (input.signal.aborted) {complete=false;error=safeFailure({code:'ABORTED'},input.context.phase);}
      if (!complete&&!error)error=safeFailure({code:'INCOMPLETE_STREAM'},input.context.phase);
      if(error&&upstream)error={...error,upstream};
      return {text:[...blocks.values()].join(''),complete,truncated,observations,...(error?{error}:{})};
    }};
}
