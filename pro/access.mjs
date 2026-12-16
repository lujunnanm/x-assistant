// 会员核验。服务器的明确答复说了算；连不上服务器不算答复。
// · 核验成功后 3 小时内不再联网（不超过到期时间），后台服务重启也沿用这次结果。
// · 连不上时照常按会员放行，后台每 3 分钟重试，不提示、不停模块。从最后一次
//   核验成功起最多 72 小时，且不超过到期时间；超过后才停下自动模块。
// · 服务器明确答复到期、退款、停用、绑定在别的浏览器时，立即锁定。
// · 本机时间比记录过的最晚时间早 10 分钟以上，视为被调早：不用离线宽限，必须联网核验。
export const LICENSE_RECHECK_MS=3*60*60_000;
export const LICENSE_CACHE_MS=15*60_000;
export const LICENSE_RETRY_MS=3*60_000;
export const LICENSE_OFFLINE_MS=72*60*60_000;
export const LICENSE_NOTICE_MS=60*60_000;
export const CLOCK_SLACK_MS=10*60_000;
const CLOCK_SAVE_MS=5*60_000;
const whole=n=>Number.isSafeInteger(n)&&n>0;

// 能否按这个状态放行会员功能（不联网）。
export function licenseUsable(s,t=Date.now()){
 return s?.status==='active'&&s.refunded!==true&&whole(s.expiresAt)&&s.expiresAt>t&&(s.offline!==true||whole(s.leaseUntil)&&s.leaseUntil>t);
}

export function createAccess({verify,now=Date.now,recheckMs=LICENSE_RECHECK_MS,cacheMs=LICENSE_CACHE_MS,retryMs=LICENSE_RETRY_MS,
 offlineMs=LICENSE_OFFLINE_MS,noticeMs=LICENSE_NOTICE_MS,memory=null,clock=null,hasToken=async()=>true,
 onLocked=()=>{},onUpdate=()=>{},onNotice=()=>{}}){
 let entry=null,pending=null,request=Promise.resolve(),previous=null,restoring=null,settled=false;
 // good：服务器最后一次确认的有效会员（不含令牌）；checkedAt：那次确认的本机时间。
 let good=null,checkedAt=0,failingSince=null,noticed=false,seenAt=0,savedSeen=0;
 const quiet=fn=>{try{fn();}catch{/* 回调不得影响授权主流程 */}};
 const swallow=fn=>{try{Promise.resolve(fn()).catch(()=>{});}catch{/* 存不进去只影响重启后的宽限 */}};
 const persist=()=>swallow(()=>memory?.save(good?{...good,checkedAt,failingSince}:null));
 function observe(){
  const t=now();
  if(t>seenAt){seenAt=t;if(t-savedSeen>=CLOCK_SAVE_MS){savedSeen=t;swallow(()=>clock?.save(t));}}
  return t;
 }
 const rolledBack=t=>seenAt>0&&t<seenAt-CLOCK_SLACK_MS||checkedAt>0&&t<checkedAt-CLOCK_SLACK_MS;
 const leaseEnd=()=>good?Math.min(good.expiresAt,checkedAt+offlineMs):0;
 const usable=t=>!!good&&!rolledBack(t)&&t<leaseEnd();
 const current=()=>{
  const value={...good,leaseUntil:leaseEnd()};
  return failingSince===null?value:{...value,offline:true,failingSince};
 };
 const entryOk=t=>!!entry&&entry.until>t&&(entry.value.status!=='active'||licenseUsable(entry.value,t)&&!rolledBack(t));
 function restore(){
  return restoring??=(async()=>{
   let saved=null,seen=0;
   try{saved=await memory?.load();}catch{saved=null;}
   try{seen=await clock?.load();}catch{seen=0;}
   if(settled)return; // 已有服务器答复，以答复为准
   if(whole(seen)&&seen>seenAt)seenAt=savedSeen=seen;
   if(!saved||!whole(saved.expiresAt))return;
   const since=whole(saved.failingSince)?saved.failingSince:null;
   const {checkedAt:at,failingSince:_,token:__,tokenExp:___,...state}=saved;
   good={...state,status:'active',expiresAt:saved.expiresAt};
   // 8.0.1 的记录没有核验时间：断网中按断网开始算，否则按现在算。
   checkedAt=whole(at)?at:since??now();
   failingSince=since;
  })();
 }
 function settle(value,ttl){
  entry={value,until:now()+Math.max(0,ttl)};
  if(value.status!=='active'&&previous!=='locked')quiet(()=>onLocked(value));
  previous=value.status==='active'?'active':'locked';
  quiet(()=>onUpdate(value));
  return value;
 }
 // 服务器的明确答复（含 activate）。
 function update(value){
  settled=true;
  const t=now();
  seenAt=savedSeen=t;swallow(()=>clock?.save(t)); // 服务器确认过，以此刻为准
  const since=failingSince,wasNoticed=noticed;
  failingSince=null;noticed=false;
  if(value.status==='active'){
   const {token,tokenExp,refunded,...keep}=value;
   good=keep;checkedAt=t;
  }else good=null; // 退款等明确锁定：连同离线记录一起清掉
  persist();
  if(value.status!=='active')return settle(value,cacheMs);
  if(wasNoticed)quiet(()=>onNotice({kind:'recovered',offlineMs:Math.max(0,t-since)}));
  return settle({...value,leaseUntil:leaseEnd()},Math.min(recheckMs,value.expiresAt-t));
 }
 // 没拿到答复：网络、超时、服务器临时出错、答复格式不对。
 async function failed(error){
  await restore();
  const t=observe(),reason=error?.code||'LICENSE_NETWORK';
  if(failingSince===null){failingSince=t;persist();}
  if(usable(t)){
   if(!noticed&&t-failingSince>=noticeMs){
    noticed=true;quiet(()=>onNotice({kind:'offline',reason,failingSince,leaseUntil:leaseEnd()}));
   }
   return settle({...current(),reason},Math.min(retryMs,leaseEnd()-t));
  }
  // 不能再按上次结果放行：从没核验成功过、本机时间被调早、已到期，或离线超过 72 小时。
  const cause=!good?'never':rolledBack(t)?'clock':t>=good.expiresAt?'expiry':'offline';
  if(cause==='offline'&&previous!=='locked')quiet(()=>onNotice({kind:'expired',reason,failingSince}));
  return settle({status:'unavailable',expiresAt:null,reason,cause,...(good?{failingSince}:{})},retryMs);
 }
 function check(){
  if(pending)return pending;
  pending=request.then(()=>verify('status')).then(update,failed).finally(()=>{pending=null;});
  return pending;
 }
 // 账户页、激活、付款用：fresh 时总是联网；否则 3 小时内沿用上次结果。
 async function status({fresh=false}={}){
  if(pending)return pending;
  await restore();
  const t=observe();
  if(!fresh){
   if(entryOk(t))return entry.value;
   if(usable(t)&&failingSince===null&&t-checkedAt<recheckMs)return current();
  }
  return check();
 }
 // 自动模块和会员功能用：有可用的上次结果就立即返回，到期复查放到后台，不让操作等网络。
 // token：本次要调 AI。服务器令牌失效、且最近没有联网失败时，当场换一次。
 async function lease({token=false}={}){
  await restore();
  const t=observe();
  const cached=entryOk(t)?entry.value:null;
  if(cached&&cached.status!=='active')return cached;
  if(!cached&&!usable(t))return check();
  const value=cached||current();
  // 刚核验过的答复自带令牌期限（没有期限表示服务器不发令牌）；重启后沿用的结果看本机会话里的令牌。
  const tokenOk=async()=>cached?!Number.isSafeInteger(cached.tokenExp)||cached.tokenExp>t+60_000:hasToken();
  if(token&&!value.offline&&!await tokenOk())return check();
  if(!cached&&(failingSince!==null||t-checkedAt>=recheckMs))check().catch(()=>{});
  return value;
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
  const s=await lease(opts);
  if(!licenseUsable(s,now()))throw Object.assign(Error('请先完成浏览器授权'),{code:'PRO_LICENSE_REQUIRED'});
  return s;
 }
 return {status,lease,mutate,requireActive};
}
