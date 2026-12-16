// Service worker entry: message routing and browser event wiring only.
// Logic lives in bg/: commands (serialized), replies/rewrite (network, never hold the queue).
import {BOUNDARY_ALARM,WATCHDOG_ALARM,RESTART_ALARM} from './managed-service.mjs';
import {directFollow} from './bg/direct-follow.mjs';
import {K,serial,errorResponse,fail,isPanel,isPage,log} from './bg/context.mjs';
import {managed} from './bg/services.mjs';
import {workspace,hello} from './bg/workspace.mjs';
import {forgetTab,stopTab} from './bg/ledgers.mjs';
import {COMMANDS,stopAll} from './bg/commands.mjs';
import {aiCheck,aiReply} from './bg/replies.mjs';
import {REWRITE} from './bg/rewrite.mjs';
import {recover} from './bg/recover.mjs';
import {checkLiveReply,reviewDeferred} from './bg/reply-readback.mjs';
import {autoReview,AUTO_REVIEW_ALARM} from './bg/auto-review.mjs';
import {requirePaid,requireAIKey,onMembershipLocked,onMembershipNotice,onMembershipConfirmed,operationPolicy,proRequest,membership} from './pro/runtime.mjs';
import {needsKey} from './pro/feature-policy.mjs';
import {getPostCopies} from './bg/copies.mjs';
import {createAnalyticsSync,ANALYTICS_ALARM} from './bg/analytics-sync.mjs';
import {cardRequest,showCard} from './bg/card.mjs';
import './workbench/background.mjs'; // AI 工作台：自带消息监听与定时器

async function handle(msg,sender){
 const panel=isPanel(sender),page=isPage(sender);
 if(!panel&&!page)throw fail('无效消息来源');
 if(msg.kind==='PING')return null;
 if(msg.kind==='WORKSPACE_HELLO'&&page)return hello(msg,sender);
 if(msg.kind==='STOP_ALL'&&panel)return stopAll(msg.reason==='update'?'安装更新前':'手动');
 const documentId=page&&(msg.kind!=='RUNTIME'||msg.action!=='get')?await workspace(msg,sender):null;
 const command=Object.hasOwn(COMMANDS,msg.kind)?COMMANDS[msg.kind]:null;
 if(!command||command.from==='panel'&&!panel||command.from==='page'&&!page)throw fail('未知或未授权命令');
 return command.run(msg,{sender,documentId,auth:{owner:sender.tab?.id,runId:msg.runId,documentId}});
}

const reply=(task,respond,toError=errorResponse)=>{
 let pending;try{pending=Promise.resolve(task());}catch(e){pending=Promise.reject(e);} // Queue synchronously, as received.
 pending.then(state=>respond({ok:true,state})).catch(e=>respond(toError(e)));
 return true;
};
const plainError=e=>({ok:false,error:e.message,code:e.code});
// A network outage never stops the modules while the last confirmed membership
// is usable (access.mjs). When that runs out, or renewal cannot be confirmed at
// expiry, the modules pause and resume once the server confirms membership.
// A definitive answer (refund, suspension, another browser…) stops them for good.
const LICENSE_WORDS={unbound:'此浏览器未开通',other_install:'授权在另一浏览器',expired:'授权已到期',suspended:'会员已停用',revoked:'授权已作废'};
const UNAVAILABLE_WORDS={offline:'连续 72 小时连不上会员核验',expiry:'会员到期时连不上服务器核对续费',clock:'本机时间被调早，需要联网核验会员'};
const licenseWhy=value=>value?.status==='unavailable'?UNAVAILABLE_WORDS[value.cause]||'暂时无法核验会员':
 value?.refunded?'会员已退款':LICENSE_WORDS[value?.status]||'授权验证未通过';
// Paused, not stopped: no definitive answer yet, or a subscription renewal is pending.
const resumable=value=>value?.status==='unavailable'||
 value?.status==='expired'&&value.refunded!==true&&['active','past_due'].includes(value.subscription?.state);
const RESUME_KEY='dengshenLicenseResumeV1',RESUME_MAX_MS=7*24*60*60_000;
const readResume=async()=>(await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY]||null;
const dropResume=()=>chrome.storage.local.remove(RESUME_KEY);
onMembershipLocked(value=>serial(async()=>{
 const service=await managed.get();
 if(!service.enabled){if(!resumable(value))await dropResume();return;}
 const pause=resumable(value)&&!service.trial;
 await stopAll(licenseWhy(value)+(pause?'，联网核验通过后自动继续':''));
 // The stop itself bumps the revision; any later manual change invalidates the resume.
 if(pause){const after=await managed.get();await chrome.storage.local.set({[RESUME_KEY]:{revision:after.revision,account:after.account,at:Date.now()}});}
 else await dropResume();
}).catch(console.error));
// Resume only the exact configuration that was paused, and only by this worker.
const resumeAfterLicense=value=>serial(async()=>{
 const marker=await readResume();if(!marker)return;
 if(value.status!=='active'){if(!resumable(value))await dropResume();return;}
 const service=await managed.get();
 if(service.enabled||service.trial||service.revision!==marker.revision||service.account!==marker.account||!(Date.now()-marker.at<RESUME_MAX_MS)){
  await dropResume();return;
 }
 await dropResume();
 try{await managed.set({enabled:true});await log('会员核验已恢复，自动模块已自动继续');}
 catch(e){await log('会员核验已恢复，但自动模块没能自动继续（'+(e?.message||e)+'），请手动开启');}
}).catch(console.error);
onMembershipConfirmed(value=>resumeAfterLicense(value));
const clock=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
onMembershipNotice(value=>serial(()=>log(
 value.kind==='offline'?'会员核验已连续 1 小时连不上，自动模块照常运行；请在 '+clock(value.leaseUntil)+' 前联网一次':
 value.kind==='recovered'?'会员核验已恢复':
 '会员核验连续 72 小时连不上（'+value.reason+'）'
)).catch(console.error));
// While paused for the license, look again every minute (network at most every 3 minutes).
const licensePaused=()=>readResume().then(marker=>{if(marker)return membership.status();}).catch(()=>{});
const runScheduled=async review=>{
 if(!(await managed.get()).enabled)return;
 const check=await requirePaid();
 if(review)return Promise.all([autoReview({check}),reviewDeferred()]);
 return serial(()=>{check();return managed.reconcile();});
};

// Network-bound work runs outside the mutation queue so liveness and storage stay responsive.
const DIRECT={
 FOLLOW_NOW:directFollow,
 REPLY_READBACK:checkLiveReply,
 AI_CHECK:(msg,sender)=>aiCheck(msg,sender),
 AI_REPLY:aiReply,
 AI_NOTIFICATION_REPLY:aiReply
};

// One route for both standalone pages and validated embedded cards. The
// sender and original run/lease checks inside each handler still apply.
async function dispatch(msg,sender){
 const kind=msg?.kind;
 if(typeof kind!=='string')throw fail('无效操作');
 const policy=operationPolicy(kind,msg,isPanel(sender));
 let check;
 if(policy.check){
  try{check=await requirePaid({ai:needsKey(msg)});}
  catch(e){if(kind==='WORKER_POLL')return null;throw e;}
  if(needsKey(msg))await requireAIKey();
  check();
 }
 if(Object.hasOwn(DIRECT,kind))return DIRECT[kind](msg,sender,check);
 if(Object.hasOwn(REWRITE,kind))return REWRITE[kind](msg,sender,async()=>{
  // Generation and media downloads may outlive the original grant.
  check();
  return requirePaid();
 });
 const result=await serial(()=>{check?.();return handle(msg,sender);});
 if(kind==='WORKSPACE_HELLO'&&result?.assignment){
  try{await requirePaid();}catch{return {...result,assignment:null};}
 }
 return result;
}
const analyticsSync=createAnalyticsSync({chrome});
const wakeAnalytics=()=>analyticsSync.kick().catch(()=>{});
// A manual enable/reload may start the worker without onStartup. Repair a
// missing analytics alarm; normal MV3 wakes reuse the existing deadline.
chrome.alarms.get?.(ANALYTICS_ALARM).then(alarm=>{if(!alarm)wakeAnalytics();}).catch(()=>{});
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
 if(sender.id!==chrome.runtime.id)return;
 const kind=msg?.kind;
 if(kind==='DS_CARD')return reply(()=>cardRequest(msg,sender),respond);
 if(sender.frameId>0&&isPanel(sender)&&kind!=='PRO_STATUS'){
  // Settings pages reached by an embedded route must belong to the active card.
  return reply(async()=>{
   if(!(await cardRequest({op:'check'},sender))?.accepted)throw fail('无效面板');
   if(typeof kind!=='string'||kind.startsWith('PRO_')||kind.startsWith('WB_'))throw fail('请在独立页面管理授权');
   return dispatch(msg,sender);
  },respond);
 }
 if(kind==='DS_ANALYTICS_AUTO'){
  if(isPage(sender)&&sender.tab.active)analyticsSync.request(msg,sender).catch(()=>{});
  respond({ok:true,state:null});return false;
 }
 if(typeof kind==='string'&&kind.startsWith('PRO_'))return reply(()=>proRequest(msg,sender,async()=>(await getPostCopies()).rows),respond);
 if(typeof kind==='string'&&kind.startsWith('WB_'))return; // 交给工作台的监听器
 if(kind==='PING'){
  respond(isPanel(sender)||isPage(sender)?{ok:true,state:null}:{ok:false,error:'无效消息来源'});return false;
 }
 // A work-page wake has no storage mutations or action authority.
 if(kind==='WORKER_WAKE'){
  if(!isPage(sender)||!Number.isFinite(msg.ms)||msg.ms<=0||msg.ms>15000){respond({ok:false,error:'唤醒请求无效'});return false;}
  setTimeout(()=>respond({ok:true,state:null}),Math.ceil(msg.ms));return true;
 }
 if(kind==='AI_POST'){respond({ok:false,error:'发帖已改为文案库原文发送，不再调用 AI 发帖'});return false;}
 return reply(()=>dispatch(msg,sender),respond,typeof kind==='string'&&Object.hasOwn(REWRITE,kind)?plainError:errorResponse);
});

chrome.action.onClicked.addListener(async tab=>{
 wakeAnalytics();
 if(!await showCard(tab.id,'panel','analytics',true))await chrome.runtime.openOptionsPage();
});
chrome.runtime.onInstalled.addListener(()=>serial(()=>recover()).catch(console.error).finally(wakeAnalytics));
chrome.runtime.onStartup.addListener(()=>serial(()=>recover({restarted:true})).catch(console.error).finally(wakeAnalytics));
chrome.windows?.onCreated?.addListener(w=>{if(w.type==='normal'&&!w.incognito)wakeAnalytics();});
chrome.tabs.onRemoved?.addListener((id,info)=>serial(async()=>{await managed.removed(id,info);await forgetTab(id);}).catch(console.error));
chrome.tabs.onReplaced?.addListener((added,removed)=>serial(async()=>{await managed.replaced(added,removed);await forgetTab(removed);}).catch(console.error));
chrome.tabs.onUpdated?.addListener((id,change)=>{
 if(change.url&&change.url.split(/[?#]/)[0]===chrome.runtime.getURL('panel.html'))wakeAnalytics();
 if(change.url&&!/^https:\/\/x\.com\//.test(change.url))serial(async()=>{await stopTab(id);await managed.updated(id,change);}).catch(console.error);
});
chrome.alarms.onAlarm?.addListener(alarm=>{
 if(alarm.name===ANALYTICS_ALARM){wakeAnalytics();return;}
 if(alarm.name===AUTO_REVIEW_ALARM){licensePaused();runScheduled(true).catch(()=>{});return;}
 if([BOUNDARY_ALARM,WATCHDOG_ALARM,RESTART_ALARM].includes(alarm.name))runScheduled(false).catch(()=>{});
});
chrome.storage.onChanged?.addListener((changes,area)=>{
 if(area!=='local')return;
 if(changes[K.FRIEND_SEARCH])runScheduled(false).catch(()=>{});
});

// Uncertain posting/reply results are checked against the platform once a minute.
chrome.alarms.create?.(AUTO_REVIEW_ALARM,{periodInMinutes:1});
