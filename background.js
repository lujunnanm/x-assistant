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
import {membership,onMembershipLocked,onMembershipNotice,operationPolicy,proRequest} from './pro/runtime.mjs';
import {getPostCopies} from './bg/copies.mjs';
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
const guarded=(msg,run)=>async()=>{
 const policy=operationPolicy(msg?.kind,msg||{});
 if(policy.check)await membership.requireActive(policy);
 return run();
};
// 授权明确失效，或连续 1 小时连不上授权服务器，才会走到这里（见 pro/access.mjs）。
const LICENSE_WORDS={unbound:'此浏览器未开通',other_install:'授权在另一浏览器',expired:'授权已到期',suspended:'激活码已停用',revoked:'激活码已作废'};
const licenseWhy=value=>LICENSE_WORDS[value?.status]||
 (value?.failingSince?'授权服务器连续 '+Math.max(1,Math.round((Date.now()-value.failingSince)/60_000))+' 分钟连不上':'授权验证未通过')+
 (value?.reason?'，'+value.reason:'');
const clock=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'});
onMembershipLocked(value=>serial(async()=>{if((await managed.get()).enabled)await stopAll(licenseWhy(value));}).catch(console.error));
onMembershipNotice(value=>serial(()=>log(
 value.kind==='offline'?'授权服务器暂时连不上（'+value.reason+'），按上次授权继续运行，每 3 分钟重试；'+clock(value.graceUntil)+' 前恢复即可，否则停止全部模块':
 value.kind==='recovered'?'授权服务器已恢复，中断约 '+Math.max(1,Math.round(value.offlineMs/60_000))+' 分钟，灯神未停止':
 '授权服务器连续 1 小时连不上（'+value.reason+'）'
)).catch(console.error));
const reconcileLicensed=async()=>{
 if(!(await managed.get()).enabled)return;
 await membership.requireActive();
 return serial(()=>managed.reconcile());
};

// Network-bound work runs outside the mutation queue so liveness and storage stay responsive.
const DIRECT={
 FOLLOW_NOW:directFollow,
 REPLY_READBACK:checkLiveReply,
 AI_CHECK:(msg,sender)=>aiCheck(msg,sender),
 AI_REPLY:(msg,sender)=>aiReply(msg,sender),
 AI_NOTIFICATION_REPLY:(msg,sender)=>aiReply(msg,sender)
};

chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
 if(sender.id!==chrome.runtime.id)return;
 const kind=msg?.kind;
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
 if(Object.hasOwn(DIRECT,kind))return reply(guarded(msg,()=>DIRECT[kind](msg,sender)),respond);
 if(Object.hasOwn(REWRITE,kind))return reply(guarded(msg,()=>REWRITE[kind](msg,sender)),respond,plainError);
 return reply(guarded(msg,()=>serial(()=>handle(msg||{},sender))),respond);
});

chrome.action.onClicked.addListener(()=>chrome.runtime.openOptionsPage());
chrome.runtime.onInstalled.addListener(()=>serial(()=>recover()).catch(console.error));
// 在「检查更新」里装完新版本后，重载回来时打开结果页。
// 6.5: 自动收尾——关掉旧工作页、刷新其他 X 页面（不碰你正在看的那一页）、恢复更新前的运行状态，再回到更新页。
chrome.runtime.onInstalled.addListener(async()=>{
 const key='xAssistantUpdatedV1',done=(await chrome.storage.local.get(key))[key];
 if(!done||done.opened)return;
 await chrome.storage.local.set({[key]:{...done,opened:true}});
 const resume=done.resume||{},oldWorkers=new Set(resume.workerTabs||[]);
 try{
  for(const tab of await chrome.tabs.query({url:'https://x.com/*'})){
   if(oldWorkers.has(tab.id)){await chrome.tabs.remove(tab.id).catch(()=>{});continue;}
   if(!tab.active)await chrome.tabs.reload(tab.id).catch(()=>{});
  }
 }catch(error){console.error(error);}
 let resumed=false,resumeError=null;
 if(resume.enabled&&resume.account){
  try{await serial(()=>managed.set({enabled:true,account:resume.account}));resumed=true;}
  catch(error){resumeError=error.message||String(error);}
 }
 await chrome.storage.local.set({[key]:{...done,opened:true,resumed,resumeError}});
 await chrome.tabs.create({url:chrome.runtime.getURL('panel.html#update'),active:true});
});
chrome.runtime.onStartup.addListener(()=>serial(()=>recover({restarted:true})).catch(console.error));
chrome.tabs.onRemoved?.addListener((id,info)=>serial(async()=>{await managed.removed(id,info);await forgetTab(id);}).catch(console.error));
chrome.tabs.onReplaced?.addListener((added,removed)=>serial(async()=>{await managed.replaced(added,removed);await forgetTab(removed);}).catch(console.error));
chrome.tabs.onUpdated?.addListener((id,change)=>{
 if(change.url&&!/^https:\/\/x\.com\//.test(change.url))serial(async()=>{await stopTab(id);await managed.updated(id,change);}).catch(console.error);
});
chrome.alarms.onAlarm?.addListener(alarm=>{
 if(alarm.name===AUTO_REVIEW_ALARM){membership.requireActive().then(()=>{autoReview().catch(console.error);reviewDeferred().catch(console.error);}).catch(()=>{});return;}
 if([BOUNDARY_ALARM,WATCHDOG_ALARM,RESTART_ALARM].includes(alarm.name))reconcileLicensed().catch(()=>{});
});
chrome.storage.onChanged?.addListener((changes,area)=>{
 if(area!=='local')return;
 if(changes[K.FRIEND_SEARCH])reconcileLicensed().catch(()=>{});
});

// Uncertain posting/reply results are checked against the platform once a minute.
chrome.alarms.create?.(AUTO_REVIEW_ALARM,{periodInMinutes:1});
