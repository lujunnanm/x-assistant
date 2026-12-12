// Verified-follower follow-back. The durable target reservation and the submitting
// state are always one atomic write; an uncertain click is never retried.
import {KEYS,assertRunOwner,patchState} from '../state.mjs';
import {ACTION_GATE_KEY,sampleFollowbackInterval,FOLLOWBACK_MAX,interactionFollowDeadline} from '../action-gate.mjs';
import {K,read,write,writeAll,log,fail} from './context.mjs';
import {managed,actionGate} from './services.mjs';

const REVIEW_MS=globalThis.XAssistantServicePolicy.FOLLOWBACK_REVIEW_MS;
const HANDLE=/^@[A-Za-z0-9_]{1,15}$/,TARGET_ID=/^\d{1,24}$/;

export async function verifyFollowbackRoute(owner,account){
 const tab=await chrome.tabs.get(owner);
 if(!globalThis.XAssistantServicePolicy.isFollowbackPage(tab.url,account))throw fail('不在当前账号的认证关注者页面，未回关',{code:'PAGE_CHANGED'});
}

async function ownedRun(msg,auth,mismatch){
 const s=await read(KEYS.followback);assertRunOwner(s,auth);
 if(s.account?.toLowerCase()!==msg.account?.toLowerCase())throw fail(mismatch);
 return s;
}

export async function followbackWait(msg,auth){
 if(msg.module!=='followback')throw fail('未知或未授权命令');
 const s=await ownedRun(msg,auth,'回关账号不匹配');
 if(!s.active||!['waiting','followback_scan'].includes(s.phase))throw fail('回关目标仍需收尾，不能重新计时');
 await managed.authorize(auth.owner,'followback',s.account);await verifyFollowbackRoute(auth.owner,s.account);
 const base=Number.isFinite(s.nextAt)&&s.nextAt>Date.now()?s.nextAt:Date.now()+sampleFollowbackInterval();
 const nextAt=Math.max(base,await followbackFloor(s.account));
 if(s.phase==='waiting'&&s.nextAt===nextAt)return {nextAt};
 await write(KEYS.followback,patchState(s,{phase:'waiting',nextAt},auth));return {nextAt};
}

export const followbackFloor=async account=>interactionFollowDeadline(await read(ACTION_GATE_KEY),account);
export async function refreshFollowbackWait(account){
 const state=await read(KEYS.followback);
 if(!state?.active||state.account!==account||!['waiting','followback_scan'].includes(state.phase))return;
 const deadline=await followbackFloor(account);
 if(deadline<=Date.now()||Number(state.nextAt)>=deadline)return;
 await write(KEYS.followback,{...state,phase:'waiting',nextAt:deadline,revision:(state.revision||0)+1});
}

async function reserve(msg,auth,{state,account,target,targetId,db,records,now}){
 await managed.authorize(auth.owner,'followback',account);patchState(state,{},auth);
 const prior=records[target]||(targetId&&Object.values(records).find(x=>x.targetId===targetId));
 if(prior&&['confirmed','unknown','in_flight'].includes(prior.status))return {claimed:false,reason:prior.status};
 if(['submitting','unknown'].includes(state.phase))throw fail('有待核对的回关，不会领取新目标');
 await verifyFollowbackRoute(auth.owner,account);
 const holder=(await read(ACTION_GATE_KEY))?.holder;
 if(holder?.module!=='followback'||holder.kind!=='follow'||holder.account!==account||holder.owner!==auth.owner||
    holder.documentId!==auth.documentId||holder.runId!==auth.runId||!(holder.expiresAt>Date.now()))throw fail('回关许可无效或过期，未点击');
 // Preserve uncertain follows recorded by the older interaction driver too.
 const direct=(await read(K.INTERACTION_FOLLOWS))?.rows||{};
 const priorInteraction=direct[account+target];
 if(priorInteraction&&['in_flight','unknown','verified'].includes(priorInteraction.status)||
    Object.values(direct).some(entry=>entry.account===account&&entry.targetId===targetId&&['in_flight','unknown','verified'].includes(entry.status)))
  return {claimed:false,reason:'handled_interaction_follow'};
 const processed=(await read(K.PROCESSED))?.posts||{};
 if(Object.values(processed).some(r=>r?.follow==='unknown'&&r.author?.toLowerCase()===target&&(!r.account||r.account.toLowerCase()===account))){
  db[account]={...records,[target]:{account,target,targetId,status:'unknown',source:'interaction',at:now}};
  await write(K.FOLLOWBACK_LEDGER,db);return {claimed:false,reason:'unknown'};
 }
 const entry={...auth,account,target,targetId,leaseId:holder.leaseId,claimId:crypto.randomUUID(),status:'in_flight',at:now};
 db[account]={...records,[target]:entry};
 const next=patchState(state,{phase:'submitting',text:target,submittedAt:new Date(now).toISOString()},auth);
 await writeAll({[K.FOLLOWBACK_LEDGER]:db,[KEYS.followback]:next});
 return {claimed:true,claimId:entry.claimId,reviewUntil:now+REVIEW_MS};
}

async function settle(msg,auth,{state,account,target,targetId,db,records,now}){
 const old=records[target];let outcome=msg.outcome;
 if(!old||old.claimId!==msg.claimId||old.owner!==auth.owner||old.runId!==auth.runId||old.documentId!==auth.documentId||old.targetId!==targetId||
    !['confirmed','released','unknown','rate_limited','follow_limited','review_timeout'].includes(outcome))throw fail('回关记录不匹配，未更改');
 if(old.status==='confirmed'){
  if(outcome==='confirmed')return {status:'confirmed',nextAt:state.nextAt};
  throw fail('已确认的回关不能释放');
 }
 if(old.reasonCode==='FOLLOWBACK_REVIEW_TIMEOUT'){
  if(outcome==='review_timeout')return {status:'review_timeout',nextAt:state.nextAt};
  throw fail('回关核对已超时，不再更改该条记录');
 }
 if(state.text!==target||!['submitting','unknown'].includes(state.phase))throw fail('回关核对任务已变化');
 const deadline=Date.parse(state.submittedAt||'')+REVIEW_MS;
 const expired=Number.isFinite(deadline)&&now>=deadline;
 const receiptFor=kind=>msg.receipt?.kind===kind&&msg.receipt.target?.toLowerCase()===target&&msg.receipt.targetId===targetId;
 if(outcome==='confirmed'&&!receiptFor('following'))throw fail('回关成功必须有原账号已关注回执');
 if(outcome==='rate_limited'&&(old.status!=='in_flight'||!receiptFor('rate_limit')))throw fail('限流回执不匹配，保留待核对状态');
 if(outcome==='follow_limited'&&(old.status!=='in_flight'||!receiptFor('follow_limit')))throw fail('关注限制回执不匹配，保留待核对状态');
 if(outcome==='review_timeout'&&!expired)throw fail('未到回关核对截止时间');
 if(outcome==='confirmed'&&expired)outcome='review_timeout';
 if(outcome==='released'){
  const ack=(await read(ACTION_GATE_KEY))?.lastSettlement;
  if(old.status!=='in_flight'||(!old.releaseAck&&(ack?.leaseId!==old.leaseId||ack.outcome!=='released')))throw fail('回关未点击状态未获确认，不会自动重试');
  delete records[target];
 }else{
  const reasonCode={rate_limited:'FOLLOW_RATE_LIMIT',follow_limited:'FOLLOW_LIMIT',review_timeout:'FOLLOWBACK_REVIEW_TIMEOUT'}[outcome];
  records[target]={...old,status:reasonCode?'unknown':outcome,at:now,...(reasonCode?{reasonCode}:{})};
 }
 let nextAt=null;
 if(state.active&&['confirmed','review_timeout'].includes(outcome)){
  const gate=await read(ACTION_GATE_KEY),persisted=gate?.accounts?.[account]?.followbackNotBefore,held=gate?.holder;
  // If the click ACK was lost but the platform readback is exact, use the
  // possible lease-expiry time; never schedule a second independent delay.
  nextAt=held?.leaseId===old.leaseId?held.expiresAt+FOLLOWBACK_MAX:Math.max(Number.isFinite(persisted)?persisted:now+FOLLOWBACK_MAX,interactionFollowDeadline(gate,account));
 }else if(state.active&&outcome==='released')nextAt=now+sampleFollowbackInterval();
 if(outcome==='rate_limited'||outcome==='follow_limited')nextAt=await actionGate.pauseFollows(account);
 const next={...state,revision:(state.revision||0)+1,phase:outcome==='unknown'?'unknown':state.active?'waiting':'stopped',
  nextAt,error:outcome==='unknown'?'回关 '+target+' 结果未知，不会自动重试':null,
  ...(outcome==='confirmed'?{completed:(Number(state.completed)||0)+1,receipt:{kind:'following',target,targetId,at:now}}:{}),
  ...(outcome==='review_timeout'?{lastIssue:{code:'FOLLOWBACK_REVIEW_TIMEOUT',message:'回关 '+target+' 核对超时，已跳过',targetId,at:now,runId:state.runId}}:{})};
 await writeAll({[K.FOLLOWBACK_LEDGER]:db,[KEYS.followback]:next});
 return {status:outcome,nextAt:next.nextAt};
}

export async function followbackTransaction(msg,auth){
 if(msg.module!=='followback'||!HANDLE.test(msg.target||'')||typeof msg.targetId!=='string'||!TARGET_ID.test(msg.targetId))throw fail('回关目标无效');
 const state=await read(KEYS.followback),account=state?.account?.toLowerCase(),target=msg.target.toLowerCase();
 assertRunOwner(state,auth);
 if(!account||account!==msg.account?.toLowerCase()||account.slice(1)===target.slice(1))throw fail('回关账号或目标不匹配');
 const db=await read(K.FOLLOWBACK_LEDGER)||{};
 const tx={state,account,target,targetId:msg.targetId,db,records:db[account]||{},now:Date.now()};
 return msg.kind==='FOLLOWBACK_RESERVE'?reserve(msg,auth,tx):settle(msg,auth,tx);
}

export async function followbackReview(msg,auth){
 if(msg.module!=='followback'||!HANDLE.test(msg.target||'')||!TARGET_ID.test(msg.targetId||'')||msg.outcome!=='confirmed')throw fail('回关核对结果无效');
 const state=await read(KEYS.followback),account=state?.account?.toLowerCase(),target=msg.target.toLowerCase(),service=await read(K.MANAGED_SERVICE);
 if(state?.active||state?.phase!=='unknown'||state.runId!==msg.runId||account!==msg.account?.toLowerCase()||service?.enabled!==true||
    service?.selected?.followback!==true||service?.account!==account||service?.workers?.followback?.tabId!==auth.owner)throw fail('回关核对任务已变化');
 await verifyFollowbackRoute(auth.owner,account);
 const db=await read(K.FOLLOWBACK_LEDGER)||{},records=db[account]||{},old=records[target],now=Date.now(),end=Date.parse(state.submittedAt||'')+REVIEW_MS;
 if(!Number.isFinite(end)||now>=end)throw fail('回关核对已超时，不再更改该条记录');
 if(state.text?.toLowerCase()!==target||!old||old.runId!==state.runId||old.targetId!==msg.targetId||old.reasonCode||!['unknown','in_flight'].includes(old.status)||msg.receipt?.kind!=='following'||
    msg.receipt.target?.toLowerCase()!==target||msg.receipt.targetId!==msg.targetId)throw fail('回关核对记录不匹配');
 records[target]={...old,status:'confirmed',at:now,receipt:msg.receipt};db[account]=records;
 const next={...state,active:false,phase:'stopped',nextAt:null,error:null,revision:(state.revision||0)+1,
  resolution:{automatic:true,outcome:'confirmed',at:new Date(now).toISOString(),runId:state.runId,target,targetId:msg.targetId},
  completed:(Number(state.completed)||0)+1,receipt:{kind:'following',target,targetId:msg.targetId,at:now}};
 await writeAll({[K.FOLLOWBACK_LEDGER]:db,[KEYS.followback]:next});await log('followback · 自动核对 · '+target+' · '+msg.outcome);
 await managed.reconcile();return {resolved:true,outcome:msg.outcome};
}
