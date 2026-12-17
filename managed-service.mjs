import './service-policy.js';
import './interaction-preferences.js';
import {ACTION_GATE_KEY} from './action-gate.mjs';
import {settledInlineReply} from './worker-repair.mjs';

export const SERVICE_KEY='xAssistantManagedServiceV1';
export const BOUNDARY_ALARM='x-assistant-service-boundary';
export const RESTART_ALARM='x-assistant-module-restart';
export const RESTART_DELAY=180000;
export const FOLLOWBACK_RESTART_DELAY=RESTART_DELAY;
const FOLLOWBACK_RATE_DELAY=30*60000;
const TAB_CLOSE_TIMEOUT_MS=5000;
const FOLLOWBACK_WATCHDOG_ERRORS=new Set(['WORKER_CREATE_FAILED','WORKER_DISCARDED','WORKER_UNRESPONSIVE','WORKER_NOT_READY','WORKER_CLOSED']);
// 回关只在重开解决不了的情况下保留原页：账号不对、未登录、手动暂停、平台关注上限。
// 页面跳走、残留草稿或弹窗、原页关不掉，都按其他模块一样强制重开。
const FOLLOWBACK_PRESERVE=new Set(['ACCOUNT_CHANGED','LOGIN_REQUIRED','MANUAL_PAUSE','FOLLOW_LIMIT']);
const MANUAL_ONLY=new Set(['ACCOUNT_CHANGED','ACCOUNT_MISMATCH','PAGE_CHANGED','MANUAL_PAUSE','LOGIN_REQUIRED',
 'AUTH','AUTH_FAILED','UNAUTHORIZED','FORBIDDEN','MISSING_KEY','RESIDUAL_DRAFT','RESIDUAL_POPUP',
 'SEND_UNKNOWN','WORKER_REPLACED','WORKER_REPLACING','WORKER_CLOSE_TIMEOUT','WORKER_CLOSE_UNCONFIRMED','WORKER_PROBE_TIMEOUT',
 'CONTEXT_RELOAD_REQUIRED','RECOVERY_EXHAUSTED','PLATFORM_REJECTED','POST_DUPLICATE','FOLLOW_LIMIT']);
// 四个模块（发帖、互动、回帖、回关）：报错满 3 分钟或点图标时，一律关闭原工作页、新开工作页继续运行。
// 草稿、弹窗、页面跳走、Ego 取消固定/关闭回执丢失等页面层面的问题不再让模块永久停住。
// 原页已离开 X，或浏览器重启后标签身份无法确认时，不关闭它（可能已是用户自己的页面），
// 只解除绑定，再新开工作页。只有在途/未确认的发送、账号/登录/鉴权问题和平台限流仍需等待或人工处理。
export const FORCE_RESTART=new Set(['posting','interaction','notifications','followback']);
const RESTART_RECOVERABLE=new Set(['RESIDUAL_DRAFT','RESIDUAL_POPUP','CLEANUP_FAILED','WORKER_REPLACED','WORKER_REPLACING',
 'WORKER_CLOSE_TIMEOUT','WORKER_CLOSE_UNCONFIRMED','WORKER_PROBE_TIMEOUT','WORKER_PROBE_FAILED','WORKER_REPAIR_FAILED',
 'WORKER_DRAINING','PAGE_CHANGED','PAGE_NOT_READY','CONTEXT_RELOAD_REQUIRED','RECOVERY_EXHAUSTED','POST_DUPLICATE','WATCHDOG_RESTART_FAILED']);
const PROBE_SKIPPABLE=new Set(['RESIDUAL_DRAFT','RESIDUAL_POPUP','PAGE_NOT_READY','WORKER_REPLACED','WORKER_PROBE_TIMEOUT','WORKER_PROBE_FAILED']);
const forced=module=>FORCE_RESTART.has(module);
// A review timeout leaves the target quarantined as unknown in the ledger, so
// the same like/reply/follow is never repeated; it no longer holds the page.
const reviewTimedOut=(module,run)=>['interaction','followback'].includes(module)&&run?.active===false&&run.phase==='stopped'&&
 !!run.runId&&run.resolution?.runId===run.runId&&run.resolution.outcome==='review_timeout';
const manualOnly=(module,code)=>MANUAL_ONLY.has(code)&&!(FORCE_RESTART.has(module)&&RESTART_RECOVERABLE.has(code));
const xOrBlank=url=>url==='about:blank'||/^https:\/\/x\.com(?:\/|$)/.test(url||'');
const missingTab=(error,id)=>new RegExp('^No tab with id: '+id+'[.]?$','i').test(error?.message||'');
export const WATCHDOG_ALARM='x-assistant-service-watchdog';
const MODULES=['posting','interaction','notifications','followback'];
const SEARCH_KEY='xAssistantFriendSearchV1',prefs=globalThis.XAssistantInteractionPrefs;
const validAccount=value=>/^\/[A-Za-z0-9_]{1,15}$/.test(value||'')?value.toLowerCase():null;
const uncertain=state=>['submitting','unknown','deleting'].includes(state?.phase);
const needsReview=state=>state?.phase==='unknown'||(!state?.active&&uncertain(state));
const failure=(code,message)=>Object.assign(Error(message),{code});
const ownedPin=w=>Number.isInteger(w?.tabId)&&w.pinnedByService===w.tabId&&!!w.token;
// A failed remove may leave our previously pinned tab detached. A timeout
// alone never proves that *we* unpinned it (especially on pre-upgrade tabs).
function pinChanged(w,tab,account){
 const d=w.detachedByService;
 if(!d)return tab.pinned?(!ownedPin(w)||w.tabId!==tab.id):ownedPin(w);
 return !ownedPin(w)||w.unverifiedTab||tab.pinned!==false||w.tabId!==tab.id||
  d.id!==tab.id||d.windowId!==tab.windowId||d.url!==tab.url||
  !d.documentId||d.documentId!==w.documentId||d.account!==account;
}
const unsettled=run=>uncertain(run)||!!(run?.submittedAt&&!['confirmed','rejected','following'].includes(run.receipt?.kind)&&
 !(run.runId&&run.resolution?.runId===run.runId&&run.resolution.outcome&&run.resolution.outcome!=='review_timeout'));
const stoppedMention=run=>run?.active===false&&run.phase==='stopped'&&run.lastIssue?.code==='SEND_UNKNOWN'&&unsettled(run);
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
export function createManagedService({read,write,tabs,alarms,runtimeFor,retireMissingRun,prepareWorkerRepair,expireFollowbackReview,expireInteractionReview,quarantineStoppedMention,tabCloseTimeout=TAB_CLOSE_TIMEOUT_MS,beforeWorkerRestart=async()=>{},canRecoverPosting=async()=>false,postingReady=async()=>true,now=Date.now,uuid=()=>crypto.randomUUID(),policy=globalThis.XAssistantServicePolicy}){
 let queue=Promise.resolve(),watchdogArmed=false;
 const serial=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 // Profiles without a preference used to run the 30 s poll but never arm a restart.
 // Default recovery on for selected modules only; preserve an explicit opt-out.
 const normalize=raw=>({...raw,restartOnFailure:raw?.restartOnFailure!==false,enabled:raw?.enabled===true,account:validAccount(raw?.account),revision:Number.isInteger(raw?.revision)&&raw.revision>=0?raw.revision:0,selected:{posting:raw?.selected?.posting===true,interaction:raw?.selected?.interaction===true,notifications:raw?.selected?.notifications===true,followback:raw?.selected?.followback===true},workers:Object.fromEntries(MODULES.filter(module=>raw?.workers?.[module]&&typeof raw.workers[module]==='object').map(module=>[module,raw.workers[module]]))});
 // Search is a separate preference, not an implicit interaction-module switch.
 // The preference chooses a source; it never disables the interaction module.
 const load=async()=>{const [raw,search]=await Promise.all([read(SERVICE_KEY),read(SEARCH_KEY)]);return {...normalize(raw),searchEnabled:search!==false};};
 const save=async state=>{const {searchEnabled,...persisted}=state;await write(SERVICE_KEY,persisted);return state;};
 // Account-scoped failure history outlives worker tokens, switches and extension restarts.
 const replyRecovery=state=>state.notificationsRecovery?.[state.account]||{};
 const recoveryDeadline=state=>Math.max(Number(replyRecovery(state).notBefore)||0,Number(replyRecovery(state).rateLimitedUntil)||0);
 const postingRateDeadline=state=>Number(state.postingRateLimits?.[state.account]?.until)||0;
 // A manual replacement changes the page, not a platform-imposed deadline.
 const platformDeadline=(state,module,w)=>Math.max(Number(w.manualRateUntil)||0,
  module==='posting'?postingRateDeadline(state):0,
  module==='notifications'?Number(replyRecovery(state).rateLimitedUntil)||0:0,
  w.retryReason==='rate_limit'||['RATE_LIMIT','FOLLOW_RATE_LIMIT'].includes(w.code)?Number(w.retryAt)||0:0);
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
  for(const mod of MODULES){const r=await runtimeFor(mod);if(r?.active||needsReview(r)||mod==='notifications'&&stoppedMention(r))throw Error('仍有运行中或待核对模块，不能开始单轮试跑');}
  if(!fresh())throw failure('TRIAL_REQUEST_EXPIRED','启动请求过期，未开启任务');
  const old=state.workers;state.workers={...old};
  for(const module of MODULES)if(selected[module]){
   if(ownedPin(old[module]))state.workers[module]=retainPins({[module]:old[module]})[module];
   else delete state.workers[module];
  }
  state.trial={id:uuid(),requestId,startedAt:now(),expiresAt:now()+30*60000,pending:{interaction:selected.interaction,notifications:selected.notifications},results:{},previousSelected:{...state.selected}};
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
  else if(worker.pendingPin)reason=worker.code||'WORKER_REPLACING';
  else if(!policy.isModuleWorking(module,now()))reason='OUTSIDE_WORKING_HOURS';
  else if(worker.manualRateUntil>now())reason='RETRY_WAIT';
  else if((module==='followback'&&worker.followbackRestart)||(state.restartOnFailure===true&&worker.restartAt))reason='RETRY_WAIT';
  else if(module==='followback'&&worker.status==='blocked'&&FOLLOWBACK_PRESERVE.has(worker.code))reason=worker.code;
  else if(needsReview(runtime)||module==='notifications'&&stoppedMention(runtime))reason='SEND_UNKNOWN';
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
  if(!worker||worker.tabId!==tabId)throw failure('NOT_MANAGED_WORKER','请从悬浮窗开启对应模块，当前页面不是此模块工作页');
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
  const deadlines=MODULES.filter(m=>state.restartOnFailure===true&&state.selected[m]&&policy.isModuleWorking(m,now())).map(m=>state.workers[m]?.restartAt).filter(Number.isFinite);
  for(const m of MODULES)if(state.selected[m]&&state.workers[m]?.manualRateUntil>now())deadlines.push(state.workers[m].manualRateUntil);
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
 async function createWorker(state,module,{holdUntil=0}={}){
  // Never overwrite a live ID, including after a failed lookup on a review path.
  if(Number.isInteger(state.workers[module]?.tabId))
   throw failure('WORKER_CLOSE_UNCONFIRMED','旧工作页未确认关闭，未创建新页');
  const parked=holdUntil>now();
  if(!parked&&module==='posting'&&postingRateDeadline(state)>now()){
   const worker=state.workers[module]||{tabId:null,token:uuid(),awaitingInitialPage:true};
   Object.assign(worker,{status:'retrying',code:'RATE_LIMIT',retryReason:'rate_limit',retryAt:postingRateDeadline(state)});
   state.workers[module]=worker;await save(state);return worker;
  }
  if(!parked&&module==='notifications'&&(replyRecovery(state).circuitOpen||recoveryDeadline(state)>now())){
   const worker=state.workers[module]||{tabId:null,token:uuid(),awaitingInitialPage:true};
   Object.assign(worker,{status:replyRecovery(state).circuitOpen?'blocked':'retrying',code:replyRecovery(state).circuitOpen?'RECOVERY_EXHAUSTED':'RETRY_WAIT',retryAt:recoveryDeadline(state)});
   state.workers[module]=worker;await save(state);return worker;
  }
  // A blank tab cannot execute extension content scripts before ownership is persisted.
  const previous=state.workers[module],token=uuid(),worker={autoRecoveryTimes:previous?.autoRecoveryTimes||[],tabId:null,token,status:'starting',error:null,code:null,retryAt:null,retryAttempts:0,createdAt:now(),lastSeen:0};
  if(parked)Object.assign(worker,{manualRateUntil:holdUntil,retryAt:holdUntil,retryReason:'rate_limit',code:'RATE_LIMIT'});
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
  }catch(error){
   worker.status='blocked';worker.code='WORKER_CREATE_FAILED';worker.error=error.message||'工作页创建失败';
   armRestart(state,module,worker,await runtimeFor(module));await save(state);
  }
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
  if(['blocked','missing','retrying','error'].includes(worker.status))return true;
  if(!run?.active&&['running','stopped'].includes(worker.status)&&(run?.error||worker.error||run?.phase==='error'||worker.status==='running'&&run?.phase==='stopped'))return true;
  return worker.status==='starting'&&now()-worker.createdAt>=120000||
   run?.active&&worker.lastSeen>0&&now()-worker.lastSeen>=180000;
 }
 function restartable(state,module,w,run){
  if(!w||!state.enabled||!state.selected[module]||state.restartOnFailure!==true||state.trial)return false;
  if(module==='followback'&&(w.followbackRestart||FOLLOWBACK_PRESERVE.has(w.code)))return false;
  const force=forced(module,w);
  if(uncertain(run)||w.pendingPin||!force&&w.contextReloadRequired||manualOnly(module,w.code)||!force&&module==='notifications'&&replyRecovery(state).circuitOpen)return false;
  if(module==='notifications'&&stoppedMention(run))return false;
  if(platformDeadline(state,module,w)>now()||w.status==='retrying'&&w.retryReason==='rate_limit')return false;
  if(run?.account&&validAccount(run.account)!==state.account)return false;
  return stoppedUnexpectedly(w,run);
 }
 function armRestart(state,module,w,run){
  if(!restartable(state,module,w,run)){
   if(!w?.restartAt)return false;
   delete w.restartAt;delete w.failureSince;return true;
  }
  if(w.restartAt)return false;
  w.failureSince=now();w.restartAt=w.failureSince+(module==='followback'?FOLLOWBACK_RESTART_DELAY:RESTART_DELAY);
  return true;
 }
 async function boundedTab(work,code,message){
  let timer;
  try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(failure(code,message)),tabCloseTimeout);
  })]);}finally{clearTimeout(timer);}
 }
 // The old isolated world is gone after an update. Revoke its token, not its
 // ownership record: the next start must drain this pin before creating one.
 function retainPins(workers){
  const retained={};
  for(const [module,w] of Object.entries(workers))if(ownedPin(w)){
   retained[module]={...w,token:uuid(),pendingPin:true,status:'blocked',code:'WORKER_REPLACING',
    error:'等待核对旧固定工作页',restartAt:null,failureSince:null};
  }
  return retained;
 }
 async function assertNoSubmission(module,run){
  const holder=(await read(ACTION_GATE_KEY))?.holder;
  if(unsettled(run)&&!reviewTimedOut(module,run)||holder&&holder.module===module)
   throw failure('SEND_UNKNOWN','原页有在途或待核对操作，保留原页且不开新页');
 }
 async function getTab(id){
  if(!Number.isInteger(id))return null;
  try{
   const t=await boundedTab(()=>tabs.get(id),'WORKER_PROBE_TIMEOUT','核对旧工作页超时');
   if(t?.id!==id)throw failure('WORKER_CLOSE_UNCONFIRMED','无法确认旧标签状态，未另开页面');
   return t;
  }catch(e){if(!missingTab(e,id))throw e;return null;}
 }
 // A 6.29 mention may be stopped yet carry an unconfirmed click and a
 // tombstoned pendingPin. A reload must never open, navigate or close tabs.
 // Retire that pin only with both browser proof and a durable per-item hold.
 async function recoverClosedMention(state){
  const w=state.workers.notifications;
  if(!quarantineStoppedMention||!w||state.trial||platformDeadline(state,'notifications',w)>now())return;
  const r=await runtimeFor('notifications');
  if(!stoppedMention(r)||!Number.isInteger(r.owner)||r.owner!==(w.tabId??w.closedTabId)||
     r.account!==state.account||Object.entries(state.workers).some(([m,v])=>m!=='notifications'&&v.tabId===r.owner))return;
  try{if(await getTab(r.owner))return;}catch{return;} // a failed lookup is not absence
  if(!await quarantineStoppedMention(r,state.account,now()))return;
  lifecycle(state,'notifications','mention_held',w);
  delete state.workers.notifications;
 }
 async function closeOwnedTab(tab,state,module,worker,run,settledReply=null){
  const tabId=tab.id,force=forced(module,worker);
  if(Number.isInteger(tab.windowId)&&typeof tabs.query==='function'){
   const siblings=await boundedTab(()=>tabs.query({windowId:tab.windowId}),'WORKER_PROBE_TIMEOUT','核对窗口超时，请稍后重试');
   if(!siblings.some(t=>t.id!==tabId&&t.windowId===tab.windowId)){
    if(!force)throw failure('WORKER_CLOSE_UNCONFIRMED','这是此窗口的最后一个标签，请先打开一个普通标签再重试');
    // Keep the window alive: closing its last tab would close the window.
    try{await boundedTab(()=>tabs.create({windowId:tab.windowId,active:false}),'WORKER_CLOSE_TIMEOUT','新建占位标签超时');}catch{}
   }
  }
  if(force)return forceCloseTab(tab,state,module,worker,run);
  // Ego may keep the sidebar shortcut when a pinned tab is closed directly.
  // Detach just this verified worker, then check the same tab before removing it.
  if(tab.pinned){
   let unpinError;
   try{await boundedTab(()=>tabs.update(tabId,{pinned:false}),'WORKER_CLOSE_TIMEOUT','取消固定超时，未另开工作页');}
   catch(e){unpinError=e;}
   const detached=await getTab(tabId);
   if(!detached)return;
   if(unpinError)throw failure(unpinError.code==='WORKER_CLOSE_TIMEOUT'?'WORKER_CLOSE_TIMEOUT':'WORKER_CLOSE_UNCONFIRMED',
    '取消固定未获确认，请核对原页后重试');
   if(detached.pinned!==false||detached.windowId!==tab.windowId||detached.url!==tab.url||
      detached.pendingUrl&&detached.pendingUrl!==detached.url)
    throw failure('WORKER_CLOSE_UNCONFIRMED','未能确认原工作页已取消固定或页面已变化，未另开工作页');
   if(ownedPin(worker)&&worker.tabId===tabId&&worker.documentId&&Number.isInteger(tab.windowId)&&tab.url!=='about:blank'){
    worker.detachedByService={id:tabId,windowId:tab.windowId,url:tab.url,documentId:worker.documentId,account:state.account};
    await save(state);
   }
  }
  if(worker.detachedByService){
   // Detaching can activate the tab. Recheck the live document, drafts and
   // submission gate after that boundary, including on a later manual retry.
   const current=await getTab(tabId);
   if(!current)return;
   if(pinChanged(worker,current,state.account)||current.pendingUrl&&current.pendingUrl!==current.url)
    throw failure('WORKER_REPLACED','取消固定后页面已变化，保留原页');
   await boundedTab(()=>prepareWorkerRepair(current,state.account,{module,replaceTab:true,documentId:worker.documentId,settledReply}),
    'WORKER_PROBE_TIMEOUT','旧工作页复核超时，保留原页');
   const latest=await runtimeFor(module);
   await assertNoSubmission(module,latest);
   if(['active','phase','runId','owner','account','documentId','revision'].some(key=>latest?.[key]!==run?.[key]))
    throw failure('WORKER_REPLACED','取消固定后任务状态已变化，保留原页');
   const finalTab=await getTab(tabId);
   if(!finalTab)return;
   if(pinChanged(worker,finalTab,state.account)||finalTab.pendingUrl&&finalTab.pendingUrl!==finalTab.url)
    throw failure('WORKER_REPLACED','关闭前工作页已切换，保留原页');
  }
  // onRemoved runs behind this queue. A lost remove response is common in
  // Ego; never remove twice or open a replacement without positive readback.
  let timedOut=false;
  try{await boundedTab(()=>tabs.remove(tabId),'WORKER_CLOSE_TIMEOUT','关闭旧工作页超时');}
  catch(e){timedOut=e.code==='WORKER_CLOSE_TIMEOUT';}
  for(const delay of [0,100,300]){
   if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
   let current;
   try{current=await getTab(tabId);}
   catch{throw failure('WORKER_CLOSE_UNCONFIRMED','旧工作页关闭状态无法核实，请检查原页后重试');}
   if(!current)return;
   if(current.pinned||current.windowId!==tab.windowId||current.url!==tab.url||current.pendingUrl)break;
  }
  throw failure(timedOut?'WORKER_CLOSE_TIMEOUT':'WORKER_CLOSE_UNCONFIRMED',
   '旧工作页仍在，请检查该页是否有草稿或离开提示，处理后再点重开');
 }
 // Posting/replies: close our own worker tab even if Ego drops the unpin or
 // remove response, moves the tab to another window, or reports a stale pin.
 // Tab IDs are never reused within one browser session, so the ID plus the
 // revoked token is the ownership proof. The send gate is still checked last.
 async function forceCloseTab(tab,state,module,worker,run){
  const tabId=tab.id,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const look=async()=>{try{return await getTab(tabId);}catch{return undefined;}}; // undefined = unknown, null = gone
  const latest=await runtimeFor(module);
  await assertNoSubmission(module,latest);
  if(uncertain(latest))throw failure('SEND_UNKNOWN','原页有待核对的发送结果，保留原页且不开新页');
  if(tab.pinned){
   // Best effort only: Ego may keep a sidebar shortcut for a pinned tab.
   try{await boundedTab(()=>tabs.update(tabId,{pinned:false}),'WORKER_CLOSE_TIMEOUT','取消固定超时');}catch{}
  }
  let current=await look();
  if(current===null)return;
  if(current&&!xOrBlank(current.url)&&!xOrBlank(current.pendingUrl))
   throw failure('WORKER_REPLACED','原工作页已离开 X，可能被改作他用，保留原页');
  delete worker.detachedByService;
  for(const attempt of [0,1,2]){
   if(attempt===2&&typeof tabs.discard==='function'){
    // A page that keeps a leave prompt can block a plain remove. Discarding
    // drops the page without running its unload handlers.
    try{await boundedTab(()=>tabs.discard(tabId),'WORKER_CLOSE_TIMEOUT','释放旧工作页超时');}catch{}
   }
   try{await boundedTab(()=>tabs.remove(tabId),'WORKER_CLOSE_TIMEOUT','关闭旧工作页超时');}catch(e){if(missingTab(e,tabId))return;}
   for(const delay of [0,150,350,700,1200]){
    if(delay)await sleep(delay);
    current=await look();
    if(current===null)return;
   }
  }
  throw failure('WORKER_CLOSE_UNCONFIRMED','旧工作页暂未关闭，3 分钟后自动再试');
 }
 async function restartFailedWorker(state,module,worker){
  try{
   // Same ownership, draft and receipt checks as a click. Reuse the current
   // serialized state so two failures in the same poll cannot clobber each other.
   await replaceWorkerInner(module,{account:state.account,token:worker.token},state);
  }catch(e){
   const current=state.workers[module]||worker;
   if(e.code==='NO_REPAIR_NEEDED'){
    delete current.restartAt;delete current.failureSince;
   }else{
    Object.assign(current,{status:'blocked',code:e.code||'WATCHDOG_RESTART_FAILED',error:e.message});
    delete current.restartAt;delete current.failureSince;
    armRestart(state,module,current,await runtimeFor(module));
    lifecycle(state,module,'watchdog_restart_failed',current,{code:current.code,error:e.message});
   }
   await save(state);
  }
 }
 // A reported followback failure closes only the owned, proven safe tab.
 // Persist the revoked token before removal so an old report or wake cannot write.
 async function closeFailedFollowback(state,worker,run){
  const id=worker.tabId;
  if(!Number.isInteger(id))return;
  try{
   const tab=await getTab(id);
   if(tab){
    if(run?.active&&(run.owner!==id||validAccount(run.account)!==state.account))
     throw failure('FOLLOWBACK_CLOSE_FAILED','原回关任务的归属未确认，保留原页');
    // Not provably ours any more (left X, another module, ID after a browser
    // restart): leave that page alone and open a fresh follow-back page.
    const foreign=tab.id!==id||worker.unverifiedTab||Object.entries(state.workers).some(([m,w])=>m!=='followback'&&w.tabId===id)||
     !xOrBlank(tab.url)&&!xOrBlank(tab.pendingUrl);
    await assertNoSubmission('followback',await runtimeFor('followback'));
    if(foreign){
     lifecycle(state,'followback','failure_tab_released',worker,{url:String(tab.url||'').slice(0,120)});
     worker.tabId=null;delete worker.closedTabId;delete worker.detachedByService;delete worker.pinnedByService;
     worker.retryAt=Math.max(worker.retryAt,now()+(worker.retryReason==='rate_limit'?FOLLOWBACK_RATE_DELAY:FOLLOWBACK_RESTART_DELAY));
     return;
    }
    if(prepareWorkerRepair&&tab.url!=='about:blank'&&!tab.discarded){
     try{
      await boundedTab(()=>prepareWorkerRepair(tab,state.account,{module:'followback',replaceTab:true,documentId:worker.documentId}),
       'WORKER_PROBE_TIMEOUT','回关工作页核对超时');
     }catch(e){if(e.code==='ACCOUNT_CHANGED')throw e;}
    }
    try{await beforeWorkerRestart(tab,state.account,{module:'followback'});}catch{}
    const latest=await runtimeFor('followback');
    await assertNoSubmission('followback',latest);
    const checked=await tabs.get(id);
    if(checked.id!==id)throw failure('FOLLOWBACK_CLOSE_FAILED','原回关工作页身份变化，保留原页');
    await closeOwnedTab(checked,state,'followback',worker,run);
   }
  }catch(e){
   if(!missingTab(e,id)){
    Object.assign(worker,{status:'blocked',followbackRestart:false,code:FOLLOWBACK_PRESERVE.has(e.code)?e.code:'FOLLOWBACK_CLOSE_FAILED',error:e.message||'原回关工作页未确认关闭'});
    return;
   }
  }
  worker.closedTabId=id;worker.tabId=null;delete worker.detachedByService;
  worker.retryAt=Math.max(worker.retryAt,now()+(worker.retryReason==='rate_limit'?FOLLOWBACK_RATE_DELAY:FOLLOWBACK_RESTART_DELAY));
  lifecycle(state,'followback','failure_tab_closed',worker,{retryAt:worker.retryAt,code:worker.code});
 }
 async function deferFollowbackRestart(state,worker,run,{code,message,rate=false,reportedAt=0}={}){
  if(!rate){
   // Keep the old page available for inspection during the countdown. Manual
   // restart and the alarm use the same close → verify → create transaction.
   Object.assign(worker,{status:'blocked',code:code||'WORKER_ERROR',error:message||'回关工作页异常'});
   armRestart(state,'followback',worker,run);
   state.revision++;await save(state);return;
  }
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
   if(wanted&&module==='notifications'&&stoppedMention(runtime)){
    const error='上次提及回复待核对；点击重开仅隔离这一条，不会重发';
    if(!worker||worker.status!=='blocked'||worker.code!=='SEND_UNKNOWN'||worker.error!==error||worker.restartAt){
     state.workers[module]=Object.assign(worker||{tabId:null,token:uuid()},
      {status:'blocked',code:'SEND_UNKNOWN',error,retryAt:null,restartAt:null,failureSince:null});
     changed=true;
    }
    continue;
   }
   // A late, exact readback can settle a stopped inline reply. Never treat a
   // residual draft alone as a restart signal. All normal pin checks still run.
   const reviewReply=wanted&&module==='notifications'&&worker?.status==='blocked'&&worker.code==='RESIDUAL_DRAFT'&&
    !state.trial&&state.restartOnFailure&&!worker.contextReloadRequired&&!(worker.draftRecheckAt>now())&&
    !unsettled(runtime)&&await settledInlineReply(read,state.account,worker,runtime);
   if(worker?.pendingPin||reviewReply){
    const pinRetry=FORCE_RESTART.has(module)&&RESTART_RECOVERABLE.has(worker.code)&&!(worker.pinRetryAt>now());
    if(!wanted||!reviewReply&&worker.code!=='WORKER_REPLACING'&&!pinRetry||worker.pinRetryAt>now()||runtime?.active||unsettled(runtime)||
       platformDeadline(state,module,worker)>now()||
       module==='notifications'&&(replyRecovery(state).circuitOpen||recoveryDeadline(state)>now()))continue;
    try{
     await replaceWorkerInner(module,{account:state.account,token:worker.token},state,true,!!reviewReply);
    }catch(e){
     const current=state.workers[module];
     if(reviewReply&&current===worker){
      // A user edit, a new attachment or a navigation must still block closure.
      current.draftRecheckAt=now()+30000;
     }else if(current?.pendingPin){
      Object.assign(current,{status:'blocked',code:e.code||'WORKER_CLOSE_UNCONFIRMED',error:e.message});
      if(FORCE_RESTART.has(module))current.pinRetryAt=now()+RESTART_DELAY;
      lifecycle(state,module,'pin_retained',current,{code:current.code});
     }
    }
    changed=true;continue;
   }
   // The replacement already exists. Do not send it through automatic
   // close/reopen, retry or startup-timeout paths while it waits for permission.
   if(worker?.manualRateUntil){
    if(worker.manualRateUntil>now())continue;
    delete worker.manualRateUntil;
    if(worker.code==='RATE_LIMIT')Object.assign(worker,{code:null,retryAt:null,retryReason:null,createdAt:now()});
    changed=true;
   }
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
    if(!worker.restartAt&&!uncertain(runtime)&&(worker.status==='retrying'||FOLLOWBACK_WATCHDOG_ERRORS.has(worker.code)||silentlyFailed)){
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
    if(worker.status==='blocked'&&FOLLOWBACK_PRESERVE.has(worker.code))continue;
   }
   if(module==='interaction'&&needsReview(runtime)){
    if(await expireInteractionReview?.(runtime,state.account,now())){
     // The target stays quarantined as unknown, so nothing is re-sent. Drain the
     // old pin through the forced restart (draft saved, send gate checked).
     if(ownedPin(worker)){
      state.workers[module]=retainPins({interaction:worker}).interaction;
      changed=true;continue;
     }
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
   if(worker){
    changed=armRestart(state,module,worker,runtime)||changed;
    if(worker.restartAt){
     if(now()>=worker.restartAt){await restartFailedWorker(state,module,worker);changed=true;}
     continue;
    }
   }
   if(needsReview(runtime)){
    if(module==='followback'){
     let review=worker;
     if(!tab&&Number.isInteger(worker?.tabId))continue;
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
 // Run a single read/modify/write inside the worker queue, never a stale
 // four-key snapshot from the page. Old off-state selections stay dormant.
 async function setModuleInner(module,on,account){
  if(!MODULES.includes(module)||typeof on!=='boolean')throw Error('模块开关参数无效');
  const state=await load();
  if(on&&!validAccount(account))throw Error('请先确认当前 X 登录账号');
  if(state.enabled&&state.account&&account&&validAccount(account)!==state.account)
   throw failure('ACCOUNT_CHANGED','工作账号已变化，请刷新页面确认');
  if((state.enabled&&state.selected[module])===on)return view(state);
  if(state.trial){
   if(on)throw Error('正在单轮试跑，请结束后再开启其他模块');
   finishTrial(state,module,'手动停止单轮试跑');
   await save(state);return reconcileInner();
  }
  if(!state.enabled)for(const name of MODULES)state.selected[name]=false;
  // An explicit enable should not recycle a tombstone left by a closed
  // replies tab. No background auto-start, no unreviewed run retirement.
  if(on&&module==='notifications'&&state.account===validAccount(account))await recoverClosedMention(state);
  const old=state.workers[module];
  if(on&&module==='notifications'&&old?.status==='missing'&&old.code==='WORKER_CLOSED'&&
     old.tabId==null&&Number.isInteger(old.closedTabId)&&state.account===validAccount(account)&&
     !old.contextReloadRequired&&!replyRecovery(state).circuitOpen&&platformDeadline(state,module,old)<=now()){
   const run=await runtimeFor(module);
   if(!run||run.active===false&&run.phase==='stopped'&&run.owner===old.closedTabId&&validAccount(run.account)===state.account&&
     (!run.submittedAt||run.receipt?.kind==='confirmed'||run.resolution?.runId&&run.resolution.runId===run.runId&&run.resolution.outcome)){
    lifecycle(state,module,'manual_reopen_missing',old);
    delete state.workers[module];
   }
  }
  return setInner({selected:{[module]:on},...(on?{enabled:true,account}:{})},state);
 }
 async function setInner(patch,loaded){
  const state=loaded||await load();
  const wasPosting=state.enabled&&state.selected.posting;
  if(state.trial){
   if(patch.enabled!==false)throw Error('单轮试跑中；请先关闭服务再修改配置');
   for(const m of ['interaction','notifications'])finishTrial(state,m,'手动停止单轮试跑');
  }
  if(patch.selected!==undefined){
   if(!patch.selected||typeof patch.selected!=='object'||Array.isArray(patch.selected)||Object.keys(patch.selected).some(k=>!MODULES.includes(k)))throw Error('模块选项无效');
   for(const [name,value] of Object.entries(patch.selected)){if(typeof value!=='boolean')throw Error('模块选项必须为开或关');state.selected[name]=value;}
  }
  if(patch.enabled!==undefined&&typeof patch.enabled!=='boolean')throw Error('服务状态无效');
  if(patch.account!==undefined&&patch.enabled!==false){
   const account=validAccount(patch.account);if(!account)throw Error('请在已登录的 X 页面开启灯神');
   if(state.enabled&&state.account&&state.account!==account)throw failure('ACCOUNT_CHANGED','请先停止运行中的模块，再切换工作账号');
   if(state.account&&state.account!==account){
    if(stoppedMention(await runtimeFor('notifications')))throw failure('SEND_UNKNOWN','请在原账号处理待核对的回帖，再切换账号');
    // Retire ownership rather than turning an old account page into a new account worker.
    for(const module of MODULES){
     const prior=state.workers[module];
     if((await runtimeFor(module))?.active)throw Error('旧账号任务尚未结束，请稍候');
     if(!ownedPin(prior))continue;
     try{await tabs.get(prior.tabId);}catch(e){if(missingTab(e,prior.tabId))continue;throw e;}
     throw failure('ACCOUNT_CHANGED','请先核对并关闭旧账号的固定工作页，再切换账号');
    }
    state.workers={};
   }
   state.account=account;
  }
  if(patch.enabled===true&&!validAccount(state.account))throw Error('请先确认当前 X 登录账号');
  if(patch.enabled!==undefined)state.enabled=patch.enabled;
  // The shared scheduler exists only while at least one module is on.
  if(!MODULES.some(name=>state.selected[name]))state.enabled=false;
  if(!wasPosting&&state.enabled&&state.selected.posting&&!await postingReady())throw failure('POST_LIBRARY_EMPTY','发帖文案库为空，请先在设置中添加文案');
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
  if(!worker||worker.pendingPin||worker.tabId!==tabId||worker.token!==msg.token)throw failure('WORKER_REPLACED','旧工作页报告已忽略');
  if(!['running','stopped','blocked','error'].includes(msg.status))throw Error('工作页状态无效');
  worker.lastSeen=now();
  if(msg.status==='running'){
   const permit=assignmentFrom(state,msg.module,worker,await runtimeFor(msg.module));
   if(!permit.shouldRun)throw failure(permit.reason,'当前模块未获运行许可');
   delete worker.manualRateUntil;delete worker.retryReason;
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
     const held=FOLLOWBACK_PRESERVE.has(msg.code)?msg.code:classification.reason==='authentication'?'LOGIN_REQUIRED':
      classification.reason==='platform_restriction'?'FOLLOW_LIMIT':classification.reason==='draft'?'RESIDUAL_DRAFT':'FOLLOWBACK_CLOSE_FAILED';
     Object.assign(worker,{status:'blocked',error:message,code:held,retryAt:null});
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
  if(msg.status==='running'){delete worker.restartAt;delete worker.failureSince;}
  else armRestart(state,msg.module,worker,await runtimeFor(msg.module));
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
  if(uncertain(runtime)||module==='notifications'&&stoppedMention(runtime))throw failure('SEND_UNKNOWN','请先核对上次发送记录，再恢复工作页');
  if(runtime?.active)throw Error('模块仍在运行或收尾，请先停止后恢复');
  if(state.enabled&&!desired(state,module))throw Error('请先启用这个模块');
  if(!state.enabled)return view(state);
  if(module==='followback'&&(old?.followbackRestart||old?.retryReason==='rate_limit')&&old.retryAt>now())throw failure('RETRY_WAIT','回关重启等待尚未结束，不会提前打开页面');
  if(module==='posting'&&(postingRateDeadline(state)>now()||old?.status==='retrying'&&Number(old.retryAt)>now()))throw failure('RETRY_WAIT','发帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&(Number(replyRecovery(state).rateLimitedUntil)||0)>now())throw failure('RETRY_WAIT','回帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&sameTabOnly&&recoveryDeadline(state)>now())throw failure('RETRY_WAIT','回帖恢复冷却尚未结束，不会提前重启或刷新页面');
  if(module==='notifications'&&sameTabOnly&&replyRecovery(state).circuitOpen)throw failure('RECOVERY_EXHAUSTED','连续恢复无进展，请检查原页后手动恢复');
  const tab=await getTab(old?.tabId);
  if(tab&&(old.detachedByService||ownedPin(old)&&pinChanged(old,tab,state.account)))
   throw failure('WORKER_REPLACED','原固定页已解除固定，请先核对，再从悬浮窗重开');
  if(old?.pendingPin&&tab)throw failure('WORKER_REPLACED','请核对原固定页后，从悬浮窗重启模块');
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
 // 先核对归属和草稿，再关旧页、创建新页。限流期限不因换页缩短。
 // 3 分钟看门狗也复用此安全检查。仅手动操作允许处理已中断的核对。
 async function replaceWorkerInner(module,{account,token,keepReplyTab=false,keepInteractionTab=false}={},watchdogState=null,drainingPin=false,reviewReply=false){
  if(!MODULES.includes(module))throw Error('模块无效');
  if(keepInteractionTab&&(module!=='interaction'||keepReplyTab||watchdogState))
   throw failure('WORKER_REPLACED','请从互动模块重新核对');
  const state=watchdogState||await load(),old=state.workers[module];let run=(await runtimeFor(module))||{};
  if(watchdogState&&!drainingPin&&!restartable(state,module,old,run))throw failure('NO_REPAIR_NEEDED','工作页已恢复或需要人工核对');
  if(!state.enabled||!desired(state,module)||state.trial&&!drainingPin)throw failure('SERVICE_PAUSED','请先在悬浮窗开启这个模块');
  if(!validAccount(account)||validAccount(account)!==state.account)throw failure('ACCOUNT_CHANGED','请在原账号登录后恢复');
  if(!token||old?.token!==token)throw failure('WORKER_REPLACED','工作页状态已变化，请核对后再点');
  const holdUntil=platformDeadline(state,module,old);
  // 互动和回关的未知结果：点击即视为核对超时。台账里仍记为未知，同一目标不会再发。
  let skipped=false;
  if(!watchdogState&&['interaction','followback'].includes(module)&&run.active===false&&run.phase==='unknown'){
   const expire=module==='interaction'?expireInteractionReview:expireFollowbackReview;
   const deadline=Date.parse(run.submittedAt||'')+(module==='interaction'?policy.INTERACTION_REVIEW_MS:policy.FOLLOWBACK_REVIEW_MS);
   skipped=!!await expire?.(run,state.account,Math.max(now(),deadline));
   if(skipped)run=(await runtimeFor(module))||{};
  }
  if(uncertain(run))throw failure('SEND_UNKNOWN','上次发送结果待核对，保留旧页且不会重发');
  // Re-read evidence rather than accepting a colour claimed by the page.
  const readIndicator=async current=>policy.moduleIndicator(module,state,current,
   current.active&&module!=='followback'?(await read('xAssistantAIStatusV2'))?.[module]:null,now());
  const indicator=await readIndicator(run);
  const failed=['waiting','fault'].includes(indicator.visual);
  if(!failed&&!skipped&&!drainingPin)
   throw failure('NO_REPAIR_NEEDED','工作页已恢复，无需重开');
  if(run.account&&validAccount(run.account)!==state.account)throw failure('ACCOUNT_CHANGED','原任务账号不一致，保留原工作页');
  const otherOwns=id=>Number.isInteger(id)&&Object.entries(state.workers).some(([name,w])=>name!==module&&w.tabId===id);
  const tab=await getTab(old.tabId);
  if(keepInteractionTab&&!tab?.discarded)throw failure('WORKER_REPLACED','原工作页状态已变化，请重新核对');
  const force=forced(module,old)&&!reviewReply&&!keepReplyTab;
  const settledReply=tab&&module==='notifications'&&!unsettled(run)&&
   (old.code==='RESIDUAL_DRAFT'||old.pendingPin)?await settledInlineReply(read,state.account,old,run):null;
  const onSettledTarget=settledReply&&new URL(tab.url).pathname.toLowerCase().replace(/\/$/,'')===settledReply.path;
  if(reviewReply&&(!onSettledTarget||!tab?.pinned||tab.discarded))
   throw failure('WORKER_REPLACED','原回复页已变化，保留原页');
  if(otherOwns(old.tabId))throw failure('WORKER_REPLACED','原标签已归其他模块，保留原页');
  const missingWorker=!tab&&(Number.isInteger(old.tabId)||old.status==='missing'||Number.isInteger(old.closedTabId));
  const settledHistory=run.active===false&&run.phase==='stopped'&&validAccount(run.account)===state.account&&
   (!run.submittedAt||['confirmed','rejected'].includes(run.receipt?.kind)||run.resolution?.runId&&run.resolution.runId===run.runId&&run.resolution.outcome);
  // A stopped historical run never grants ownership of its former tab. Only
  // old.tabId may close; if it is missing we keep history and create a new one.
  if(!(force&&!run.active)&&run.owner!=null&&!settledHistory&&(tab?run.owner!==old.tabId:!run.active&&run.owner!==old.tabId&&run.owner!==old.closedTabId))
   throw failure('WORKER_REPLACED','原任务归属不一致，保留原工作页');
  if(run.active){
   const ownedRun=Number.isInteger(run.owner)&&run.runId&&validAccount(run.account)===state.account&&!otherOwns(run.owner);
   const canStop=ownedRun&&typeof retireMissingRun==='function'&&
    (tab?failed&&run.owner===old.tabId:missingWorker&&!(await getTab(run.owner)));
   if(!canStop)throw failure('WORKER_DRAINING','模块仍在运行或收尾，保留原工作页');
  }
  // A recycled ID, a pin manually detached by the user or a different
  // document must never grant us permission to close a personal tab.
  let detailAuthor;
  const workRoute=value=>{
   try{
    const u=new URL(value);
    if(module==='notifications'&&stoppedMention(run)&&u.origin==='https://x.com'){
     const parent=u.pathname.match(/^\/([a-z0-9_]{1,15})\/status\/(\d+)\/?$/i);
     if(parent&&parent[2]===run.lastIssue.targetId){detailAuthor=parent[1].toLowerCase();return true;}
    }
    return u.origin==='https://x.com'&&(u.pathname==='/home'||u.pathname==='/search'||replyRoute(value,state.account)||policy.isFollowbackPage(value,state.account)||
     module==='interaction'&&/^\/[a-z0-9_]{1,15}\/status\/\d+\/?$/i.test(u.pathname));
   }catch{return false;}
  };
  let preserve=false;
  let release=false;
  if(tab&&force){
   // Our own worker tab: drafts, popups, an Ego-detached pin, a stale route or
   // a missing documentId no longer keep the module down. Only the send gate,
   // an unknown result and a different logged-in account still stop here.
   // A page that left X, or a tab ID not re-verified after a browser restart,
   // may now be the user's own page: keep it open, only drop our binding.
   release=tab.id!==old.tabId||!!old.unverifiedTab||!xOrBlank(tab.url)&&!xOrBlank(tab.pendingUrl);
   await assertNoSubmission(module,run);
   if(!release&&prepareWorkerRepair&&xOrBlank(tab.url)&&tab.url!=='about:blank'&&!tab.discarded){
    try{
     await boundedTab(()=>prepareWorkerRepair(tab,state.account,{module,replaceTab:true,documentId:old.documentId,settledReply}),
      'WORKER_PROBE_TIMEOUT','原工作页核对超时');
    }catch(e){
     if(e.code==='ACCOUNT_CHANGED')throw e;
     lifecycle(state,module,'forced_close_reason',old,{code:e.code||'PROBE_FAILED',error:String(e.message||'').slice(0,200)});
    }
   }
   // Keep a copy of any draft text before the page is closed.
   if(!release)try{await beforeWorkerRestart(tab,state.account,{module});}catch{}
   if(indicator.aiRetry&&!(await readIndicator(run)).aiRetry)throw failure('NO_REPAIR_NEEDED','AI 请求已恢复，无需重开');
  }else if(tab){
   const blank=old.code==='WORKER_CREATE_FAILED'&&tab.url==='about:blank'&&!tab.pendingUrl;
   if(tab.id!==old.tabId||old.unverifiedTab||tab.pendingUrl&&tab.pendingUrl!==tab.url)
    throw failure('WORKER_REPLACED','原工作页正在切换或身份未确认，请先查看工作页，核对后再试');
   const changedPin=pinChanged(old,tab,state.account);
   const offRoute=!blank&&old.pendingPin&&!workRoute(tab.url)&&!onSettledTarget;
   if(!blank&&(!/^https:\/\/x\.com\//.test(tab.url)||module==='posting'&&!homePostingTab(tab)||
       module==='followback'&&!policy.isFollowbackPage(tab.url,state.account)))
    throw failure('WORKER_REPLACED','原工作页已离开任务页面，请核对后手动关闭旧页，再点重开');
   if(changedPin||offRoute){
    const detail=/^https:\/\/x\.com\/[a-z0-9_]{1,15}\/status\/\d+\/?(?:[?#].*)?$/i.test(tab.url);
    const reason=changedPin?'原工作页已解除固定':'原工作页已切换到其他页面';
    if(watchdogState||module!=='notifications'||!old.pendingPin||!ownedPin(old)||old.detachedByService||
       !old.documentId||!run.documentId?.startsWith(old.documentId+':')||run.documentId!==old.workspaceIdentity||
       !settledHistory||!run.runId||run.owner!==tab.id||unsettled(run)||run.sending||run.pendingSend||run.claimPending||
       tab.discarded||blank||offRoute&&!detail||changedPin&&tab.pinned!==false)
     throw failure('WORKER_REPLACED',reason+'，请查看工作页，核对草稿后手动关闭旧页，再点重开');
    await assertNoSubmission(module,run);
    preserve=true;
   }
   if(keepReplyTab&&!preserve)throw failure('WORKER_REPLACED','工作页状态已变化，请重新核对');
   // A discarded pin cannot run the reader. Only an explicit manual retry can
   // retire its assignment. Do not navigate, unpin or close that document.
   const sleeping=module==='interaction'&&!watchdogState&&tab.discarded&&ownedPin(old)&&tab.pinned&&
    !old.detachedByService&&!blank&&workRoute(tab.url)&&!run.active&&!run.sending&&!run.pendingSend&&!run.claimPending&&
    (!run.runId||settledHistory)&&!['ACCOUNT_CHANGED','ACCOUNT_MISMATCH','LOGIN_REQUIRED','SEND_UNKNOWN'].includes(old.code);
   if(keepInteractionTab&&!sleeping)throw failure('WORKER_REPLACED','原互动页或任务状态已变化，请重新核对');
   if(sleeping){
    await assertNoSubmission(module,run);
    if(!keepInteractionTab)throw failure('INTERACTION_KEEP_TAB','原互动页已挂起。保留旧页并新开互动页？新页核对账号后才会继续。');
    preserve=true;
   }else if(!blank){
    if(!prepareWorkerRepair)throw failure('WORKER_PROBE_FAILED','无法核对原工作页，请检查后再试');
    if(onSettledTarget)await assertNoSubmission(module,run);
    await boundedTab(()=>prepareWorkerRepair(tab,state.account,{module,replaceTab:true,documentId:old.documentId,settledReply}),
     'WORKER_PROBE_TIMEOUT','原工作页核对超时，保留原页');
   }
   if(preserve&&!keepReplyTab&&!keepInteractionTab)throw failure('REPLY_KEEP_TAB',
    (changedPin?'原回帖页已解除固定。':'原回帖页停在其他帖子。')+'保留原标签页和固定状态，解除旧任务绑定，并新开一个回帖工作页继续运行？');
   if(watchdogState&&!drainingPin)await beforeWorkerRestart(tab,state.account,{module});
   if(indicator.aiRetry&&!(await readIndicator(run)).aiRetry)throw failure('NO_REPAIR_NEEDED','AI 请求已恢复，无需重开');
  }
  if((keepReplyTab||keepInteractionTab)&&!preserve)throw failure('WORKER_REPLACED','原工作页已变化，请重新核对');
  if(module==='notifications'&&!watchdogState&&stoppedMention(run)){
   // For a live page the same-account, same-document, no-draft preflight
   // above is mandatory. A stale closedTabId alone cannot prove it is gone.
   if(!Number.isInteger(run.owner)||otherOwns(run.owner)||run.owner!==(old.tabId??old.closedTabId)||
      (tab?!old.documentId||!ownedPin(old)||!run.documentId?.startsWith(old.documentId+':'):await getTab(run.owner))||
      !await quarantineStoppedMention?.(run,state.account,now(),detailAuthor))
    throw failure('SEND_UNKNOWN','尚不能确认待核对回复的归属或原页状态；保留记录，不重发');
   run=await runtimeFor(module);
   lifecycle(state,module,'mention_held',old);
  }
  const worker={...old,token:uuid(),status:'blocked',code:'WORKER_REPLACING',error:null};
  delete worker.restartAt;delete worker.failureSince;
  state.workers[module]=worker;state.revision++;await save(state);
  try{
   const latest=(await runtimeFor(module))||{};
   await assertNoSubmission(module,latest);
   if(uncertain(latest))throw failure('SEND_UNKNOWN','核对期间出现待核对的发送结果，保留原工作页');
   // The old page may stop itself once its token is revoked; that is expected.
   if(force)run=latest;
   else if(['active','phase','runId','owner','account','documentId','revision'].some(key=>latest[key]!==run[key]))
    throw failure('WORKER_REPLACED','核对期间原任务发生变化，保留原工作页');
   if(tab){
    if(typeof tabs.remove!=='function')throw Error('无法关闭旧工作页');
    const checked=await getTab(old.tabId);
    if(checked&&force&&release){
     lifecycle(state,module,'forced_release',old,{url:String(checked.url||'').slice(0,120)});
    }else if(checked&&force){
     if(checked.id!==tab.id)throw failure('WORKER_REPLACED','核对期间原工作页身份变化，保留原页');
     await closeOwnedTab(checked,state,module,worker,run,settledReply);
    }else if(checked){
     if(checked.id!==tab.id||checked.windowId!==tab.windowId||checked.url!==tab.url||checked.pendingUrl&&checked.pendingUrl!==checked.url||
        keepInteractionTab&&!checked.discarded||
        (preserve?checked.pinned!==tab.pinned:pinChanged(old,checked,state.account)))
      throw failure('WORKER_REPLACED','核对期间原工作页发生变化，保留原页');
     if(!preserve)await closeOwnedTab(checked,state,module,worker,run,settledReply);
    }
   }
   if(release){
    // Left open and no longer ours: forget it entirely.
    delete worker.closedTabId;delete worker.pinnedByService;
   }else if(preserve){
    lifecycle(state,module,keepInteractionTab?'retained_interaction_released':'retained_reply_released',old);
    delete worker.closedTabId;delete worker.pinnedByService;
   }else worker.closedTabId=old.tabId??old.closedTabId;
   worker.tabId=null;
   delete worker.pendingPin;delete worker.detachedByService;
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
  if(module==='notifications'&&!drainingPin)resetManualReplyRecovery(state);
  state.revision++;
  if(reviewReply)lifecycle(state,module,'settled_reply_skipped',old);
  else if(drainingPin)lifecycle(state,module,'retained_pin_replaced',old);
  else if(watchdogState)lifecycle(state,module,'watchdog_restart',old,{previousTabId:old.tabId,delayMs:RESTART_DELAY});
  else lifecycle(state,module,'manual_replace',old);
  const fresh=await createWorker(state,module,{holdUntil});
  if(!watchdogState){await planAlarms(state);notify(state);}
  if(fresh.code==='WORKER_CREATE_FAILED')throw failure(fresh.code,fresh.error);
  return view(state);
 }
 async function removedInner(tabId,info={}){
  const state=await load(),found=find(state,tabId);if(!found)return;
  const [module,worker]=found,run=await runtimeFor(module);
  if(worker.pendingPin&&!run?.active&&!unsettled(run)){
   lifecycle(state,module,'retained_pin_removed',worker);
   delete state.workers[module];state.revision++;await save(state);await planAlarms(state);notify(state);return;
  }
  await markMissing(state,module,worker,run,'tab_removed',{isWindowClosing:info.isWindowClosing===true});
  if(module==='followback'&&state.enabled&&state.selected.followback&&!state.trial&&!uncertain(run)&&!(worker.manualRateUntil>now())){
   await deferFollowbackRestart(state,worker,run,{code:worker.code,message:worker.error});
  }else armRestart(state,module,worker,run);
  state.revision++;await save(state);await planAlarms(state);notify(state);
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
  if(worker.pinnedByService===removedTabId&&tab.pinned){worker.pinnedByService=addedTabId;delete worker.documentId;}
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
   const pins=retainPins(state.workers);
   state.workers={...pins,...(notifications&&!pins.notifications?{notifications}:{}),...(keepPosting?{posting:keepPosting}:{}),...(keepFollowback?{followback}:{})};
  }
  for(const worker of Object.values(state.workers))if(!['blocked','missing','retrying'].includes(worker.status))worker.status='stopped';
  const reply=state.workers.notifications;
  if(clearWorkers&&Number.isInteger(reply?.tabId)&&!reply.pendingPin){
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
  if(clearWorkers)await recoverClosedMention(state);
  await save(state);await planAlarms(state);notify(state);return view(state);
 }
 async function workspaceHelloInner({tabId,identity,documentId=null}={}){
  const state=await load(),[module,worker]=find(state,tabId)||[];
  if(!worker||worker.pendingPin||worker.unverifiedTab||typeof identity!=='string'||!identity||identity.length>250||documentId!=null&&(typeof documentId!=='string'||!identity.startsWith(documentId+':')))return false;
  if(module!=='notifications'){
   if(worker.documentId!==documentId){worker.documentId=documentId;await save(state);}
   return true;
  }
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
  setModule:(module,on,account)=>serial(()=>setModuleInner(module,on,account)),
  set:patch=>serial(()=>setInner(patch)),reconcile:()=>serial(reconcileInner),poll:tabId=>serial(()=>pollInner(tabId)),report:(tabId,msg)=>serial(()=>reportInner(tabId,msg)),repair:module=>serial(()=>repairInner(module)),replaceWorker:(module,options)=>serial(()=>replaceWorkerInner(module,options)),
  recordNotificationProgress:proof=>serial(()=>recordNotificationProgressInner(proof)),
  workspaceHello:proof=>serial(()=>workspaceHelloInner(proof)),
  removed:(tabId,info)=>serial(()=>removedInner(tabId,info)),replaced:(added,removed)=>serial(()=>replacedInner(added,removed)),updated:(tabId,change)=>serial(()=>updatedInner(tabId,change)),recover:options=>serial(()=>recoverInner(options)),
  focus:async module=>{const state=await load(),worker=state.workers[module];if(!worker||!Number.isInteger(worker.tabId))throw Error('工作页不存在，请先开启或恢复');await tabs.update(worker.tabId,{active:true});return {focused:true};}
 };
}
