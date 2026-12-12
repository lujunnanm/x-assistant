// 补丁版 pro/access.mjs —— 新增可选 onUpdate 回调，在每次状态更新时触发。
// 用途：把 prove 返回的操作令牌 token 存入会话、状态变化时触发完整性/心跳联动（见 runtime.mjs）。
// 5.0：授权结果缓存 15 分钟（原 20 秒），减少验卡后台请求量；吊销最多延迟 15 分钟生效。
// 6.6：区分「授权明确失效」和「暂时连不上」。
//   - 服务器明确答复未开通、已在别处绑定、到期、停用、作废 → 立即停止全部模块（同原版）。
//   - 连不上、超时、服务器临时出错 → 按上次通过的授权继续运行，每 3 分钟重试一次；
//     从第一次失败起连续 1 小时都没验证成功，才停止全部模块。
//   - 激活码本身的到期时间一到，宽限立即结束。
//   - 上次通过的结果和第一次失败的时间存进 memory（runtime 用 storage.local），
//     后台重启、浏览器重启都不会把宽限清零或重新计时。
export const LICENSE_CACHE_MS=15*60_000;
export const LICENSE_RETRY_MS=3*60_000;
export const LICENSE_GRACE_MS=60*60_000;
const whole=n=>Number.isSafeInteger(n)&&n>0;
export function createAccess({verify,now=Date.now,cacheMs=LICENSE_CACHE_MS,retryMs=LICENSE_RETRY_MS,graceMs=LICENSE_GRACE_MS,
 memory=null,onLocked=()=>{},onUpdate=()=>{},onNotice=()=>{}}){
 let entry=null,pending=null,request=Promise.resolve(),previous=null;
 let good=null,failingSince=null,restored=false;
 const quiet=fn=>{try{fn();}catch{/* 回调不得影响授权主流程 */}};
 function persist(){
  try{Promise.resolve(memory?.save(good?{expiresAt:good.expiresAt,failingSince}:null)).catch(()=>{});}catch{/* 存不进去只影响重启后的宽限 */}
 }
 async function restore(){
  if(restored)return;
  restored=true;
  let saved=null;
  try{saved=await memory?.load();}catch{saved=null;}
  if(!saved||!whole(saved.expiresAt))return;
  if(!good)good={status:'active',expiresAt:saved.expiresAt};
  if(failingSince===null&&whole(saved.failingSince)&&saved.failingSince<=now())failingSince=saved.failingSince;
 }
 function settle(value,ttl){
  entry={value,until:now()+ttl};
  if(value.status!=='active'&&previous!=='locked')quiet(()=>onLocked(value));
  previous=value.status==='active'?'active':'locked';
  quiet(()=>onUpdate(value));
  return value;
 }
 // 服务器的明确答复（含 activate）。
 function update(value){
  const since=failingSince;
  restored=true;failingSince=null;
  good=value.status==='active'?value:null;
  persist();
  if(since!==null&&value.status==='active')quiet(()=>onNotice({kind:'recovered',offlineMs:Math.max(0,now()-since)}));
  return settle(value,cacheMs);
 }
 // 没拿到答复：网络、超时、服务器临时出错、答复格式不对。
 async function failed(error){
  await restore();
  const t=now(),reason=error?.code||'LICENSE_NETWORK';
  const first=failingSince===null;
  if(first)failingSince=t;
  const until=good?Math.min(failingSince+graceMs,good.expiresAt):0;
  persist();
  if(until>t){
   if(first)quiet(()=>onNotice({kind:'offline',reason,graceUntil:until}));
   // 宽限期内仍按 active 返回，只是更快重试；不触发 onLocked。
   return settle({...good,offline:true,reason,failingSince,graceUntil:until},Math.min(retryMs,until-t));
  }
  if(good&&previous==='active')quiet(()=>onNotice({kind:'expired',reason,failingSince}));
  return settle({status:'unavailable',expiresAt:null,reason,...(good?{failingSince}:{})},retryMs);
 }
 // 缓存期内若操作令牌（拉提示词要用）快到期，也提前重新验证，避免 AI 报授权过期。
 // 宽限中的结果不看令牌，按 retryMs 节奏重试，避免每个操作都去请求服务器。
 const tokenOk=v=>!Number.isSafeInteger(v.tokenExp)||v.tokenExp>now()+60_000;
 const valid=()=>entry&&entry.until>now()&&(entry.value.status!=='active'||entry.value.expiresAt>now()&&(entry.value.offline===true||tokenOk(entry.value)));
 function status({fresh=false}={}){
  if(pending)return pending;
  if(!fresh&&valid())return Promise.resolve(entry.value);
  pending=request.then(()=>verify('status')).then(update,failed).finally(()=>{pending=null;});
  return pending;
 }
 function mutate(action,code){
  const earlier=pending;
  const operation=request.then(async()=>{
   if(earlier)await earlier; // finish the read that preceded this mutation
   try{return update(await verify(action,code));}catch(error){entry=null;throw error;}
  });
  request=operation.catch(()=>{});
  return operation;
 }
 async function requireActive(opts){
  const s=await status(opts);
  if(s.status!=='active'||s.expiresAt<=now())throw Object.assign(Error('请先完成浏览器授权'),{code:'PRO_LICENSE_REQUIRED'});
  return s;
 }
 return {status,mutate,requireActive};
}
