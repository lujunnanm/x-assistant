// DeepSeek HTTP 传输层：唯一接触 api.deepseek.com 和 API 密钥的地方。
import {createAIError} from '../ai-recovery.mjs';
import {AI_LAST_CALL_PREFIX,AI_MODELS_KEY,isModelId} from './config.mjs';

// Persistent credential, separate from exportable library state. Never log this value.
export const API_KEY_STORAGE='xAssistantDeepSeekKeyV1';
export const API_ORIGIN='https://api.deepseek.com';
const KEY_HINTS={401:'密钥认证失败，请更换有效密钥',402:'余额不足，请充值后再试',403:'访问被拒绝，请检查 API 权限'};

export async function readKey(storage=chrome.storage.local){
 const key=(await storage.get(API_KEY_STORAGE))[API_KEY_STORAGE];
 if(typeof key!=='string'||!key.trim())throw createAIError('missing_key');
 return key.trim();
}

// 思考期间每 20 秒调用一次扩展 API，避免 MV3 后台在等待响应时因空闲被回收。
function keepWorkerAlive(){
 const ping=()=>{try{globalThis.chrome?.runtime?.getPlatformInfo?.(()=>void globalThis.chrome.runtime.lastError);}catch{}};
 const timer=setInterval(ping,20000);
 return ()=>clearInterval(timer);
}

export function chatPayload({model,thinking,messages,maxTokens}){
 return {
  model,messages,stream:false,
  // 开启思考时不设 max_tokens，沿用 DeepSeek 思考模式的默认上限，避免思考内容挤占正文导致截断。
  ...(thinking!=='off'
   ?{thinking:{type:'enabled'},reasoning_effort:thinking}
   :{thinking:{type:'disabled'},max_tokens:maxTokens}),
  response_format:{type:'json_object'},
 };
}

// 返回原始 Response；网络错误统一成 AI 错误，主动取消原样抛出。
// keepAlive 在读完响应体之后由调用方通过 done() 释放。
export async function postChat({key,body,thinking,signal,fetcher=fetch}){
 const done=thinking!=='off'?keepWorkerAlive():()=>{};
 try{
  const response=await fetcher(`${API_ORIGIN}/chat/completions`,{
   method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},signal,body});
  return {response,done};
 }catch{
  done();
  if(signal?.aborted&&signal.reason?.name==='AbortError')throw signal.reason;
  throw createAIError('network');
 }
}

// 最近一次调用的耗时和用量，给设置页看。每个任务单独一个键，并发写不会互相覆盖。
export async function recordCall(storage,plan,{ok,startedAt,usage,error}){
 try{
  await storage.set({[AI_LAST_CALL_PREFIX+plan.task]:{
   at:Date.now(),ms:Date.now()-startedAt,ok,model:plan.model,thinking:plan.thinking,
   ...(plan.fallbackFrom?{fallbackFrom:plan.fallbackFrom}:{}),
   ...(Number.isFinite(usage?.total_tokens)?{tokens:usage.total_tokens}:{}),
   ...(error?{error}:{}),
  }});
 }catch{} // 诊断记录失败不影响生成
}

async function keyedGet(path,key,fetcher){
 let response;
 try{response=await fetcher(API_ORIGIN+path,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});}
 catch{throw createAIError('network');}
 if(!response.ok){
  const error=createAIError('http',response.status);
  if(KEY_HINTS[response.status])error.message+=`：${KEY_HINTS[response.status]}`;
  throw error;
 }
 return response;
}

// 验证密钥，顺便返回账号可用的模型 ID（读不到列表时返回空数组）。
export async function verifyCredential(key,{fetcher=fetch}={}){
 if(typeof key!=='string'||!key.trim())throw createAIError('missing_key');
 const response=await keyedGet('/models',key.trim(),fetcher);
 try{const data=await response.json();return (data?.data||[]).map(row=>row?.id).filter(isModelId);}
 catch{return [];}
}

export const saveModelList=(storage,ids)=>ids.length?storage.set({[AI_MODELS_KEY]:ids}):Promise.resolve();

// 设置页的「测试」按钮：用选中的模型和思考模式发一个极小的请求。
export async function probeModel(plan,{storage=chrome.storage.local,fetcher=fetch}={}){
 const key=await readKey(storage),startedAt=Date.now();
 const body=JSON.stringify(chatPayload({...plan,maxTokens:50,messages:[
  {role:'system',content:'只返回 JSON：{"ok":true}'},{role:'user',content:'ping'}]}));
 const {response,done}=await postChat({key,body,thinking:plan.thinking,signal:AbortSignal.timeout(90000),fetcher});
 try{
  if(!response.ok){
   const error=createAIError('http',response.status);
   if(KEY_HINTS[response.status])error.message+=`：${KEY_HINTS[response.status]}`;
   await recordCall(storage,plan,{ok:false,startedAt,error:error.message});
   throw error;
  }
  const data=await response.json();
  await recordCall(storage,plan,{ok:true,startedAt,usage:data.usage});
  return {ms:Date.now()-startedAt,tokens:data.usage?.total_tokens};
 }finally{done();}
}
