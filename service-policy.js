// Posting and the optional modules run all day. Beijing day boundaries remain
// available for the supervisor's compatibility alarm, but never pause work.
(() => {
 const KEY='xAssistantManagedServiceV1';
 const HOUR=3600000,DAY=24*HOUR,OFFSET=8*HOUR;
 function localParts(now){
  if(!Number.isFinite(now))throw Error('工作时钟无效');
  const local=now+OFFSET,day=Math.floor(local/DAY)*DAY;
  return {day,time:local-day};
 }
 function isWorkingTime(now=Date.now()){
  return Number.isFinite(now);
 }
 // Every module is available 24 hours when selected.
 function isModuleWorking(module,now=Date.now()){
  if(!Number.isFinite(now))return false;
  return ['posting','interaction','notifications','followback'].includes(module);
 }
 function nextBoundary(now=Date.now()){
  const {day}=localParts(now);
  return day+DAY-OFFSET;
 }
 function activeModules(selected={}){
  return ['posting','interaction','notifications','followback'].filter(module=>selected?.[module]===true);
 }
 function classifyFailure(error){
  // Retry only settled operations; preserve manual stops, drafts and unknown sends.
  const chain=[];let current=error;
  for(let i=0;current&&i<6;i++,current=current.cause)chain.push(current);
  const text=chain.map(value=>typeof value==='string'?value:value?.message||'').join(' ');
  const codes=chain.map(value=>String(value?.code||'').toUpperCase());
  const has=(...values)=>codes.some(code=>values.includes(code));
  const followRateLimit=has('FOLLOW_RATE_LIMIT');
  const confirmedReturn=error?.confirmed===true&&has('NAVIGATION','RETURN_UNVERIFIED','RETURN_FAILED');
  const verifiedRejection=error?.rejected===true&&has('PLATFORM_REJECTED','POST_DUPLICATE');
  if((!confirmedReturn&&!followRateLimit&&!verifiedRejection&&chain.some(value=>value?.submitted||value?.confirmed))||has('SEND_UNKNOWN','UNKNOWN','SUBMITTING')||/发送结果(?:不明|未知)|提交结果未知|发送记录待核对|上次发送.*核对/.test(text))return {retryable:false,reason:'needs_review'};
  if(verifiedRejection)return {retryable:false,reason:'platform_restriction'};
  if(has('ACCOUNT_CHANGED','ACCOUNT_MISMATCH')||/账号(?:发生)?变化|账号不匹配/.test(text))return {retryable:false,reason:'account_changed'};
  if(has('PAGE_CHANGED','WORKER_CLOSED','WORKER_MISSING')||/页面已(?:切换|关闭|离开)|工作页.*关闭/.test(text))return {retryable:false,reason:'page_changed'};
  if(has('RESIDUAL_DRAFT','RESIDUAL_POPUP','CLEANUP_FAILED')||chain.some(value=>value?.preserveDrafts===true)||/草稿|弹窗/.test(text))return {retryable:false,reason:'draft'};
  if(chain.some(value=>value?.name==='AbortError')||has('ABORT_ERR','ABORTED','SERVICE_DISABLED','OUTSIDE_WINDOW','OUTSIDE_WORKING_HOURS','MODULE_DISABLED','REST_WINDOW','SERVICE_PAUSED','YIELD'))return {retryable:false,reason:'cancelled'};
  if(has('PAGE_NOT_READY','ACCOUNT_NOT_READY','POST_ACCOUNT_NOT_READY')&&!has('AUTH','AUTH_FAILED','UNAUTHORIZED','FORBIDDEN','MISSING_KEY','LOGIN_REQUIRED')&&!chain.some(value=>[401,402,403,429].includes(value?.status)))return {retryable:true,reason:'page_not_ready',delay:30000};
  if(has('AUTH','AUTH_FAILED','UNAUTHORIZED','FORBIDDEN','MISSING_KEY','LOGIN_REQUIRED')||chain.some(value=>[401,402,403].includes(value?.status))||/认证|鉴权|密钥|余额|登录|权限|HTTP\s*(?:401|402|403)/i.test(text))return {retryable:false,reason:'authentication'};
  if(has('FOLLOW_RATE_LIMIT','RATE_LIMIT','RATE_LIMITED','TOO_MANY_REQUESTS')||chain.some(value=>value?.status===429)||/rate limit|too many requests|HTTP\s*429|速率限制|频率限制|操作(?:过于)?频繁|请求过于频繁/i.test(text))return {retryable:true,reason:'rate_limit',delay:1800000};
  if(has('FOLLOW_LIMIT','AUTHOR_BLOCKED','RETURN_UNVERIFIED')&&!confirmedReturn)return {retryable:false,reason:'platform_restriction'};
  if(has('NETWORK','NETWORK_ERROR','REQUEST_TIMEOUT','ETIMEDOUT','ECONNRESET','ECONNREFUSED','ENETUNREACH','EAI_AGAIN','FETCH_FAILED')||/Failed to fetch|NetworkError|network request failed|fetch failed|socket hang up|connection reset|ECONNRESET|ETIMEDOUT|网络(?:错误|异常|超时|失败|请求失败)|连接失败|请求超时/i.test(text))return {retryable:true,reason:'network',delay:30000};
  return error?{retryable:true,reason:'ordinary',delay:30000}:{retryable:false,reason:'manual_attention'};
 }
 // Only the active account's verified-followers list is a valid follow-back surface.
 function isFollowbackPage(url,account){
  if(typeof url!=='string'||!/^\/[A-Za-z0-9_]{1,15}$/.test(account||''))return false;
  try{const u=new URL(url,'https://x.com');return u.origin==='https://x.com'&&!u.username&&!u.password&&u.href.toLowerCase()==='https://x.com'+account.toLowerCase()+'/verified_followers';}catch{return false;}
 }
 const FOLLOWBACK_REVIEW_MS=20000,INTERACTION_REVIEW_MS=30000,WORKER_STALE_MS=45000;
 function workerStaleSince(worker,run){
  const activity=run.activity,known=Number.isFinite(activity?.at)&&(!activity.runId||activity.runId===run.runId);
  if(run.active&&known){
   const waiting=['waiting','paused_waiting'].includes(run.phase);
   return Math.max(activity.at,Number.isFinite(activity.until)?activity.until:0,waiting&&Number.isFinite(run.nextAt)?run.nextAt:0);
  }
  return worker.status==='starting'&&Number.isFinite(worker.createdAt)?worker.createdAt:0;
 }
 // Read-only display state for both the X toolbar and the diagnostics drawer.
 // A normal interval is part of a healthy run. Only recovery gets a yellow key.
 function moduleIndicator(module,service,run={},ai,now=Date.now()){
  if(service?.enabled!==true||service.selected?.[module]!==true)return {visual:'idle',label:'已关闭'};
  if(service.trial&&!['interaction','notifications'].includes(module))return {visual:'idle',label:'本次不测'};
  const w=service.workers?.[module]||{};
  const recovery=module==='notifications'?service.notificationsRecovery?.[service.account]:null;
  const review=run.phase==='unknown'||!run.active&&['submitting','deleting'].includes(run.phase);
  if(review||w.code==='SEND_UNKNOWN')return {visual:'fault',label:'待核对'};
  if(w.contextReloadRequired||recovery?.circuitOpen||w.code==='RECOVERY_EXHAUSTED')
   return {visual:'fault',label:'报错停止'};
  if(module==='followback'&&w.followbackRestart||service.restartOnFailure!==false&&w.restartAt)
   return {visual:'waiting',label:'等待重启',until:w.restartAt||w.retryAt};
  if(w.status==='missing'&&w.recoveryProof&&w.recoverAt>now)
   return {visual:'waiting',label:'等待恢复',until:w.recoverAt};
  if(w.draftRecovery&&w.draftRecheckAt>now)
   return {visual:'waiting',label:'等待复查',until:w.draftRecheckAt};
  if(['blocked','missing','error'].includes(w.status))return {visual:'fault',label:'报错停止'};
  const retryAt=Math.max(Number(w.retryAt)||0,Number(recovery?.notBefore)||0,Number(recovery?.rateLimitedUntil)||0,
   module==='posting'?Number(service.postingRateLimits?.[service.account]?.until)||0:0);
  if(w.status==='retrying'||retryAt>now)return {visual:'waiting',label:'等待重试',until:retryAt};
  if(w.status!=='starting'&&(run.phase==='error'||!run.active&&(run.error||w.error)))
   return {visual:'fault',label:'报错停止'};
  if(run.active&&module!=='followback'&&ai?.error&&ai.retrying&&ai.runId===run.runId)
   return {visual:'waiting',label:'等待重试',aiRetry:true};
  const since=workerStaleSince(w,run);
  if(since>0&&now-since>=WORKER_STALE_MS)return {visual:'fault',label:'无进展'};
  if(!run.active&&w.status==='stopped')return {visual:'idle',label:'未运行'};
  if(!run.active)return {visual:'working',label:'准备中'};
  const waiting=['waiting','paused_waiting'].includes(run.phase);
  const activity=run.activity;
  const until=Math.max(waiting&&Number.isFinite(run.nextAt)?run.nextAt:0,
   Number.isFinite(activity?.until)&&(!activity.runId||activity.runId===run.runId)?activity.until:0);
  return {visual:'working',label:waiting||until>now?'等待下一次':'运行中',until};
 }
 // Only the background can offer this recovery after checking the old tab.
 async function reopenWorker(request){
  try{return await request({});}
  catch(e){
   if(e.code!=='REPLY_KEEP_TAB'&&e.code!=='INTERACTION_KEEP_TAB')throw e;
   if(!globalThis.confirm(e.message))return null;
   return request(e.code==='INTERACTION_KEEP_TAB'?{keepInteractionTab:true}:{keepReplyTab:true});
  }
 }
 globalThis.XAssistantServicePolicy={reopenWorker,KEY,isFollowbackPage,isWorkingTime,isModuleWorking,nextBoundary,activeModules,classifyFailure,FOLLOWBACK_REVIEW_MS,INTERACTION_REVIEW_MS,WORKER_STALE_MS,workerStaleSince,moduleIndicator};
})();
