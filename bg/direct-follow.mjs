// One attempt on the current interaction card. Nothing waits in a background queue.
import {ACTION_LEASE,FOLLOW_INTERVAL} from '../action-gate.mjs';
import {KEYS,assertRunOwner} from '../state.mjs';
import {interactionFollowPage} from '../interaction-follow-page.mjs';
import {K,read,write,serial,log,fail,isPage} from './context.mjs';
import {managed,actionGate} from './services.mjs';
import {workspace} from './workspace.mjs';
import {refreshFollowbackWait} from './followback.mjs';

const forbidden=new Set(['in_flight','unknown','verified']);
let busy=false;
const result=(status,error=null)=>({status,error});
const cancelled=result('skipped_disabled');

function archive(raw){
 const {rows={},version,...rest}=raw||{};
 if(version===2)return {...rest,version,rows};
 for(const row of Object.values(rows)){
  if(['queued','loading'].includes(row.status))row.status='cancelled_legacy';
  if(row.status==='in_flight')row.status='unknown';
 }
 return {version:2,rows};
}
export async function retireLegacyFollowQueue(){
 await chrome.alarms.clear('x-assistant-follow-queue');
 const raw=await read(K.INTERACTION_FOLLOWS);
 if(!raw)return;
 const db=archive(raw),interrupted=Object.values(db.rows).filter(row=>row.status==='in_flight');
 for(const row of interrupted){row.status='unknown';row.finishedAt=Date.now();}
 if(raw.version!==2||interrupted.length)await write(K.INTERACTION_FOLLOWS,db);
}
const validRoute=(url,source)=>{
 try{const u=new URL(url);return u.origin==='https://x.com'&&!u.username&&!u.password&&!u.hash&&
  (source==='home'?u.pathname==='/home'&&!u.search:source==='search'&&u.pathname==='/search'&&!!u.searchParams.get('q')?.trim());}
 catch{return false;}
};

export async function directFollow(msg,sender,checkPayment){
 if(!isPage(sender)||!sender.documentId||!/^\d{1,20}$/.test(msg.postId||'')||!LIMITED_HANDLE.test(msg.author||''))throw fail('即时关注来源或目标无效');
 const owner=sender.tab.id,documentId=await workspace(msg,sender),auth={owner,documentId,runId:msg.runId};
 const state=await read(KEYS.interaction);assertRunOwner(state,auth);
 const account=state.account,author=msg.author.toLowerCase(),url=sender.url;
 if(account!==msg.account||account==='/'+author||!validRoute(url,state.sourceMode))throw fail('即时关注账号或工作页不匹配');
 if(busy)return result('skipped_busy');
 busy=true;
 const key=account+'@'+author,row={id:crypto.randomUUID(),key,account,author,postId:msg.postId,url,owner,documentId,runId:msg.runId,createdAt:Date.now()};
 const binding={...auth,module:'interaction',kind:'follow',account};
 let permit=null,prepared=false,inFlight=false,attempted=false,acknowledged=false,targetId=null,requestedPriority=false;
 const eligible=async()=>{
  checkPayment?.();
  const [run,config,service]=await Promise.all([read(KEYS.interaction),read(K.AUTO_FOLLOW),managed.get()]);
  if(config===false||service.trial||!run?.active||run.owner!==owner||run.runId!==auth.runId||run.documentId!==documentId||
     run.account!==account||['submitting','unknown'].includes(run.phase))return false;
  const tab=await chrome.tabs.get(owner);
  if(tab?.url!==url||tab.pendingUrl&&tab.pendingUrl!==url)return false;
  try{await workspace(msg,sender);await managed.authorize(owner,'interaction',account);return true;}catch{return false;}
 };
 const page=async(mode,lease=null)=>{
  const [one,...rest]=await chrome.scripting.executeScript({target:{tabId:owner,documentIds:[sender.documentId]},func:interactionFollowPage,args:[row,mode,lease]});
  if(rest.length||one?.documentId!==sender.documentId)throw fail('即时关注工作页已变化');
  return one.result;
 };
 const reserved=async(id)=>{
  const ledger=(await read(K.FOLLOWBACK_LEDGER))?.[account]||{};
  if(ledger['@'+author]||id&&Object.values(ledger).some(r=>r.targetId===id))return true;
  const items=(await read(K.PROCESSED))?.posts||{};
  return Object.values(items).some(r=>r?.follow==='unknown'&&r.author?.toLowerCase()==='@'+author&&(!r.account||r.account.toLowerCase()===account));
 };
 const writeRow=async(status,error=null)=>{
  const db=archive(await read(K.INTERACTION_FOLLOWS));
  db.rows[key]={...row,targetId,status,error,...(status==='in_flight'?{}:{finishedAt:Date.now()})};
  await write(K.INTERACTION_FOLLOWS,db);
 };
 const settle=async()=>{
  if(!permit?.granted||acknowledged)return;
  await actionGate.settle({...binding,leaseId:permit.leaseId,outcome:attempted?'attempted':'released'});
  acknowledged=true;
  if(attempted)await serial(()=>refreshFollowbackWait(account));
 };
 try{
  if(!await eligible())return cancelled;
  const prior=archive(await read(K.INTERACTION_FOLLOWS)).rows[key];
  if(prior&&forbidden.has(prior.status))return result(prior.status==='verified'?'skipped':'skipped_unknown');
  if(await reserved(null))return result('skipped_followback_ledger');
  prepared=true;
  const target=await page('prepare');
  if(target?.state==='rate_limited'||target?.state==='follow_limited'){
   await actionGate.pauseFollows(account);await serial(()=>refreshFollowbackWait(account));
   return result('skipped_cooldown',target.error);
  }
  if(target?.state==='paused')return cancelled;
  if(target?.state==='followed'||target?.state==='not_blue')return result('skipped',target.error);
  if(target?.state!=='unfollowed'||target.targetId!=null&&!/^\d+$/.test(target.targetId))return result('skipped_target',target?.error);
  targetId=target.targetId??null;
  // Never hold a DOM menu open across the wait or reuse its element for the click.
  if(await reserved(targetId))return result('skipped_followback_ledger');
  if(!await eligible())return cancelled;
  const deadline=Date.now()+FOLLOW_INTERVAL+2*ACTION_LEASE;
  requestedPriority=true;
  for(;;){
   permit=await actionGate.acquire({...binding,priorityId:row.id});
   if(permit.granted)break;
   if(permit.followBlocked)return result('skipped_cooldown','X 关注保护冷却中，未点击');
   const remaining=deadline-Date.now();
   if(remaining<=0)return result('skipped_cooldown','等待关注时段超时，未点击');
   await new Promise(resolve=>setTimeout(resolve,Math.min(remaining,3000,Math.max(150,permit.retryAt-Date.now()))));
   if(!await eligible())return cancelled;
   if(Date.now()>=deadline)return result('skipped_cooldown','等待关注时段超时，未点击');
   const live=await page('check');
   if(live?.state!=='eligible')return result('skipped_target',live?.error);
   if(await reserved(targetId))return result('skipped_followback_ledger');
  }
  if(await reserved(targetId))return result('skipped_followback_ledger');
  if(!await eligible())return cancelled;
  await writeRow('in_flight');inFlight=true;
  checkPayment?.();
  attempted=true;
  const clicked=await page('click',{...permit,targetId,documentId});
  if(clicked?.clicked===false)attempted=false;
  // Publish the shared wait immediately after the click, before reading the receipt.
  await settle();
  if(!attempted){
   await writeRow('cancelled_unsent',clicked?.error);
   if(clicked?.state==='rate_limited'||clicked?.state==='follow_limited'){
    await actionGate.pauseFollows(account);
    await serial(()=>refreshFollowbackWait(account));
    return result('skipped_cooldown',clicked.error);
   }
   if(clicked?.state==='followed')return result('skipped');
   return clicked?.state==='paused'?cancelled:result('skipped_target',clicked?.error);
  }
  const proof=await page('verify',{targetId});
  const blocked=proof?.state==='rate_limited'||proof?.state==='follow_limited';
  if(blocked){await actionGate.pauseFollows(account);await serial(()=>refreshFollowbackWait(account));}
  if(proof?.state!=='followed'){
   await writeRow('unknown',proof?.error||'关注已点击，未确认结果');await serial(()=>log('即时关注 · @'+author+' · '+(proof?.error||'unknown')));
   return result('unknown',proof?.error||'关注结果未确认，不会自动重试');
  }
  await writeRow('verified');
  await serial(async()=>{
   const db=await read(K.FOLLOWED)||{handles:{}};
   db.handles[author]={...db.handles[author],handle:'@'+author,owner:account.slice(1),source:'interaction',lastSeenAt:new Date().toISOString()};
   await write(K.FOLLOWED,db);await log('即时关注 · @'+author+' · verified');
  }).catch(()=>{}); // The durable DOM receipt already verified the follow.
  return result('verified');
 }catch(error){
  if(attempted){
   try{await settle();}catch{}
   if(inFlight)await writeRow('unknown',error.message).catch(()=>{});
   return result('unknown','关注结果未确认，不会自动重试');
  }
  if(inFlight)await writeRow('cancelled_unsent',error.message).catch(()=>{});
  return result('failed',error.message);
 }finally{
  try{await settle();}catch{}
  if(requestedPriority)try{await actionGate.clearFollowPriority(account,row.id);}catch{}
  if(prepared)try{await page('close');}catch{}
  busy=false;
 }
}
const LIMITED_HANDLE=/^[A-Za-z0-9_]{1,15}$/;
