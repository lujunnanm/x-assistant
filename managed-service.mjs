import './service-policy.js';
import './interaction-preferences.js';

export const SERVICE_KEY='xAssistantManagedServiceV1';
export const BOUNDARY_ALARM='x-assistant-service-boundary';
export const RESTART_ALARM='x-assistant-module-restart';
export const RESTART_DELAY=180000;
export const FOLLOWBACK_RESTART_DELAY=15*60000;
const FOLLOWBACK_RATE_DELAY=30*60000;
const TAB_CLOSE_TIMEOUT_MS=5000;
const FOLLOWBACK_WATCHDOG_ERRORS=new Set(['WORKER_CREATE_FAILED','WORKER_DISCARDED','WORKER_UNRESPONSIVE','WORKER_NOT_READY']);
const FOLLOWBACK_PRESERVE=new Set(['ACCOUNT_CHANGED','PAGE_CHANGED','LOGIN_REQUIRED','RESIDUAL_DRAFT','RESIDUAL_POPUP','MANUAL_PAUSE','FOLLOW_LIMIT','FOLLOWBACK_CLOSE_FAILED']);
const missingTab=(error,id)=>new RegExp('^No tab with id: '+id+'[.]?$','i').test(error?.message||'');
export const WATCHDOG_ALARM='x-assistant-service-watchdog';
const MODULES=['posting','interaction','notifications','followback'];
const SEARCH_KEY='xAssistantFriendSearchV1',prefs=globalThis.XAssistantInteractionPrefs;
const validAccount=value=>/^\/[A-Za-z0-9_]{1,15}$/.test(value||'')?value.toLowerCase():null;
const uncertain=state=>['submitting','unknown','deleting'].includes(state?.phase);
const needsReview=state=>state?.phase==='unknown'||(!state?.active&&uncertain(state));
const failure=(code,message)=>Object.assign(Error(message),{code});
const REPLY_RETRY_DELAYS=[30000,120000,600000,1800000];
const replyRoute=(url,account)=>{try{const u=new URL(url);return u.origin==='https://x.com'&&!u.username&&!u.password&&(u.pathname.toLowerCase()===account||/^\/notifications(?:\/|$)/.test(u.pathname)||new RegExp('^'+account+'/status/\\d+/?$','i').test(u.pathname));}catch{return false;}};
const draftBlock=worker=>worker?.status==='blocked'&&['RESIDUAL_DRAFT','RESIDUAL_POPUP'].includes(worker.code);
const draftProof=(state,worker,run)=>({token:worker.token,account:state.account,runId:run?.runId||null});
function canRecheckDraft(state,module,worker,run){
 if(module!=='interaction'||state.trial||!draftBlock(worker)||!Number.isInteger(worker.tabId)||run?.active||uncertain(run))return false;
 if(run?.phase&&run.phase!=='stopped'||run?.account&&validAccount(run.account)!==state.account||run?.owner!=null&&run.owner!==worker.tabId)return false;
 if(run?.submittedAt&&run.receipt?.kind!=='confirmed')return false;
 // New blocks carry explicit settled-operation evidence. A different run may
 // not inherit it; a deliberate null means this failure was not safe to retry.
 if(worker.draftRecovery!==undefined){
  const proof=worker.draftRecovery;
  return !!proof&&proof.token===worker.token&&proof.account===state.account&&proof.runId===(run?.runId||null);
 }
 // Upgrade old persisted blocks only with positive same-owner runtime proof.
 return run?.active===false&&run.phase==='stopped'&&!!run.runId&&run.owner===worker.tabId&&validAccount(run.account)===state.account;
}

// Every mutation is serialized independently of network generation and content scripts.
// Never await a worker response while holding this queue: worker Stop writes runtime state.
export function createManagedService({read,write,tabs,alarms,runtimeFor,retireMissingRun,prepareWorkerRepair,expireFollowbackReview,expireInteractionReview,tabCloseTimeout=TAB_CLOSE_TIMEOUT_MS,beforeWorkerRestart=async()=>{},canRecoverPosting=async()=>false,postingReady=async()=>true,now=Date.now,uuid=()=>crypto.randomUUID(),policy=globalThis.XAssistantServicePolicy}){
 let queue=Promise.resolve(),watchdogArmed=false;
 const serial=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 const normalize=raw=>({...raw,enabled:raw?.enabled===true,account:validAccount(raw?.account),revision:Number.isInteger(raw?.revision)&&raw.revision>=0?raw.revision:0,selected:{posting:raw?.selected?.posting===true,interaction:raw?.selected?.interaction===true,notifications:raw?.selected?.notifications===true,followback:raw?.selected?.followback===true},workers:Object.fromEntries(MODULES.filter(module=>raw?.workers?.[module]&&typeof raw.workers[module]==='object').map(module=>[module,raw.workers[module]]))});
 // Search is a separate preference, not an implicit interaction-module switch.
 // The preference chooses a source; it never disables the interaction module.
 const load=async()=>{const [raw,search]=await Promise.all([read(SERVICE_KEY),read(SEARCH_KEY)]);return {...normalize(raw),searchEnabled:search!==false};};
 const save=async state=>{const {searchEnabled,...persisted}=state;await write(SERVICE_KEY,persisted);return state;};
 // Account-scoped failure history outlives worker tokens, switches and extension restarts.
 const replyRecovery=state=>state.notificationsRecovery?.[state.account]||{};
 const recoveryDeadline=state=>Math.max(Number(replyRecovery(state).notBefore)||0,Number(replyRecovery(state).rateLimitedUntil)||0);
 const postingRateDeadline=state=>Number(state.postingRateLimits?.[state.account]?.until)||0;
 const putReplyRecovery=(state,value)=>{state.notificationsRecovery={...state.notificationsRecovery,[state.account]:value};return value;};
 function deferReplies(state,worker,classification,reportedRetryAt=0,{probe=false}={}){
  const previous=replyRecovery(state),duplicate=!probe&&previous.failureToken===worker.token;
  const rate=classification.reason==='rate_limit';
  const attempts=rate?Number(previous.attempts)||0:(Number(previous.attempts)||0)+(duplicate?0:1);
  const rateLimitedUntil=rate?Math.max(Number(previous.rateLimitedUntil)||0,duplicate&&previous.reason==='rate_limit'?0:now()+1800000,Number(reportedRetryAt)||0):Number(previous.rateLimitedUntil)||0;
  const delay=REPLY_RETRY_DELAYS[Math.min(Math.max(attempts-1,0),REPLY_RETRY_DELAYS.length-1)];
  const notBefore=Math.max(rateLimitedUntil,duplicate?Number(previous.notBefore)||0:now()+(rate?1800000:delay),Number(reportedRetryAt)||0);
  const recovery=putReplyRecovery(state,{...previous,attempts,notBefore,rateLimitedUntil,failureToken:worker.token,lastFailureAt:now(),reason:classification.reason,circuitOpen:false}); // Never give up: ordinary failures keep retrying every 30 minutes at most.
  Object.assign(worker,{status:recovery.circuitOpen?'blocked':'retrying',retryAt:notBefore,retryAttempts:attempts,retryReason:classification.reason});
  if(recovery.circuitOpen){worker.code='RECOVERY_EXHAUSTED';worker.error='回帖连续恢复无进展，已停止自动重启；等待冷却后请检查原页并手动恢复';}
  return recovery;
 }
 async function recordNotificationProgressInner({tabId,token,account,progressAt,kind}={}){
  const state=await load(),worker=state.workers.notifications,recovery=replyRecovery(state);
  if(!worker||worker.contextReloadRequired||worker.tabId!==tabId||worker.token!==token||validAccount(account)!==state.account||!['reply_confirmed','scan_complete'].includes(kind)||!Number.isFinite(progressAt)||progressAt>now()||progressAt<Number(recovery.lastFailureAt||0)||progressAt<=Number(recovery.progressAt||0))return false;
  const runtime=await runtimeFor('notifications');
  if(uncertain(runtime)||runtime?.account&&validAccount(runtime.account)!==state.account||runtime?.owner!=null&&runtime.owner!==tabId)return false;
  // A real successful event can reset ordinary failure history, never a platform deadline.
  putReplyRecovery(state,{...recovery,attempts:0,failureToken:null,circuitOpen:false,notBefore:Number(recovery.rateLimitedUntil)||0,progressAt,progressKind:kind});
  await save(state);return true;
 }
 const desired=(state,module)=>state.trial?state.trial.pending?.[module]===true&&now()<state.trial.expiresAt:state.selected[module]===true;
 // Explicit operator diagnostics run one interaction cycle and one profile scan.
 // A diagnostic cannot promote posting or alter the saved posting preference.
 function finishTrial(state,module,reason){
  const trial=state.trial;if(!trial?.pending[module])return false;
  trial.pending[module]=false;trial.results[module]={at:now(),reason:String(reason).slice(0,300)};state.selected[module]=false;state.revision++;
  if(!Object.values(trial.pending).some(Boolean)){state.enabled=false;state.selected=trial.previousSelected;state.lastTrial={...trial,finishedAt:now()};delete state.trial;}
  return true;
 }
 async function trialStartInner(account,requestId,issuedAt,only){
  const state=await load(),owner=validAccount(account);
  if(only!==undefined&&!['interaction','notifications'].includes(only))throw failure('TRIAL_MODULE_INVALID','诊断只支持互动或回帖');
  const selected={posting:false,interaction:only!=='notifications',notifications:only!=='interaction',followback:false};
  const fresh=()=>Number.isFinite(issuedAt)&&now()>=issuedAt&&now()-issuedAt<=15000;
  if(!/^[a-zA-Z0-9_-]{12,80}$/.test(requestId||''))throw failure('TRIAL_REQUEST_INVALID','试跑请求缺少唯一编号；未启动');
  if(state.account===owner&&(state.trial?.requestId===requestId||state.lastTrial?.requestId===requestId))return view(state);
  if(!fresh())throw failure('TRIAL_REQUEST_EXPIRED','启动请求过期，未延迟开启任务');
  if(!owner||state.enabled||state.trial)throw Error('请先停止服务并核对本次试跑账号');
  if(state.account&&state.account!==owner)throw failure('ACCOUNT_CHANGED','试跑账号与已保存账号不一致');
  for(const mod of MODULES){const r=await runtimeFor(mod);if(r?.active||needsReview(r))throw Error('仍有运行中或待核对模块，不能开始单轮试跑');}
  if(!fresh())throw failure('TRIAL_REQUEST_EXPIRED','启动请求过期，未开启任务');
  const old=state.workers;state.workers={};state.trial={id:uuid(),requestId,startedAt:now(),expiresAt:now()+30*60000,pending:{interaction:selected.interaction,notifications:selected.notifications},results:{},previousSelected:{...state.selected}};
  state.account=owner;state.enabled=true;state.selected=selected;state.revision++;await save(state);notify({workers:old});return reconcileInner();
 }
 async function trialDoneInner(module,owner,reason){
  const s=await load();if(s.workers[module]?.tabId!==owner||!finishTrial(s,module,reason))return;
  await save(s);await planAlarms(s);notify(s);
 }

 const notify=state=>{for(const worker of Object.values(state.workers))if(Number.isInteger(worker.tabId)){
  try{Promise.resolve(tabs.sendMessage?.(worker.tabId,{kind:'SERVICE_SYNC'})).catch(()=>{});}catch{}
 }};
 const view=state=>{const instant=now(),postingWorking=policy.isWorkingTime(instant),working=policy.activeModules(state.selected).some(module=>policy.isModuleWorking(module,instant)),nextBoundary=policy.nextBoundary(instant);return {...state,working,postingWorking,nextBoundary,window:{working:postingWorking,nextBoundary},status:!state.enabled?'off':working?'working':'resting'};};
 const find=(state,tabId)=>Object.entries(state.workers).find(([,worker])=>worker.tabId===tabId);
 function assignmentFrom(state,module,worker,runtime){
  const sourceMode=module==='interaction'?(state.searchEnabled?'search':'home'):null;
  let reason=null;
  if(!state.enabled)reason='SERVICE_DISABLED';
  else if(!desired(state,module))reason='MODULE_DISABLED';
  else if(!policy.isModuleWorking(module,now()))reason='OUTSIDE_WORKING_HOURS';
  else if((module==='followback'&&worker.followbackRestart)||(module!=='followback'&&state.restartOnFailure===true&&worker.restartAt))reason='RETRY_WAIT';
  else if(module==='followback'&&worker.status==='blocked'&&FOLLOWBACK_PRESERVE.has(worker.code))reason=worker.code;
  else if(needsReview(runtime))reason='SEND_UNKNOWN';
  else if(module==='notifications'&&worker.contextReloadRequired)reason='CONTEXT_RELOAD_REQUIRED';
  else if(module==='notifications'&&replyRecovery(state).circuitOpen)reason='RECOVERY_EXHAUSTED';
  else if(module==='notifications'&&recoveryDeadline(state)>now())reason='RETRY_WAIT';
  else if(['missing','blocked'].includes(worker.status))reason=worker.code||'WORKER_BLOCKED';
  else if(module==='posting'&&postingRateDeadline(state)>now())reason='RETRY_WAIT';
  else if(sourceMode&&runtime?.active&&runtime.sourceMode!==sourceMode)reason='SOURCE_CHANGED';
  else if(worker.status==='retrying'||Number(worker.retryAt)>now())reason='RETRY_WAIT';
  return {module,...(sourceMode?{sourceMode}:{}),token:worker.token,account:state.account,tabId:worker.tabId,shouldRun:!reason,reason,revision:state.revision,status:worker.status,retryAt:Math.max(Number(worker.retryAt)||0,module==='notifications'&&recoveryDeadline(state)>now()?recoveryDeadline(state):0,module==='posting'&&postingRateDeadline(state)>now()?postingRateDeadline(state):0)||null,...(state.trial?{singleRound:true}:{})};
 }
 async function assignment(tabId){
  const state=await load(),found=find(state,tabId);if(!found)return null;
  const [module,worker]=found;return assignmentFrom(state,module,worker,await runtimeFor(module));
 }
 async function authorize(tabId,module,account){
  const state=await load(),worker=state.workers[module];
  if(!worker||worker.tabId!==tabId)throw failure('NOT_MANAGED_WORKER','请从灯神总开关启动，当前页面不是此模块工作页');
  if(validAccount(account)!==state.account)throw failure('ACCOUNT_CHANGED','工作账号发生变化，请停止后核对账号');
  const assignment=assignmentFrom(state,module,worker,await runtimeFor(module));
  if(!assignment.shouldRun)throw failure(assignment.reason,assignment.reason==='OUTSIDE_WORKING_HOURS'?'工作时钟无效，当前模块未获运行许可':assignment.reason==='SEND_UNKNOWN'?'上次发送结果待核对，不会自动重发':assignment.reason==='SOURCE_CHANGED'?'互动来源已切换，旧目标不再执行':'当前模块未获运行许可');
  return assignment;
 }
 async function planAlarms(state){
  if(!state.enabled){await alarms.clear?.(RESTART_ALARM);await alarms.clear?.(BOUNDARY_ALARM);await alarms.clear?.(WATCHDOG_ALARM);watchdogArmed=false;return;}
  if(state.selected.posting){const boundary=policy.nextBoundary(now()),existingBoundary=await alarms.get?.(BOUNDARY_ALARM);
   if(!existingBoundary||existingBoundary.scheduledTime!==boundary)await alarms.create?.(BOUNDARY_ALARM,{when:boundary});
  }else await alarms.clear?.(BOUNDARY_ALARM);
  const deadlines=MODULES.filter(m=>m!=='followback'&&state.restartOnFailure===true&&state.selected[m]&&policy.isModuleWorking(m,now())).map(m=>state.workers[m]?.restartAt).filter(Number.isFinite);
  const followback=state.workers.followback;
  if(state.selected.followback&&followback?.followbackRestart&&followback.retryAt>now())deadlines.push(followback.retryAt);
  if(deadlines.length)await alarms.create?.(RESTART_ALARM,{when:Math.max(now()+1,Math.min(...deadlines))});
  else await alarms.clear?.(RESTART_ALARM);
  const watchdog=alarms.get?await alarms.get(WATCHDOG_ALARM):watchdogArmed;
  if(!watchdog||watchdog.periodInMinutes&&watchdog.periodInMinutes!==0.5){await alarms.create?.(WATCHDOG_ALARM,{periodInMinutes:0.5});watchdogArmed=true;}
 }
 async function urlFor(module,account,searchEnabled){
  if(module==='interaction'&&searchEnabled){
   const value=await read(prefs.KEY),index=await read(prefs.INDEX_KEY);
   return 'https://x.com'+prefs.selection(value,index,true).path;
  }
  return 'https://x.com'+(['posting','interaction'].includes(module)?'/home':module==='followback'?account+'/verified_followers':account);
 }
 function lifecycle(state,module,event,worker,extra={}){
  state.workerEvents=[...(state.workerEvents||[]),{at:now(),module,event,tabId:worker?.tabId??worker?.closedTabId??null,...extra}].slice(-40);
 }
 async function recoveryProof(state,module,worker,run){
  return module==='posting'&&!state.trial&&state.enabled&&state.selected.posting&&
   (worker?.status!=='blocked'||worker?.code==='WORKER_DISCARDED')&&run?.active===true&&run.phase==='waiting'&&
   run.owner===worker.tabId&&run.account===state.account&&!!run.runId&&
   !run.error&&(!run.submittedAt||run.receipt?.kind==='confirmed')&&await canRecoverPosting(run);
 }
 const homePostingTab=tab=>tab?.url==='https://x.com/home'&&(!tab.pendingUrl||tab.pendingUrl==='https://x.com/home');
 const settledReplyRouteReset=(state,worker,run,tab)=>worker?.status==='retrying'&&run?.active===false&&run.phase==='stopped'&&
  run.owner===tab?.id&&validAccount(run.account)===state.account&&!!run.runId&&
  (!run.submittedAt||run.receipt?.kind==='confirmed');
 function resetManualReplyRecovery(state){
  const recovery=replyRecovery(state),rateLimitedUntil=Number(recovery.rateLimitedUntil)||0;
  putReplyRecovery(state,{...recovery,attempts:0,failureToken:null,circuitOpen:false,
   notBefore:rateLimitedUntil,rateLimitedUntil,reason:'manual_repair'});
 }
 async function markMissing(state,module,worker,run,source,extra={}){
  const safe=await recoveryProof(state,module,worker,run);
  lifecycle(state,module,source,worker,{phase:run?.phase||null,...extra});
  Object.assign(worker,{closedTabId:worker.tabId,tabId:null,status:'missing',code:'WORKER_CLOSED',error:'工作页不可用，请点击恢复',retryAt:null,contextReloadRequired:false,
   recoveryProof:safe?{owner:run.owner,runId:run.runId,account:run.account}:null,recoverAt:safe?now()+15000:null});
 }
 async function createWorker(state,module){
  if(module==='posting'&&postingRateDeadline(state)>now()){
   const worker=state.workers[module]||{tabId:null,token:uuid(),awaitingInitialPage:true};
   Object.assign(worker,{status:'retrying',code:'RATE_LIMIT',retryReason:'rate_limit',retryAt:postingRateDeadline(state)});
   state.workers[module]=worker;await save(state);return worker;
  }
  if(module==='notifications'&&(replyRecovery(state).circuitOpen||recoveryDeadline(state)>now())){
   const worker=state.workers[module]||{tabId:null,token:uuid(),awaitingInitialPage:true};
   Object.assign(worker,{status:replyRecovery(state).circuitOpen?'blocked':'retrying',code:replyRecovery(state).circuitOpen?'RECOVERY_EXHAUSTED':'RETRY_WAIT',retryAt:recoveryDeadline(state)});
   state.workers[module]=worker;await save(state);return worker;
  }
  // A blank tab cannot execute extension content scripts before ownership is persisted.
  const previous=state.workers[module],token=uuid(),worker={autoRecoveryTimes:previous?.autoRecoveryTimes||[],tabId:null,token,status:'starting',error:null,code:null,retryAt:null,retryAttempts:0,createdAt:now(),lastSeen:0};
  state.workers[module]=worker;await save(state);
  let tab;
  try{
   tab=await tabs.create({url:'about:blank',active:false,pinned:true});
   if(!Number.isInteger(tab?.id))throw Error('工作页创建失败');
   worker.tabId=tab.id;if(tab.pinned===true)worker.pinnedByService=tab.id;
   await save(state);
   // The operator can switch the source while the initial blank tab is being created.
   if(module==='interaction')state.searchEnabled=(await read(SEARCH_KEY))!==false;
   await tabs.update(tab.id,{url:await urlFor(module,state.account,state.searchEnabled),active:false});
  }catch(error){worker.status='blocked';worker.code='WORKER_CREATE_FAILED';worker.error=error.message||'工作页创建失败';await save(state);}
  return worker;
 }
 // onRemoved may not reach a sleeping background page. Only an explicit
 // Chromium "no such tab" response is evidence of closure; a failed lookup alone is not.
 async function inspectOwnedTab(state,module,worker,run){
  const known=Number.isInteger(worker?.tabId),missing=worker?.status==='missing'&&worker.code==='WORKER_CLOSED';
  if(!known&&!(missing&&run?.active))return {};
  const id=known?worker.tabId:worker.closedTabId??run.owner;
  if(!Number.isInteger(id))return {};
  try{return {tab:await tabs.get(id)};}catch(e){
   if(!new RegExp('^No tab with id: '+id+'[.]?$','i').test(e?.message||''))return {};
  }
  if(known)await markMissing(state,module,worker,run,'lookup_missing');
  // Legacy tombstones omitted the former tab ID. Check the persisted owner
  // itself, its account, and that no different worker now owns that tab.
  if(run?.active&&run.owner===id&&validAccount(run.account)===state.account&&run.runId&&
    !Object.entries(state.workers).some(([name,w])=>name!==module&&w.tabId===id)){
   await retireMissingRun?.(module,run);
  }
  if(!known)return {};
  return {changed:true};
 }
 // Persist the first failure deadline; polling/worker suspension must not extend it.
 function stoppedUnexpectedly(worker,run){
  if(!worker)return false;
  if(['blocked','missing','retrying'].includes(worker.status))return true;
  if(!run?.active&&['running','stopped'].includes(worker.status)&&(run?.error||worker.error||run?.lastIssue?.code==='SEND_UNKNOWN'||worker.status==='running'&&run?.phase==='stopped'))return true;
  return worker.status==='starting'&&now()-worker.createdAt>=120000||
   run?.active&&worker.lastSeen>0&&now()-worker.lastSeen>=180000;
 }
 async function boundedTab(work,code,message){
  let timer;
  try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(failure(code,message)),tabCloseTimeout);
  })]);}finally{clearTimeout(timer);}
 }
 async function closeOwnedTab(tabId){
  try{await boundedTab(()=>tabs.remove(tabId),'WORKER_CLOSE_TIMEOUT','关闭旧工作页超时；保留现场，不阻塞其他模块');}
  catch(e){if(!missingTab(e,tabId))throw e;}
 }
 async function restartFailedWorker(state,module,worker,run){
  const oldId=worker.tabId;
  try{
   if(Number.isInteger(oldId)){
    let tab;try{tab=await tabs.get(oldId);}catch(e){if(!/^No tab with id: /i.test(e.message))throw e;}
    if(tab){
     if(module==='interaction')await boundedTab(()=>prepareWorkerRepair?.(tab,state.account,{module,replaceTab:true}),
      'WORKER_PROBE_TIMEOUT','旧互动页核对超时，保留原页，不阻塞其他模块');
     await beforeWorkerRestart(tab,state.account,{module});
    }
   }
   // Revoke before closing so late old-page messages cannot regain permission.
   const previousToken=worker.token;
   Object.assign(worker,{token:uuid(),status:'blocked',code:'WATCHDOG_RESTARTING',restartAt:null});
   state.revision++;await save(state);
   if(Number.isInteger(oldId))await closeOwnedTab(oldId);
   if(run?.active)await retireMissingRun?.(module,run);
   lifecycle(state,module,'watchdog_restart',worker,{previousToken,previousTabId:oldId,delayMs:RESTART_DELAY});
   if(module==='notifications')resetManualReplyRecovery(state); // Keeps platform rate limits.
   await createWorker(state,module); // Unknown runtime/claims remain quarantined.
  }catch(e){
   const preserve=['WORKER_CLOSE_TIMEOUT','WORKER_PROBE_TIMEOUT'].includes(e.code)||module==='interaction'&&['RESIDUAL_DRAFT','RESIDUAL_POPUP','ACCOUNT_CHANGED'].includes(e.code);
   Object.assign(state.workers[module]||worker,{status:'blocked',code:preserve?e.code:'WATCHDOG_RESTART_FAILED',error:e.message,restartAt:preserve?null:now()+RESTART_DELAY});
   lifecycle(state,module,'watchdog_restart_failed',worker,{error:e.message});await save(state);
  }
 }
 // A reported followback failure closes only the owned, proven safe tab.
 // Persist the revoked token before removal so an old report or wake cannot write.
 async function closeFailedFollowback(state,worker,run){
  const id=worker.tabId;
  if(!Number.isInteger(id))return;
  try{
   let tab;try{tab=await tabs.get(id);}catch(e){if(!missingTab(e,id))throw e;}
   if(tab){
    const blank=worker.code==='WORKER_CREATE_FAILED'&&tab.url==='about:blank'&&!tab.pendingUrl;
    if(tab.id!==id||tab.pinned&&worker.pinnedByService!==id||tab.pendingUrl&&tab.pendingUrl!==tab.url||
       !blank&&!policy.isFollowbackPage(tab.url,state.account)||
       run?.active&&(run.owner!==id||validAccount(run.account)!==state.account))
     throw failure('FOLLOWBACK_CLOSE_FAILED','原回关工作页的归属或状态未确认，保留原页');
    if(!blank){
     if(!prepareWorkerRepair)throw failure('FOLLOWBACK_CLOSE_FAILED','无法核对原工作页，保留原页');
     await prepareWorkerRepair(tab,state.account,{module:'followback',replaceTab:true});
    }
    const checked=await tabs.get(id);
    if(checked.id!==id||checked.pinned&&worker.pinnedByService!==id||checked.url!==tab.url||checked.pendingUrl&&checked.pendingUrl!==checked.url)
     throw failure('FOLLOWBACK_CLOSE_FAILED','原回关工作页已切换，保留原页');
    await closeOwnedTab(id);
   }
  }catch(e){
   if(!missingTab(e,id)){
    Object.assign(worker,{status:'blocked',followbackRestart:false,code:FOLLOWBACK_PRESERVE.has(e.code)?e.code:'FOLLOWBACK_CLOSE_FAILED',error:e.message||'原回关工作页未确认关闭'});
    return;
   }
  }
  worker.closedTabId=id;worker.tabId=null;
  worker.retryAt=Math.max(worker.retryAt,now()+(worker.retryReason==='rate_limit'?FOLLOWBACK_RATE_DELAY:FOLLOWBACK_RESTART_DELAY));
  lifecycle(state,'followback','failure_tab_closed',worker,{retryAt:worker.retryAt,code:worker.code});
 }
 async function deferFollowbackRestart(state,worker,run,{code,message,rate=false,reportedAt=0}={}){
  Object.assign(worker,{token:uuid(),status:'retrying',followbackRestart:true,code:code||'WORKER_ERROR',error:message||'回关工作页异常',
   retryAt:Math.max(now()+(rate?FOLLOWBACK_RATE_DELAY:FOLLOWBACK_RESTART_DELAY),Number(worker.retryAt)||0,Number(reportedAt)||0),
   retryReason:rate?'rate_limit':'followback_restart'});
  delete worker.restartAt;delete worker.failureSince;
  state.revision++;await save(state);
  await closeFailedFollowback(state,worker,run);
  await save(state);
 }
 async function reconcileInner(){
  const state=await load();let changed=false;
  if(state.trial&&now()>=state.trial.expiresAt)for(const m of ['interaction','notifications'])changed=finishTrial(state,m,'单轮试跑到达安全时间上限')||changed;
  if(state.enabled&&!validAccount(state.account)){state.enabled=false;changed=true;}
  for(const module of MODULES){
   const wanted=state.enabled&&state.selected[module]===true&&desired(state,module)&&policy.isModuleWorking(module,now());
   let worker=state.workers[module];
   if(!wanted&&!worker)continue;
   let runtime=await runtimeFor(module),tab;
   if(module==='followback'&&wanted&&await expireFollowbackReview?.(runtime,state.account,now())){
    runtime=await runtimeFor(module);
    // An old version may have scheduled a 15-minute reopen for this exact
    // unknown result. That delay is not required for a review timeout.
    if(worker?.followbackRestart&&worker.code==='SEND_UNKNOWN'&&!Number.isInteger(worker.tabId)){
     delete state.workers[module];worker=null;changed=true;
    }
   }
   if(module==='followback'&&worker?.followbackRestart){
    if(!wanted)continue;
    if(Number.isInteger(worker.tabId)){await closeFailedFollowback(state,worker,runtime);await save(state);}
    if(worker.followbackRestart&&!Number.isInteger(worker.tabId)&&runtime?.active&&runtime.owner===worker.closedTabId&&validAccount(runtime.account)===state.account){
     await retireMissingRun?.(module,runtime);runtime=await runtimeFor(module);
    }
    if(worker.followbackRestart&&worker.retryAt<=now()&&!runtime?.active){
     lifecycle(state,module,'failure_tab_reopen',worker);
     await createWorker(state,module);
    }
    continue;
   }
   if(module==='followback'&&wanted&&worker){
    const silentlyFailed=worker.status==='running'&&runtime?.owner===worker.tabId&&runtime.active===false&&runtime.phase==='stopped'&&runtime.error;
    if(worker.status==='retrying'||FOLLOWBACK_WATCHDOG_ERRORS.has(worker.code)||silentlyFailed){
     await deferFollowbackRestart(state,worker,runtime,{code:worker.code,message:worker.error||runtime?.error,rate:worker.retryReason==='rate_limit'||worker.code==='FOLLOW_RATE_LIMIT'});
     continue;
    }
   }
   if(worker&&(runtime?.active||wanted&&!['blocked','missing'].includes(worker.status)||wanted&&canRecheckDraft(state,module,worker,runtime)||wanted&&module==='followback'&&needsReview(runtime))){
    const found=await inspectOwnedTab(state,module,worker,runtime);tab=found.tab;changed=changed||!!found.changed;
    if(!tab&&runtime?.active)runtime=await runtimeFor(module);
   }
   if(!wanted){if(worker?.restartAt){delete worker.restartAt;delete worker.failureSince;changed=true;}continue;}
   if(module==='followback'&&worker){
    if(worker.restartAt){delete worker.restartAt;delete worker.failureSince;changed=true;}
    if(worker.status==='blocked'&&FOLLOWBACK_PRESERVE.has(worker.code))continue;
   }
   if(module==='interaction'&&needsReview(runtime)){
    if(await expireInteractionReview?.(runtime,state.account,now())){
     // The old page may still contain the original draft. Revoke its
     // ownership without touching it and continue on a fresh managed page.
     if(worker){delete state.workers[module];await save(state);notify({workers:{interaction:worker}});}
     await createWorker(state,module);
    }else if(!worker||worker.code!=='SEND_UNKNOWN'||worker.restartAt){
     state.workers[module]=Object.assign(worker||{tabId:null,token:uuid()},
      {status:'blocked',code:'SEND_UNKNOWN',error:'互动回复正在核对结果，不会重发',retryAt:null,restartAt:null});
     changed=true;
    }
    continue;
   }
   if(module!=='followback'&&state.restartOnFailure===true&&worker?.code==='SEND_UNKNOWN'&&!uncertain(runtime)&&runtime?.resolution?.runId===runtime?.runId&&runtime?.resolution?.outcome){Object.assign(worker,{status:'stopped',code:null,error:null});delete worker.restartAt;delete worker.failureSince;changed=true;}
   const preserveWorker=['WORKER_CLOSE_TIMEOUT','WORKER_PROBE_TIMEOUT'].includes(worker?.code)||module==='interaction'&&
    (draftBlock(worker)||worker?.status==='blocked'&&worker.code==='ACCOUNT_CHANGED');
   if(module!=='followback'&&state.restartOnFailure===true&&!state.trial&&worker&&!preserveWorker){
    if(stoppedUnexpectedly(worker,runtime)){
     if(!worker.restartAt){worker.failureSince=now();worker.restartAt=now()+RESTART_DELAY;changed=true;}
     if(now()>=worker.restartAt){await restartFailedWorker(state,module,worker,runtime);changed=true;}
     continue;
    }
    if(worker.restartAt){delete worker.restartAt;delete worker.failureSince;changed=true;}
   }
   if(needsReview(runtime)){
    if(module==='followback'){
     let review=worker;
     if(!tab){review=await createWorker(state,module);changed=true;}
     if(review&&review.code!=='SEND_UNKNOWN'){Object.assign(review,{status:'blocked',code:'SEND_UNKNOWN',error:'正在自动核对上次回关结果，不会重复关注',retryAt:null});changed=true;}
    }else{
     // Posting and replies are reviewed automatically in the background by readback.
     const message=['posting','notifications'].includes(module)?'正在自动核对上次发送结果，核对完成前不会重发':'上次发送结果待核对，不会自动重发';
     if(worker&&(worker.code!=='SEND_UNKNOWN'||worker.error!==message)){Object.assign(worker,{status:'blocked',code:'SEND_UNKNOWN',error:message,retryAt:null});changed=true;}
     if(!worker){state.workers[module]={tabId:null,token:uuid(),status:'blocked',code:'SEND_UNKNOWN',error:message,retryAt:null};changed=true;}
    }
    continue;
   }
   // Once a person or the automatic readback settles the result, the module resumes.
   if(worker?.status==='blocked'&&worker.code==='SEND_UNKNOWN'){
    Object.assign(worker,{status:'stopped',code:null,error:null,retryAt:null});changed=true;
   }
   if(!worker){await createWorker(state,module);continue;}
   if(module==='posting'&&postingRateDeadline(state)>now())continue;
   if(module==='notifications'&&worker.contextReloadRequired)continue;
   if(module==='notifications'&&(replyRecovery(state).circuitOpen||recoveryDeadline(state)>now()))continue;
   if(['notifications','posting'].includes(module)&&worker.awaitingInitialPage){await createWorker(state,module);continue;}
   if(worker.status==='missing'&&worker.recoveryProof&&worker.recoverAt<=now()){
    const proof=worker.recoveryProof,attempts=(worker.autoRecoveryTimes||[]).filter(t=>now()-t<3600000);
    if(runtime?.active||runtime?.phase!=='stopped'||runtime.owner!==proof.owner||runtime.runId!==proof.runId||runtime.account!==proof.account||
      proof.account!==state.account||attempts.length>=3||!await canRecoverPosting(runtime))continue;
    worker.autoRecoveryTimes=[...attempts,now()];lifecycle(state,module,'auto_recreate',worker);
    await createWorker(state,module);continue;
   }
   const recheckDraft=canRecheckDraft(state,module,worker,runtime);
   if(worker.status==='retrying'||recheckDraft){
    if(Number(recheckDraft?worker.draftRecheckAt:worker.retryAt)>now()||runtime?.active)continue;
    // The backend owns the restart: never let an old page race the repair.
    // Missing tabs stay missing; automatic recovery does not spawn windows.
    if(!tab)continue;
    if(changed)await save(state);
    try{await repairInner(module,{sameTabOnly:true});}catch(e){
     const latest=await load(),failed=latest.workers[module];
     if(failed){
      Object.assign(failed,{status:'blocked',code:e.code||'WORKER_REPAIR_FAILED',error:e.message,retryAt:null});
      if(module==='notifications'&&e.code==='PAGE_NOT_READY'&&!uncertain(await runtimeFor(module)))deferReplies(latest,failed,{reason:'page_not_ready'},0,{probe:true});
      const recheck=module==='interaction'&&!latest.trial&&draftBlock(failed);
      Object.assign(failed,{draftRecovery:recheck?draftProof(latest,failed,runtime):null,draftRecheckAt:recheck?now()+30000:null});
      await save(latest);notify(latest);
     }
    }
    return reconcileInner();
   }
   if(tab?.discarded){
    const safe=homePostingTab(tab)&&typeof tabs.reload==='function'&&await recoveryProof(state,module,worker,runtime);
    if(safe){
     Object.assign(worker,{token:uuid(),status:'starting',code:null,error:null,createdAt:now(),lastSeen:0,
      retryAt:null,recoveryProof:null,recoverAt:null});
     lifecycle(state,module,'discarded_reload',worker);state.revision++;await save(state);
     try{await tabs.reload(tab.id);}catch(error){Object.assign(worker,{status:'blocked',code:'WORKER_DISCARDED',error:error.message||'工作页唤醒失败，请恢复工作页'});}
     changed=true;continue;
    }
    if(worker.status!=='blocked'||worker.code!=='WORKER_DISCARDED'){
     Object.assign(worker,{status:'blocked',code:'WORKER_DISCARDED',error:'工作页已挂起，请恢复工作页',retryAt:null});changed=true;
    }
    continue;
   }
   if(worker.status==='missing'||worker.status==='blocked')continue;
   if(tab){
    if(runtime?.active&&worker.lastSeen&&now()-worker.lastSeen>180000){Object.assign(worker,{status:'blocked',code:'WORKER_UNRESPONSIVE',error:'工作页长时间未响应，请查看并恢复',retryAt:null});changed=true;}
     else if(worker.createdAt&&now()-worker.createdAt>120000&&!worker.lastSeen){
      Object.assign(worker,{status:'blocked',code:module==='notifications'?'PAGE_NOT_READY':'WORKER_NOT_READY',error:'工作页未就绪，请检查登录或恢复工作页',retryAt:null});
      if(module==='notifications'&&!runtime?.active&&!uncertain(runtime))deferReplies(state,worker,{reason:'page_not_ready'});
      changed=true;
     }
   }
  }
  if(state.trial)for(const module of ['interaction','notifications']){
   const worker=state.workers[module];if(['blocked','missing'].includes(worker?.status))changed=finishTrial(state,module,worker.error||worker.code)||changed;
  }
  if(changed)await save(state);
  await planAlarms(state);notify(state);return view(state);
 }
 async function setInner(patch){
  const state=await load();
  if(state.trial){
   if(patch.enabled!==false)throw Error('单轮试跑中；请先关闭服务再修改配置');
   for(const m of ['interaction','notifications'])finishTrial(state,m,'手动停止单轮试跑');
  }
  if(patch.selected!==undefined){
   if(!patch.selected||typeof patch.selected!=='object'||Array.isArray(patch.selected)||Object.keys(patch.selected).some(k=>!MODULES.includes(k)))throw Error('模块选项无效');
   if(patch.selected.posting===true&&!await postingReady())throw failure('POST_LIBRARY_EMPTY','发帖文案库为空，请先在设置中添加文案');
   for(const [name,value] of Object.entries(patch.selected)){if(typeof value!=='boolean')throw Error('模块选项必须为开或关');state.selected[name]=value;}
  }
  if(patch.enabled!==undefined&&typeof patch.enabled!=='boolean')throw Error('总开关状态无效');
  if(patch.account!==undefined&&patch.enabled!==false){
   const account=validAccount(patch.account);if(!account)throw Error('请在已登录的 X 页面开启灯神');
   if(state.enabled&&state.account&&state.account!==account)throw failure('ACCOUNT_CHANGED','请先关闭灯神，再切换工作账号');
   if(state.account&&state.account!==account){
    // Retire ownership rather than turning an old account page into a new account worker.
    for(const module of MODULES)if((await runtimeFor(module))?.active)throw Error('旧账号任务尚未结束，请稍候');
    state.workers={};
   }
   state.account=account;
  }
  if(patch.enabled===true&&!validAccount(state.account))throw Error('请先确认当前 X 登录账号');
  if(patch.enabled!==undefined)state.enabled=patch.enabled;
  if(state.enabled&&state.selected.posting&&!await postingReady())throw failure('POST_LIBRARY_EMPTY','发帖文案库为空，请先在设置中添加文案');
  for(const m of MODULES)if(!state.enabled||!state.selected[m]){if(state.workers[m]){delete state.workers[m].restartAt;delete state.workers[m].failureSince;}}
  state.revision++;await save(state);return reconcileInner();
 }
 async function pollInner(tabId){
  const state=await load(),found=find(state,tabId);if(!found)return null;
  const [module,worker]=found;
  if(!worker.lastSeen||now()-worker.lastSeen>=30000){worker.lastSeen=now();await save(state);}
  const run=await runtimeFor(module);
  if(['followback','interaction'].includes(module)&&state.enabled&&desired(state,module)&&run?.active===false&&run.phase==='unknown'&&
     now()>=Date.parse(run.submittedAt||'')+(module==='followback'?policy.FOLLOWBACK_REVIEW_MS:policy.INTERACTION_REVIEW_MS)){
   const latest=await reconcileInner(),current=latest.workers[module];
   return current?.tabId===tabId?assignmentFrom(latest,module,current,await runtimeFor(module)):null;
  }
  return assignmentFrom(state,module,worker,run);
 }
 async function reportInner(tabId,msg){
  const state=await load(),worker=state.workers[msg.module];
  if(!worker||worker.tabId!==tabId||worker.token!==msg.token)throw failure('WORKER_REPLACED','旧工作页报告已忽略');
  if(!['running','stopped','blocked','error'].includes(msg.status))throw Error('工作页状态无效');
  worker.lastSeen=now();
  if(msg.status==='running'){
   const permit=assignmentFrom(state,msg.module,worker,await runtimeFor(msg.module));
   if(!permit.shouldRun)throw failure(permit.reason,'当前模块未获运行许可');
   Object.assign(worker,{status:'running',error:null,code:null,retryAt:null});
  }else if(msg.status==='stopped'){
   // A delayed Stop acknowledgement may not erase a pending retry or human-action block.
   if(!['blocked','missing','retrying'].includes(worker.status))worker.status='stopped';
  }else{
   const runtime=await runtimeFor(msg.module);
   const message=String(msg.error||msg.message||'工作页需要检查').slice(0,500);
   const httpStatus=Number(msg.httpStatus);
   const verifiedRejection=msg.module==='posting'&&!uncertain(runtime)&&runtime?.owner===tabId&&validAccount(runtime.account)===state.account&&runtime.runId&&runtime.receipt?.kind==='rejected'&&runtime.receipt.evidence==='x_notice'&&['PLATFORM_REJECTED','POST_DUPLICATE'].includes(msg.code);
   const error={message,code:msg.code,submitted:msg.submitted,confirmed:msg.confirmed,preserveDrafts:msg.preserveDrafts===true,rejected:verifiedRejection,...(Number.isInteger(httpStatus)&&httpStatus>=100&&httpStatus<=599?{status:httpStatus}:{})};
   const knownRate=httpStatus===429||policy.classifyFailure({...error,submitted:false,confirmed:false,rejected:false}).reason==='rate_limit';
   if(msg.module==='posting'&&knownRate){
    const previous=state.postingRateLimits?.[state.account]||{},reported=Number(msg.retryAt),until=Math.max(Number(previous.until)||0,previous.token===worker.token?0:now()+1800000,Number.isFinite(reported)?reported:0);
    state.postingRateLimits={...state.postingRateLimits,[state.account]:{until,token:worker.token}};
   }
   const classification=policy.classifyFailure(error);
   if(msg.module==='followback'&&!state.trial&&state.enabled&&desired(state,'followback')&&classification.reason!=='cancelled'&&
      !['SERVICE_DISABLED','MODULE_DISABLED','SOURCE_CHANGED','OUTSIDE_WORKING_HOURS','OUTSIDE_WINDOW'].includes(msg.code)){
    const protect=FOLLOWBACK_PRESERVE.has(msg.code)||['draft','authentication','platform_restriction'].includes(classification.reason);
    if(protect){
     Object.assign(worker,{status:'blocked',error:message,code:FOLLOWBACK_PRESERVE.has(msg.code)?msg.code:'FOLLOWBACK_CLOSE_FAILED',retryAt:null});
     delete worker.restartAt;delete worker.failureSince;
     await save(state);
    }else if(msg.code==='SEND_UNKNOWN'&&!knownRate&&
              (runtime?.phase==='unknown'&&Number.isFinite(Date.parse(runtime.submittedAt||''))||
               runtime?.phase==='stopped'&&runtime.resolution?.outcome==='review_timeout'&&runtime.resolution.runId===runtime.runId)){
     Object.assign(worker,{status:'blocked',code:'SEND_UNKNOWN',error:'正在自动核对上次回关结果，不会重复关注',retryAt:null});
     await save(state);
     return reconcileInner();
    }else{
     const reportedAt=[msg.retryAt,knownRate?runtime?.nextAt:0].filter(Number.isFinite);
     await deferFollowbackRestart(state,worker,runtime,{code:msg.code,message,rate:knownRate,reportedAt:Math.max(0,...reportedAt)});
    }
    await planAlarms(state);notify(state);return view(state);
   }
   const attempt=(worker.retryAttempts||0)+1;
   const retryBase=now(),reportedRetryAt=Number(msg.retryAt),runtimeRetryAt=msg.module==='followback'&&msg.code==='FOLLOW_RATE_LIMIT'?Number(runtime?.nextAt):NaN;
   const retryDeadline=Math.max(retryBase+classification.delay,Number.isFinite(reportedRetryAt)?reportedRetryAt:0,Number.isFinite(runtimeRetryAt)?runtimeRetryAt:0,msg.module==='posting'?postingRateDeadline(state):0);
   if(!uncertain(runtime)&&(['SERVICE_DISABLED','MODULE_DISABLED','SOURCE_CHANGED','OUTSIDE_WORKING_HOURS','OUTSIDE_WINDOW'].includes(msg.code)||classification.reason==='cancelled')){
    if(!['blocked','missing','retrying'].includes(worker.status))Object.assign(worker,{status:'stopped',error:null,code:null,retryAt:null});
   }else if(!state.trial&&msg.status==='error'&&(msg.submitted===false||msg.confirmed===true||msg.module==='followback'&&msg.code==='FOLLOW_RATE_LIMIT')&&!uncertain(runtime)&&classification.retryable){
    Object.assign(worker,{status:'retrying',error:message,code:msg.code||'TRANSIENT_FAILURE',retryAttempts:attempt,retryAt:worker.status==='retrying'&&worker.retryAt?Math.max(worker.retryAt,classification.reason==='rate_limit'&&worker.retryReason!=='rate_limit'?retryDeadline:worker.retryAt):retryDeadline,retryReason:classification.reason});
    if(msg.module==='posting')worker.retryAt=Math.max(worker.retryAt,postingRateDeadline(state));
    if(msg.module==='notifications')deferReplies(state,worker,classification,reportedRetryAt);
   }else Object.assign(worker,{status:'blocked',error:message,code:uncertain(runtime)?'SEND_UNKNOWN':msg.code||'WORKER_BLOCKED',retryAt:null});
   // Preserve a known platform deadline even when an uncertain send must stay manual.
   if(msg.module==='notifications'&&knownRate&&worker.status==='blocked'){
    const recovery=replyRecovery(state),deadline=Math.max(Number(recovery.rateLimitedUntil)||0,now()+1800000,Number(reportedRetryAt)||0);
    putReplyRecovery(state,{...recovery,rateLimitedUntil:deadline,notBefore:Math.max(Number(recovery.notBefore)||0,deadline)});
   }
  }
  if(msg.status!=='stopped'){
   const run=await runtimeFor(msg.module),recheck=msg.module==='interaction'&&!state.trial&&draftBlock(worker)&&!uncertain(run)&&(msg.submitted===false||msg.confirmed===true);
   Object.assign(worker,{draftRecovery:recheck?draftProof(state,worker,run):null,draftRecheckAt:recheck?now()+30000:null});
  }
  if(msg.module!=='followback'&&state.restartOnFailure===true&&!state.trial&&state.enabled&&state.selected[msg.module]&&stoppedUnexpectedly(worker,await runtimeFor(msg.module))&&!worker.restartAt){worker.failureSince=now();worker.restartAt=now()+RESTART_DELAY;}
  if(msg.status==='running'){delete worker.restartAt;delete worker.failureSince;}
  if(worker.status==='blocked')finishTrial(state,msg.module,worker.error||worker.code);
  await save(state);await planAlarms(state);notify(state);return view(state);
 }
 async function repairInner(module,{sameTabOnly=false}={}){
  if(!MODULES.includes(module))throw Error('模块无效');
  const state=await load(),old=state.workers[module];let runtime=await runtimeFor(module);
  if(old&&runtime?.active){
   const checked=await inspectOwnedTab(state,module,old,runtime);
   if(checked.changed)await save(state);
   runtime=await runtimeFor(module);
  }
  if(module==='interaction'&&runtime?.active===false&&runtime.phase==='unknown'&&state.enabled&&desired(state,module)&&
     now()>=Date.parse(runtime.submittedAt||'')+policy.INTERACTION_REVIEW_MS){
   const current=await reconcileInner();
   if(!uncertain(await runtimeFor(module)))return current;
  }
  if(uncertain(runtime))throw failure('SEND_UNKNOWN','请先核对上次发送记录，再恢复工作页');
  if(runtime?.active)throw Error('模块仍在运行或收尾，请先停止后恢复');
  if(state.enabled&&!desired(state,module))throw Error('请先启用这个模块');
  if(!state.enabled)return view(state);
  if(module==='followback'&&(old?.followbackRestart||old?.retryReason==='rate_limit')&&old.retryAt>now())throw failure('RETRY_WAIT','回关重启等待尚未结束，不会提前打开页面');
  if(module==='posting'&&(postingRateDeadline(state)>now()||old?.status==='retrying'&&Number(old.retryAt)>now()))throw failure('RETRY_WAIT','发帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&(Number(replyRecovery(state).rateLimitedUntil)||0)>now())throw failure('RETRY_WAIT','回帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&sameTabOnly&&recoveryDeadline(state)>now())throw failure('RETRY_WAIT','回帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&sameTabOnly&&replyRecovery(state).circuitOpen)throw failure('RECOVERY_EXHAUSTED','连续恢复无进展，请检查原页后手动恢复');
  let tab;
  if(Number.isInteger(old?.tabId)){
   try{tab=await tabs.get(old.tabId);}catch(e){
    if(!new RegExp('^No tab with id: '+old.tabId+'[.]?$','i').test(e?.message||''))throw e;
   }
  }
  if(module==='notifications'&&old?.contextReloadRequired&&tab)throw failure('CONTEXT_RELOAD_REQUIRED','扩展已更新，请手动刷新原回帖标签一次，再恢复；不会自动刷新或另开页面');
  state.revision++;
  if(tab){
   // Keep the same tab/window, but retire the failed task's token before navigation.
   // A draft or an unreadable page is not permission to create another worker.
   if(!prepareWorkerRepair)throw Error('无法检查原工作页，请刷新扩展后重试');
   await prepareWorkerRepair(tab,state.account,{module});
   const replyOffRoute=module==='notifications'&&!replyRoute(tab.url,state.account);
   const resetReplyRoute=replyOffRoute&&sameTabOnly&&settledReplyRouteReset(state,old,runtime,tab);
   if(replyOffRoute&&!resetReplyRoute)throw failure('PAGE_CHANGED','原回帖页不在安全工作路由，请在原页返回本人主页或帖子后恢复');
   const softRestart=module==='notifications'&&!resetReplyRoute||module==='posting'&&sameTabOnly;
   if(module==='posting'&&sameTabOnly){
    const route=new URL(tab.url);
    if(route.origin!=='https://x.com'||route.pathname!=='/home'||route.search||route.hash)throw failure('PAGE_CHANGED','原发帖页已离开首页，不会刷新或导航用户页面');
    if(runtime?.account&&validAccount(runtime.account)!==state.account||runtime?.owner!=null&&runtime.owner!==tab.id)throw failure('ACCOUNT_CHANGED','原发帖任务的账号或标签归属发生变化，请核对后恢复');
   }
   let url=await urlFor(module,state.account,state.searchEnabled);
   if(resetReplyRoute)url='https://x.com'+state.account;
   const current=new URL(tab.url);
   if(module==='interaction'&&state.searchEnabled&&current.origin==='https://x.com'&&current.pathname==='/search'&&
      current.searchParams.get('q')?.trim()&&['','top','live'].includes(current.searchParams.get('f')||''))url=tab.url;
   if(sameTabOnly||module==='notifications'){
    const latest=await runtimeFor(module);
    if(uncertain(latest))throw failure('SEND_UNKNOWN','上次发送结果待核对，不会自动重发');
    if(latest?.active||latest?.runId!==runtime?.runId||latest?.owner!==runtime?.owner||latest?.account!==runtime?.account||sameTabOnly&&draftBlock(old)&&!canRecheckDraft(state,module,old,latest))
     throw failure('WORKER_REPAIR_FAILED','预检期间运行状态发生变化，请核对后恢复');
   }
   if(module==='notifications'&&!sameTabOnly)resetManualReplyRecovery(state);
   const worker={...old,token:uuid(),status:'blocked',code:'WORKER_REPAIRING',error:null,
    retryAt:null,retryAttempts:module==='notifications'?Number(replyRecovery(state).attempts)||0:0,createdAt:now(),lastSeen:0,recoveryProof:null,recoverAt:null,draftRecovery:null,draftRecheckAt:null};
   if(module==='notifications'&&!sameTabOnly&&replyRecovery(state).circuitOpen)putReplyRecovery(state,{...replyRecovery(state),circuitOpen:false});
   state.workers[module]=worker;await save(state);
   try{if(!softRestart)await tabs.update(tab.id,{url,active:false});}
   catch(e){worker.code='WORKER_REPAIR_FAILED';worker.error=e.message||'原工作页恢复失败';await save(state);notify(state);throw e;}
   Object.assign(worker,{status:'starting',code:null});lifecycle(state,module,resetReplyRoute?'safe_route_reset':softRestart?'soft_restart':'repair_in_place',worker);
   await save(state);notify(state);return view(state);
  }
  if(sameTabOnly)throw failure('WORKER_CLOSED','原工作页已关闭，自动恢复不会新建页面');
  // Only a positively missing original tab requires a new page.
  if(module==='notifications')resetManualReplyRecovery(state);
  delete state.workers[module];await save(state);
  if(old?.tabId)notify({workers:{retired:old}});
  return reconcileInner();
 }
 // 只在用户点按钮时走这里：模块报错就关掉原标签、另开新工作页，不管原标签现在停在哪。
 // 看门狗和自动恢复仍用各自的原地规则，不会调用它。发送结果未知时绝不重发。
 async function replaceWorkerInner(module,{account,token}={}){
  if(!MODULES.includes(module))throw Error('模块无效');
  const state=await load(),old=state.workers[module];let run=(await runtimeFor(module))||{};
  if(!state.enabled||!desired(state,module)||state.trial)throw failure('SERVICE_PAUSED','请先开启总开关并启用这个模块');
  if(!validAccount(account)||validAccount(account)!==state.account)throw failure('ACCOUNT_CHANGED','请在原账号登录后恢复');
  if(!token||old?.token!==token)throw failure('WORKER_REPLACED','工作页状态已变化，请核对后再点');
  const limited=old.retryReason==='rate_limit'||['RATE_LIMIT','FOLLOW_RATE_LIMIT'].includes(old.code);
  if(module==='followback'&&limited&&old.retryAt>now())throw failure('RETRY_WAIT','回关限流等待尚未结束，不会提前打开页面');
  // 互动和回关的未知结果：点击即视为核对超时。台账里仍记为未知，同一目标不会再发。
  let skipped=false;
  if(['interaction','followback'].includes(module)&&run.active===false&&run.phase==='unknown'){
   const expire=module==='interaction'?expireInteractionReview:expireFollowbackReview;
   const deadline=Date.parse(run.submittedAt||'')+(module==='interaction'?policy.INTERACTION_REVIEW_MS:policy.FOLLOWBACK_REVIEW_MS);
   skipped=!!await expire?.(run,state.account,Math.max(now(),deadline));
   if(skipped)run=(await runtimeFor(module))||{};
  }
  if(uncertain(run))throw failure('SEND_UNKNOWN','上次发送结果待核对，保留旧页且不会重发');
  const cooling=module==='posting'&&postingRateDeadline(state)>now()||
   module==='notifications'&&(Number(replyRecovery(state).rateLimitedUntil)||0)>now()||
   limited&&Number(old.retryAt)>now();
  if(cooling)throw failure('RETRY_WAIT','平台限流冷却尚未结束，保留原工作页');
  const since=policy.workerStaleSince(old,run),stalled=old.status!=='retrying'&&since>0&&now()-since>=policy.WORKER_STALE_MS;
  const failed=['blocked','missing','error','retrying'].includes(old.status)||stalled;
  const stopped=run.active===false&&!!run.error&&['running','stopped'].includes(old.status);
  if(!failed&&!stopped&&!skipped&&!old.restartAt&&old.code!=='RECOVERY_EXHAUSTED')
   throw failure('NO_REPAIR_NEEDED','工作页已恢复，无需重开');
  if(run.account&&validAccount(run.account)!==state.account)throw failure('ACCOUNT_CHANGED','原任务账号不一致，保留原工作页');
  const otherOwns=id=>Number.isInteger(id)&&Object.entries(state.workers).some(([name,w])=>name!==module&&w.tabId===id);
  const getTab=async id=>{
   if(!Number.isInteger(id))return null;
   try{return await tabs.get(id);}catch(e){if(!missingTab(e,id))throw e;return null;}
  };
  let tab=await getTab(old.tabId);
  if(otherOwns(old.tabId))throw failure('WORKER_REPLACED','原标签已归其他模块，保留原页');
  const missingWorker=!tab&&(Number.isInteger(old.tabId)||old.status==='missing'||Number.isInteger(old.closedTabId));
  const settledHistory=run.active===false&&run.phase==='stopped'&&validAccount(run.account)===state.account&&
   (!run.submittedAt||['confirmed','rejected'].includes(run.receipt?.kind)||run.resolution?.runId&&run.resolution.runId===run.runId&&run.resolution.outcome);
  // A stopped historical run never grants ownership of its former tab. Only
  // old.tabId may close; if it is missing we keep history and create a new one.
  if(run.owner!=null&&!settledHistory&&(tab?run.owner!==old.tabId:!run.active&&run.owner!==old.tabId&&run.owner!==old.closedTabId))
   throw failure('WORKER_REPLACED','原任务归属不一致，保留原工作页');
  if(run.active){
   const ownedRun=Number.isInteger(run.owner)&&run.runId&&validAccount(run.account)===state.account&&!otherOwns(run.owner);
   const canStop=ownedRun&&typeof retireMissingRun==='function'&&
    (tab?failed&&run.owner===old.tabId:missingWorker&&!(await getTab(run.owner)));
   if(!canStop)throw failure('WORKER_DRAINING','模块仍在运行或收尾，保留原工作页');
  }
  // 浏览器重启后旧标签编号可能指向别的网页：此时只关仍停在 X 工作页上的那种。
  const workRoute=value=>{
   try{
    const u=new URL(value);
    return u.origin==='https://x.com'&&(u.pathname==='/home'||u.pathname==='/search'||replyRoute(value,state.account)||policy.isFollowbackPage(value,state.account));
   }catch{return false;}
  };
  if(tab&&old.unverifiedTab&&!workRoute(tab.url))tab=null;
  const worker={...old,token:uuid(),status:'blocked',code:'WORKER_REPLACING',error:null};
  delete worker.restartAt;delete worker.failureSince;
  state.workers[module]=worker;state.revision++;await save(state);
  try{
   const latest=(await runtimeFor(module))||{};
   if(uncertain(latest)||['active','phase','runId','owner','account','documentId','revision'].some(key=>latest[key]!==run[key]))
    throw failure('WORKER_REPLACED','核对期间原任务发生变化，保留原工作页');
   if(tab){
    if(typeof tabs.remove!=='function')throw Error('无法关闭旧工作页');
    const checked=await getTab(old.tabId);
    if(checked){
     // 关掉窗口里仅剩的标签会连窗口一起关掉，先补一个空白页。
     if(Number.isInteger(checked.windowId)&&typeof tabs.query==='function'&&(await tabs.query({windowId:checked.windowId})).length===1)
      await tabs.create({windowId:checked.windowId,active:false});
     await closeOwnedTab(old.tabId);
    }
    worker.closedTabId=old.tabId;worker.tabId=null;
   }
   if(run.active){
    await retireMissingRun(module,run);
    const retired=await runtimeFor(module);
    if(uncertain(retired))throw failure('SEND_UNKNOWN','旧任务有待核对的发送结果，暂不继续，不会重发');
    if(retired?.active)throw failure('WORKER_DRAINING','旧任务未确认结束，暂不开新页');
   }
  }catch(e){
   Object.assign(worker,{code:e.code||'WORKER_REPAIR_FAILED',error:e.message||'旧工作页未确认关闭，未创建新页'});
   await save(state);notify(state);throw e;
  }
  if(module==='notifications')resetManualReplyRecovery(state);
  state.revision++;lifecycle(state,module,'manual_replace',old);
  const fresh=await createWorker(state,module);
  await planAlarms(state);notify(state);
  if(fresh.code==='WORKER_CREATE_FAILED')throw failure(fresh.code,fresh.error);
  return view(state);
 }
 async function removedInner(tabId,info={}){
  const state=await load(),found=find(state,tabId);if(!found)return;
  await markMissing(state,found[0],found[1],await runtimeFor(found[0]),'tab_removed',{isWindowClosing:info.isWindowClosing===true});state.revision++;await save(state);notify(state);
 }
 async function replacedInner(addedTabId,removedTabId){
  const state=await load(),found=Object.entries(state.workers).find(([,w])=>w.tabId===removedTabId||w.closedTabId===removedTabId);
  if(!found||!Number.isInteger(addedTabId)||find(state,addedTabId))return;
  const [module,worker]=found,run=await runtimeFor(module);
  if(module==='followback'&&worker.followbackRestart)return;
  let tab;try{tab=await tabs.get(addedTabId);}catch{return;}
  // Only an explicit browser replacement can transfer ownership. Never adopt a random home tab.
  const proof=worker.recoveryProof;
  const safe=await recoveryProof(state,module,worker,run)||module==='posting'&&state.enabled&&state.selected.posting&&!state.trial&&
   worker.status==='missing'&&proof&&run?.active===false&&run.phase==='stopped'&&run.owner===proof.owner&&
   run.runId===proof.runId&&run.account===proof.account&&state.account===proof.account&&await canRecoverPosting(run);
  const route=tab.url==='https://x.com/home'&&(!tab.pendingUrl||tab.pendingUrl==='https://x.com/home');
  lifecycle(state,module,'tab_replaced',worker,{addedTabId,removedTabId,phase:run?.phase||null});
  Object.assign(worker,{tabId:addedTabId,closedTabId:removedTabId,token:uuid(),createdAt:now(),lastSeen:0,
   status:safe&&route?'starting':'blocked',code:safe&&route?null:uncertain(run)?'SEND_UNKNOWN':'WORKER_REPLACED',
   error:safe&&route?null:'工作页已替换，原任务需核对后恢复',recoveryProof:null,recoverAt:null,retryAt:null});
  state.revision++;await save(state);notify(state);
 }
 async function updatedInner(tabId,change){
  if(!change.url||/^https:\/\/x\.com\//.test(change.url))return;
  const state=await load(),found=find(state,tabId);if(!found)return;
  const worker=found[1];if(change.url==='about:blank'&&worker.status==='starting')return;
  Object.assign(worker,{status:'blocked',error:'工作页已离开 X',code:'PAGE_CHANGED',retryAt:null});state.revision++;await save(state);notify(state);
 }
 async function recoverInner({clearWorkers=false,postingReview=null,postingCooldown=null,restarted=false}={}){
  const state=await load();state.enabled=false;state.revision++;
  if(state.trial)for(const m of ['interaction','notifications'])finishTrial(state,m,'浏览器或插件重新启动，单轮试跑已终止');
  if(clearWorkers){
   const {posting,notifications,followback}=state.workers;
   // Keep a verified review tied to its old work page. After explicit review,
   // the same-page draft preflight must still pass before posting resumes.
   const samePostingOwner=run=>!!run?.runId&&state.account&&validAccount(run.account)===state.account&&Number.isInteger(posting?.tabId)&&run.owner===posting.tabId;
   const keepReview=postingReview?.phase==='unknown'&&samePostingOwner(postingReview);
   const keepCooldown=postingCooldown?.phase==='stopped'&&samePostingOwner(postingCooldown);
   const keepPosting=keepReview?{...posting,token:uuid(),status:'blocked',code:'SEND_UNKNOWN',error:'上次发帖结果待核对，不会自动重发',
    retryAt:null,recoveryProof:null,recoverAt:null}:keepCooldown?{...posting,token:uuid(),createdAt:now(),lastSeen:0,recoveryProof:null,recoverAt:null}:null;
   const keepFollowback=followback?.followbackRestart||followback?.retryReason==='rate_limit'&&followback.retryAt>now();
   state.workers={...(notifications?{notifications}:{}),...(keepPosting?{posting:keepPosting}:{}),...(keepFollowback?{followback}:{})};
  }
  for(const worker of Object.values(state.workers))if(!['blocked','missing','retrying'].includes(worker.status))worker.status='stopped';
  const reply=state.workers.notifications;
  if(clearWorkers&&Number.isInteger(reply?.tabId)){
   const runtime=await runtimeFor('notifications');
   Object.assign(reply,{contextReloadRequired:true,retiredWorkspaceIdentity:reply.workspaceIdentity||runtime?.documentId||reply.retiredWorkspaceIdentity||null});
   // Ownership survives an extension reload; the dead isolated world does not.
   // Never convert a draft/unknown/account block into a restartable state.
   if(reply.status!=='blocked'){
    reply.contextResume={status:reply.status,code:reply.code,error:reply.error};
    Object.assign(reply,{status:'blocked',code:'CONTEXT_RELOAD_REQUIRED',error:'扩展已更新，请手动刷新原回帖标签一次；不会自动刷新或另开页面'});
   }
  }
  if(restarted)for(const worker of Object.values(state.workers))if(Number.isInteger(worker.tabId))worker.unverifiedTab=true;
  await save(state);await planAlarms(state);notify(state);return view(state);
 }
 async function workspaceHelloInner({tabId,identity,documentId=null}={}){
  const state=await load(),worker=state.workers.notifications;
  if(!worker||worker.tabId!==tabId||typeof identity!=='string'||!identity||identity.length>250||documentId!=null&&(typeof documentId!=='string'||!identity.startsWith(documentId+':')))return false;
  if(identity===worker.retiredWorkspaceIdentity&&(worker.contextReloadRequired||identity!==worker.workspaceIdentity))return false;
  if(!worker.contextReloadRequired&&worker.workspaceIdentity===identity&&worker.documentId===documentId)return true;
  const renewed=worker.contextReloadRequired;
  Object.assign(worker,{workspaceIdentity:identity,documentId,contextReloadRequired:false,lastSeen:now()});
  if(renewed){
   worker.token=uuid();worker.createdAt=now();
   if(worker.code==='CONTEXT_RELOAD_REQUIRED'){
    const previous=worker.contextResume||{},recovery=replyRecovery(state);
    if(recovery.circuitOpen)Object.assign(worker,{status:'blocked',code:'RECOVERY_EXHAUSTED',error:'回帖连续恢复无进展，请检查原页并手动恢复'});
    else if(recoveryDeadline(state)>now()||previous.status==='retrying')Object.assign(worker,{status:'retrying',code:previous.code||'RETRY_WAIT',error:previous.error||null,retryAt:Math.max(recoveryDeadline(state),Number(worker.retryAt)||0)});
    else Object.assign(worker,{status:'stopped',code:null,error:null,retryAt:null});
   }
   delete worker.contextResume;state.revision++;
  }
  await save(state);if(renewed)notify(state);return true;
 }
 return {get:async()=>view(await load()),assignment,authorize,trialStart:(account,requestId,issuedAt,only)=>serial(()=>trialStartInner(account,requestId,issuedAt,only)),trialDone:(module,owner,reason)=>serial(()=>trialDoneInner(module,owner,reason)),
  set:patch=>serial(()=>setInner(patch)),reconcile:()=>serial(reconcileInner),poll:tabId=>serial(()=>pollInner(tabId)),report:(tabId,msg)=>serial(()=>reportInner(tabId,msg)),repair:module=>serial(()=>repairInner(module)),replaceWorker:(module,options)=>serial(()=>replaceWorkerInner(module,options)),
  recordNotificationProgress:proof=>serial(()=>recordNotificationProgressInner(proof)),
  workspaceHello:proof=>serial(()=>workspaceHelloInner(proof)),
  removed:(tabId,info)=>serial(()=>removedInner(tabId,info)),replaced:(added,removed)=>serial(()=>replacedInner(added,removed)),updated:(tabId,change)=>serial(()=>updatedInner(tabId,change)),recover:options=>serial(()=>recoverInner(options)),
  focus:async module=>{const state=await load(),worker=state.workers[module];if(!worker||!Number.isInteger(worker.tabId))throw Error('工作页不存在，请先开启或恢复');await tabs.update(worker.tabId,{active:true});return {focused:true};}
 };
}
