import {createProClient,summarizeCopies,reason} from './client.mjs';
import {createMemberClient,normalizeCode} from './member-client.mjs';
import {createAccess,licenseUsable} from './access.mjs';
import {LICENSE_API,expectedCatalog,planFor} from './environment.mjs';
import {storeToken,storeLease,tokenFresh,configurePromptAccess} from './prompts.mjs';
import {createPayment,PAYMENT_ALARM,refunded} from './payment.mjs';

import {showCard,cardRequest} from '../bg/card.mjs';
import {readKey} from '../ai/deepseek.mjs';
import {collectionSite} from './feature-policy.mjs';
export {operationPolicy} from './feature-policy.mjs';

const member=createMemberClient();
const client=createProClient({base:LICENSE_API});
let halt=()=>{},notice=()=>{},confirmed=()=>{},epoch=0;
// The last confirmed membership keeps paid features running while the license
// server cannot be reached, for at most 72 hours (see access.mjs). Only a
// definitive server answer, or the end of that window, stops the modules.
const GRACE_KEY='dengshenLicenseGraceV1',CLOCK_KEY='dengshenLicenseClockV1';
const graceMemory={
 load:async()=>(await chrome.storage.local.get(GRACE_KEY))[GRACE_KEY]||null,
 save:value=>value?chrome.storage.local.set({[GRACE_KEY]:value}):chrome.storage.local.remove(GRACE_KEY),
};
const clockMemory={
 load:async()=>(await chrome.storage.local.get(CLOCK_KEY))[CLOCK_KEY]||0,
 save:t=>chrome.storage.local.set({[CLOCK_KEY]:t}),
};
export const membership=createAccess({
 verify:member.verify,
 memory:graceMemory,
 clock:clockMemory,
 hasToken:()=>tokenFresh(),
 onLocked:value=>halt(value),
 onNotice:value=>notice(value),
 onUpdate:value=>{
  const active=value.status==='active';
  if(!active)epoch++;
  // 令牌仅存会话内存（chrome.storage.session），重启即失，不落盘。离线宽限中保留原令牌。
  if(active&&!value.offline&&value.token)storeToken({token:value.token,tokenExp:value.tokenExp}).catch(()=>{});
  else if(!active)storeToken(null).catch(()=>{});
  storeLease(active?value.leaseUntil:null).catch(()=>{});
  // Every definitive server answer, active or not (not an outage).
  if(!value.offline&&value.status!=='unavailable')confirmed(value);
 },
});
const payment=createPayment({client,membership,chrome});
chrome.alarms.onAlarm?.addListener(alarm=>{
 if(alarm.name===PAYMENT_ALARM)payment.check().catch(()=>{});
});
payment.recover().catch(()=>{});
// Rule downloads renew their own short-lived server token on demand; a failed
// renewal falls back to the cached rules while the membership lease holds.
configurePromptAccess({
 check:()=>membership.requireActive(),
 renew:()=>membership.status({fresh:true}),
});
export const onMembershipLocked=callback=>{halt=callback;};
export const onMembershipNotice=callback=>{notice=callback;};
export const onMembershipConfirmed=callback=>{confirmed=callback;};
const UNAVAILABLE={
 offline:'已连续 72 小时连不上会员核验，请联网后点「重新检查」，无需重复付款',
 expiry:'会员已到期，暂时连不上服务器核对续费，请联网后点「重新检查」',
 clock:'本机时间被调早，请联网核验一次会员',
};
// Paid work never waits on the network while the last confirmed membership is
// still usable; due rechecks run in the background. The returned check() is
// repeated at dispatch/commit to catch a refund, expiry or lock while queued.
// ai: the operation calls AI, which needs a fresh server token for prompts.
export async function requirePaid({ai=false}={}){
 const state=await membership.lease({token:ai});
 if(state.status==='unavailable')
  throw Object.assign(Error(UNAVAILABLE[state.cause]||'暂时无法联网核验会员，请稍后重新检查，无需重复付款'),{code:'LICENSE_NETWORK'});
 const grant=epoch;
 const check=()=>{
  if(grant!==epoch||!licenseUsable(state))
   throw Object.assign(Error('此功能需要有效会员，请在「会员与付款」开通或使用激活码'),{code:'PRO_LICENSE_REQUIRED'});
 };
 check();
 return check;
}
async function aiConfigured(){
 try{await readKey();return true;}
 catch(e){if(e.code==='missing_key')return false;throw e;}
}
export async function requireAIKey(){
 if(!await aiConfigured())throw Object.assign(Error('请在「AI 设置」粘贴 DeepSeek API Key，点击「验证并保存」'),{code:'missing_key'});
}
const exactPage=(sender,path)=>typeof sender.url==='string'&&sender.url.split('#')[0]===chrome.runtime.getURL(path);
const top=s=>(!Number.isInteger(s.frameId)||s.frameId===0)&&(!s.documentLifecycle||s.documentLifecycle==='active');
const allowedPage=s=>top(s)&&(exactPage(s,'panel.html')||exactPage(s,'pro/index.html')||exactPage(s,'workbench/workbench.html')||exactPage(s,'deletion.html')||exactPage(s,'analytics.html'));
const fromX=s=>top(s)&&typeof s.url==='string'&&/^https:\/\/x\.com\//.test(s.url);
const canActivate=s=>top(s)&&(exactPage(s,'panel.html')||exactPage(s,'pro/index.html'));
// Do not expose device credentials or payment capabilities to content scripts.
async function publicStatus(options,showBilling=false){
 const {token,tokenExp,card,...state}=await membership.status(options);
 if(showBilling&&refunded(state))await payment.retireClaim(state).catch(()=>{});
 // Only the top-level billing UI needs payment or refund details.
 if(!showBilling){delete state.cardSupport;delete state.refunded;delete state.source;delete state.cardStatus;delete state.waffoStatus;delete state.passType;delete state.subscription;}
 return state;
}
export async function proRequest(msg,sender,readRows){
 if(sender.id!==chrome.runtime.id)throw reason('INVALID_ORIGIN');
 if(msg.kind==='PRO_STATUS'&&sender.frameId>0&&(await cardRequest({op:'check'},sender))?.accepted)
  return publicStatus({fresh:msg.fresh===true});
 const page=allowedPage(sender),external=fromX(sender),collector=top(sender)&&collectionSite(sender);
 if(collector&&msg.kind==='PRO_STATUS'){
  const {status,expiresAt,offline,leaseUntil}=await membership.status({fresh:msg.fresh===true});
  return {status,expiresAt,...(leaseUntil?{leaseUntil}:{}),...(offline?{offline:true}:{})};
 }
 if((collector||external&&Number.isInteger(sender.tab?.id))&&['PRO_OPEN_AI','PRO_AI_READY','PRO_CONTACT'].includes(msg.kind)){
  if(msg.kind!=='PRO_CONTACT'){
   const check=await requirePaid();
   if(msg.kind==='PRO_AI_READY'){const configured=await aiConfigured();check();return {configured};}
  }
  await chrome.tabs.create({url:chrome.runtime.getURL(msg.kind==='PRO_CONTACT'?'pro/index.html':'panel.html#ai'),active:true});
  return null;
 }
 if(!page&&!external)throw reason('INVALID_ORIGIN');
 if(msg.kind==='PRO_STATUS')return publicStatus({fresh:(page||external)&&msg.fresh===true},canActivate(sender));
 if(msg.kind==='PRO_OPEN'&&external){if(!await showCard(sender.tab?.id))await chrome.runtime.openOptionsPage();return null;}
 if(msg.kind==='PRO_OPEN_ANALYTICS'&&external){
  const section=['overview','qual','top','vel','radar','data','diag'].includes(msg.tab)?'analytics-'+msg.tab:'analytics';
  if(!await showCard(sender.tab?.id,'panel',section))await chrome.tabs.create({url:chrome.runtime.getURL('panel.html')+'#'+section,active:true});return null;
 }
 if(!canActivate(sender))throw reason('INVALID_ORIGIN');
 if(msg.kind==='PRO_ACTIVATE'||msg.kind==='PRO_PAIR'){
  const activate=msg.kind==='PRO_ACTIVATE';
  if(activate&&msg.termsAccepted!==true)throw reason('TERMS_REQUIRED');
  const code=activate?normalizeCode(msg.code):null;
  return payment.withIdle(async()=>{
   const s=await membership.status({fresh:true});
   if(s.offline||s.status==='unavailable')throw reason('LICENSE_NETWORK');
   if(s.status==='active')throw reason('LICENSE_STILL_VALID');
   if(s.subscription&&s.subscription.state!=='canceled')throw reason('SUBSCRIPTION_OPEN');
   if(s.cardStatus!=='unbound')throw reason('DEVICE_ALREADY_ACTIVATED');
   if(!['unbound','expired'].includes(s.waffoStatus))throw reason('CARD_SUSPENDED');
   if(!activate)return member.verify('pair');
   const {token,tokenExp,card,...state}=await membership.mutate('activate',code);
   return state;
  });
 }
 if(msg.kind==='PRO_PLANS'){
  const plans=await client.listPlans();
  if(!expectedCatalog(plans))throw reason('PLANS_UNAVAILABLE');
  return plans;
 }
 if(msg.kind==='PRO_PAYMENT_STATUS')return payment.check();
 if(msg.kind==='PRO_RESUME')return payment.resume();
 if(msg.kind==='PRO_CANCEL_SUBSCRIPTION'){
  if(msg.confirmed!==true)throw reason('CONFIRM_REQUIRED');
  const s=await membership.status({fresh:true});
  if(s.offline||!['active','past_due'].includes(s.subscription?.state))throw reason('SUBSCRIPTION_UNAVAILABLE');
  const changed=await client.cancelSubscription();
  await membership.status({fresh:true});
  return changed;
 }
 if(msg.kind==='PRO_BUY'){
  if(msg.termsAccepted!==true)throw reason('TERMS_REQUIRED');
  const plan=planFor(msg.planId);
  if(!plan)throw reason('PLAN_UNAVAILABLE');
  if(plan.billing&&msg.autoRenewAccepted!==true)throw reason('TERMS_REQUIRED');
  if(!plan.billing&&msg.autoRenewAccepted)throw reason('PLAN_UNAVAILABLE');
  return payment.begin(false,{planId:msg.planId});
 }
 if(msg.kind==='PRO_CHECK_DUPLICATES'){
  const license=await publicStatus({fresh:false});
  return {license,summary:license.status==='active'?summarizeCopies(await readRows()):null};
 }
 throw reason('INVALID_ACTION');
}

