// Quarantine in-flight work when its tab or run disappears. Pending clicks become
// "unknown", never "released": dropping that evidence could cause duplicate sends.
import {KEYS,stopState} from '../state.mjs';
import {ACTION_GATE_KEY} from '../action-gate.mjs';
import {K,read,write,writeAll} from './context.mjs';

export async function retireFollowbacks(owner){
 const db=await read(K.FOLLOWBACK_LEDGER);if(!db)return;
 let changed=false;
 for(const records of Object.values(db))for(const entry of Object.values(records)){
  if(entry.status==='in_flight'&&(owner==null||entry.owner===owner)){entry.status='unknown';entry.at=Date.now();changed=true;}
 }
 if(changed)await write(K.FOLLOWBACK_LEDGER,db);
}

// Recover a bounded review even if the original page disappeared or the
// extension restarted. Keep the exact account and numeric ID quarantined.
export async function expireFollowbackReview(run,account,now){
 const end=Date.parse(run?.submittedAt||'')+globalThis.XAssistantServicePolicy.FOLLOWBACK_REVIEW_MS;
 const target=run?.text?.toLowerCase();
 if(run?.active!==false||run.phase!=='unknown'||!run.runId||run.account!==account||
    !/^@[a-z0-9_]{1,15}$/.test(target||'')||!Number.isFinite(end)||now<end)return false;
 const db=await read(K.FOLLOWBACK_LEDGER)||{},records=db[account],old=records?.[target];
 if(!old||old.runId!==run.runId||old.account!==account||old.target!==target||!/^\d{1,24}$/.test(old.targetId||'')||
    !['unknown','in_flight'].includes(old.status)||old.reasonCode)return false;
 const code='FOLLOWBACK_REVIEW_TIMEOUT',targetId=old.targetId;
 records[target]={...old,status:'unknown',reasonCode:code,at:now};
 const next={...run,phase:'stopped',nextAt:null,error:null,revision:(run.revision||0)+1,
  lastIssue:{code,message:'回关 '+target+' 核对超时，已跳过',at:now,targetId,runId:run.runId},
  resolution:{automatic:true,outcome:'review_timeout',at:new Date(now).toISOString(),runId:run.runId,target,targetId}};
 await writeAll({[K.FOLLOWBACK_LEDGER]:db,[KEYS.followback]:next});
 return true;
}

export const interactionReviewDeadline=run=>Date.parse(run?.submittedAt||'')+globalThis.XAssistantServicePolicy.INTERACTION_REVIEW_MS;
export const INTERACTION_REVIEW_TIMEOUT='INTERACTION_REVIEW_TIMEOUT';
export function skipInteractionReview(run,postId,now,phase){
 return {...run,phase,nextAt:null,submittedAt:null,error:null,receipt:null,revision:(run.revision||0)+1,
  lastIssue:{code:INTERACTION_REVIEW_TIMEOUT,message:'互动回复核对超时，已跳过，不会重发',targetId:postId,at:now,runId:run.runId},
  resolution:{automatic:true,outcome:'review_timeout',at:new Date(now).toISOString(),runId:run.runId,targetId:postId}};
}

export async function expireInteractionReview(run,account,now){
 const end=interactionReviewDeadline(run);
 if(run?.active!==false||run.phase!=='unknown'||!run.runId||!run.documentId||!Number.isInteger(run.owner)||
    !account||run.account!==account||!Number.isFinite(end)||now<end)return false;
 const db=await read(K.REPLY_CLAIMS)||{},records=db[account]||{};
 // Old interaction runs did not persist rowId. Only accept one exact claim
 // bound to this run, tab and document; ambiguity stays quarantined.
 const candidates=Object.entries(records).filter(([id,old])=>/^\d+$/.test(id)&&(!run.rowId||id===run.rowId)&&
  old?.module==='interaction'&&old.runId===run.runId&&old.owner===run.owner&&old.documentId===run.documentId&&
  ['unknown','in_flight'].includes(old.status));
 if(candidates.length!==1)return false;
 const [postId,old]=candidates[0];
 records[postId]={...old,status:'unknown',reasonCode:INTERACTION_REVIEW_TIMEOUT,at:now};db[account]=records;
 await writeAll({[K.REPLY_CLAIMS]:db,[KEYS.interaction]:skipInteractionReview(run,postId,now,'stopped')});
 return true;
}

// Before 6.30 a mention could leave the PREVIOUS rowId behind while saving
// SEND_UNKNOWN on the actual parent. Only detach a stopped, durably recorded
// attempt; this is neither evidence of publication nor permission to resend.
export async function quarantineStoppedMention(expected,account,now,detailAuthor=null){
 const key=KEYS.notifications,run=await read(key);
 if(!expected||!run||run.active!==false||run.phase!=='stopped'||run.receipt||
    !/^\/[a-z0-9_]{1,15}$/.test(account)||run.account!==account||!run.runId||!run.documentId||
    !Number.isInteger(run.owner)||typeof run.text!=='string'||!run.text.trim()||run.sending||run.pendingSend||run.claimPending||
    ['revision','runId','owner','account','documentId','rowId','submittedAt','text'].some(k=>run[k]!==expected[k]))return false;
 const issue=run.lastIssue,id=issue?.targetId,since=Date.parse(run.submittedAt);
 if(issue?.code!=='SEND_UNKNOWN'||issue.runId!==run.runId||!/^[1-9]\d{0,19}$/.test(id)||
    !Number.isFinite(since)||!Number.isFinite(now)||now<since+30000||!Number.isFinite(issue.at)||
    issue.at<since||issue.at>Math.min(now,since+120000))return false;
 const [db,books]=await Promise.all([read(K.REPLY_CLAIMS),read(K.NOTIFICATION_REPLIES)]);
 const ledger=db?.[account],book=books?.[account]?.records,c=ledger?.[id],r=book?.[id];
 if(!c?.claimId||c.module!=='notifications'||c.status!=='unknown'||c.deferred||c.receipt||c.rootId||
    c.runId!==run.runId||c.owner!==run.owner||c.documentId!==run.documentId||
    r?.status!=='unknown'||r.reasonCode!=='SEND_UNKNOWN'||r.rootId||r.receipt||r.text!==run.text||
    typeof r.author!=='string'||!/^[a-z0-9_]{1,15}$/i.test(r.author)||detailAuthor&&detailAuthor!==r.author.toLowerCase()||
    !Number.isFinite(c.at)||!Number.isFinite(r.at)||
    c.at<since||r.at<c.at||r.at>issue.at||c.author&&c.author!==r.author.toLowerCase())return false;
 if(Object.values(ledger).some(x=>x?.module==='notifications'&&
    (x.status==='in_flight'||x!==c&&x.runId===run.runId&&x.status==='unknown'&&!x.deferred)))return false;
 if(run.rowId&&run.rowId!==id){
  const previous=ledger[run.rowId];
  if(previous?.status!=='confirmed'||book[run.rowId]?.status!=='confirmed'||!(previous.at<since))return false;
 }
 const holder=(await read(ACTION_GATE_KEY))?.holder;
 if(holder&&(holder.module==='notifications'||holder.owner===run.owner))return false;
 c.deferred={scope:'mention',author:r.author.toLowerCase(),text:run.text,since,nextAt:now+60000,checks:0};
 book[id]={...r,previousReasonCode:r.reasonCode,reasonCode:'PENDING_TARGET_READBACK'};
 const resolution={outcome:'quarantined',at:new Date(now).toISOString(),runId:run.runId,
  targetId:id,rowId:id,previousRowId:run.rowId||null,submittedAt:run.submittedAt,text:run.text};
 const next={...run,rowId:id,submittedAt:null,nextAt:null,error:null,revision:(run.revision||0)+1,resolution,
  lastIssue:{...issue,code:'MENTION_REVIEW_PENDING',message:'仅此条回帖待核对，不会重发'}};
 await writeAll({[K.REPLY_CLAIMS]:db,[K.NOTIFICATION_REPLIES]:books,[key]:next});
 return true;
}

export async function stopTab(id){
 for(const key of Object.values(KEYS)){
  const s=await read(key);if(s?.owner===id&&s.active)await write(key,stopState(s));
 }
 const claims=await read(K.REPLY_CLAIMS)||{};let changed=false;
 for(const account of Object.values(claims))for(const claim of Object.values(account))
  if(claim.owner===id&&claim.status==='in_flight'){claim.status='unknown';claim.at=Date.now();changed=true;}
 if(changed)await write(K.REPLY_CLAIMS,claims);
 await retireFollowbacks(id);
}

export async function forgetTab(id){
 await stopTab(id);
 const db=await read(K.WORKSPACES)||{};delete db[id];await write(K.WORKSPACES,db);
}

// Called by the serialized supervisor after tabs.get(run.owner) positively
// confirms closure. Retire only this run; keep pending clicks quarantined.
export async function retireMissingRun(module,expected){
 const key=KEYS[module],run=await read(key);
 const matches=x=>x?.owner===expected.owner&&x?.runId===expected.runId&&x?.documentId===expected.documentId;
 if(!run?.active||!matches(run)||run.account!==expected.account)return;
 const stopped=stopState(run),updates={[key]:stopped};
 const ledgerKey=module==='followback'?K.FOLLOWBACK_LEDGER:['interaction','notifications'].includes(module)?K.REPLY_CLAIMS:null;
 if(ledgerKey){
  const db=await read(ledgerKey),entries=db?.[run.account.toLowerCase()]||{};
  for(const entry of Object.values(entries))if(matches(entry)&&entry.status==='in_flight'&&(module==='followback'||entry.module===module)){
   entry.status='unknown';entry.at=Date.now();updates[ledgerKey]=db;stopped.phase='unknown';
  }
 }
 const holder=(await read(ACTION_GATE_KEY))?.holder;
 if(holder?.module===module&&matches(holder))stopped.phase='unknown';
 await writeAll(updates);
}
