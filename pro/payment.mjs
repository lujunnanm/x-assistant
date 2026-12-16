import {receiptStore} from './receipt-store.mjs';
import {reason} from './client.mjs';
import {expectedPlan,expectedCatalog} from './environment.mjs';
export {expectedPlan};

export const PAYMENT_ALARM='dengshen-direct-payment-v1';
const KEY='dengshenDirectPaymentV1';
export const refunded=s=>s?.status==='expired'&&s.refunded===true&&!s.offline;
const KEEP_ISSUE=15*60_000;
export function createPayment({client,membership,chrome,now=Date.now,onNewCard=async()=>{}}){
 const storage=typeof indexedDB==='undefined'?chrome.storage.session:receiptStore(chrome.storage.session);
 let work=Promise.resolve(),lastPoll=-Infinity;
 const serial=fn=>{const next=work.then(fn);work=next.catch(()=>{});return next;};
 const get=async()=>(await storage.get(KEY))[KEY];
 const put=entry=>storage.set({[KEY]:entry});
 const alarm=()=>chrome.alarms.create(PAYMENT_ALARM,{delayInMinutes:1,periodInMinutes:1});
 const stop=()=>chrome.alarms.clear(PAYMENT_ALARM);
 const visible=entry=>!entry?{status:'idle'}:{status:entry.status,action:entry.action,
  ...(entry.status==='pending'&&entry.tabClosed?{tabClosed:true,retryAt:entry.retryAt}:{}),
  ...(entry.status==='expired'?{retryAt:entry.retryAt}:{}),
  ...(Number.isSafeInteger(entry.expiresAt)&&entry.status==='claimed'?{expiresAt:entry.expiresAt}:{})};
 async function settle(entry,receipt){
  if(receipt.action==='new')await onNewCard().catch(()=>{});
  const state=await membership.status({fresh:true});
  if(state.status!=='active'||state.offline||state.expiresAt!==receipt.expiresAt)return {...entry,status:'confirming'};
  return {status:'claimed',action:receipt.action,expiresAt:receipt.expiresAt,keepUntil:now()+KEEP_ISSUE};
 }
 async function clear(){
  await storage.remove(KEY);
  await stop();
  return {status:'idle'};
 }
 // Never erase a new buyer's pending checkout just because their previous
 // billing period was refunded. A completed receipt holds no checkout capability.
 async function retireClaim(license){
  if(!refunded(license))return false;
  const entry=await get();
  if(entry?.status!=='claimed'||entry.ticket)return false;
  await clear();
  return true;
 }
 async function closed(entry){
  delete entry.tabId;
  entry.tabClosed=true;
  await put(entry);
  return visible(entry);
 }
 async function check(){
  let entry=await get();
  if(!entry)return {status:'idle'};
  if(entry.keepUntil<=now())return clear();
  if(!entry.ticket)return visible(entry);
  // 迁移联调期间保存的旧收据：只留查单凭证，移除已消费的一次性链接。
  if(entry.ticket.payUrl||!Number.isSafeInteger(entry.retryAt)){
   const {ref,token,expiresAt}=entry.ticket;
   entry.ticket={ref,token,expiresAt};
   entry.retryAt=expiresAt+60_000;
   await put(entry);
  }
  if(entry.status==='pending'&&!entry.tabClosed){
   let tab;
   if(Number.isInteger(entry.tabId))try{tab=await chrome.tabs.get(entry.tabId);}catch{}
   if(!tab)await closed(entry);
  }
  const elapsed=entry.ticket.expiresAt<=now();
  if(now()-lastPoll<7000&&!elapsed)return visible(entry);
  lastPoll=now();
  try{
   const receipt=await client.readPayment(entry.ticket);
   if(receipt.status==='refunded'){await membership.status({fresh:true}).catch(()=>{});return clear();}
   if(receipt.status==='claimed'&&receipt.action===entry.action){
    entry=await settle(entry,receipt);
    await put(entry);
    if(!entry.ticket)await stop();
    return visible(entry);
   }
  }catch(e){
   if(e.code==='PAYMENT_NEEDS_REVIEW'||e.code==='ORDER_VOID'){
    entry={status:'review',action:entry.action,keepUntil:entry.keepUntil};
    await put(entry);await stop();
    return visible(entry);
   }
   // 离线时保留订单，不将未确认的付款误判为未付款。
   // A live 410 is definitive only once the local deadline has also passed.
   if(!['CHECKOUT_EXPIRED','CHECKOUT_NOT_FOUND','NOT_FOUND'].includes(e.code))return visible(entry);
  }
  if(elapsed&&entry.status!=='confirming'){
   const retryAt=entry.retryAt??entry.ticket.expiresAt+60_000;
   if(now()>=retryAt)return clear();
   return visible({status:'expired',action:entry.action,retryAt});
  }
  return visible(entry);
 }
 // Waffo 链接含一次性凭证。只能切回原标签，不能重放链接或在「返回」时新建订单。
 async function focus(state){
  if(state.status!=='pending'||state.tabClosed)return state;
  const entry=await get();
  try{await chrome.tabs.update(entry.tabId,{active:true});return state;}
  catch{return closed(entry);}
 }
 return {
  check:()=>serial(check),
  retireClaim:license=>serial(()=>retireClaim(license)),
  resume:()=>serial(async()=>focus(await check())),
  recover:()=>serial(async()=>{const entry=await get();if(entry?.ticket){if(!await chrome.alarms.get(PAYMENT_ALARM))await alarm();await check();}else await stop();}),
  // Share the billing queue: an activation and checkout must not race.
  withIdle:fn=>serial(async()=>{
   let order=await check();
   if(order.status==='claimed'&&await retireClaim(await membership.status({fresh:true})))order={status:'idle'};
   if(order.status!=='idle')throw reason(order.status==='review'?'PAYMENT_NEEDS_REVIEW':'CHECKOUT_IN_PROGRESS');
   return fn();
  }),
  begin:(renewOnly=false,{planId}={})=>serial(async()=>{
   const state=await check();
   if(!['idle','claimed'].includes(state.status))return focus(state);
   const license=await membership.status({fresh:true});
   if(state.status==='claimed'&&!await retireClaim(license))return state;
   const action=['active','expired'].includes(license.waffoStatus??license.status)?'extend':'new';
   if((renewOnly&&action!=='extend')||!['active','expired','unbound'].includes(license.status)){
    throw reason(license.reason||'RENEW_CARD_UNAVAILABLE');
   }
   if(license.offline)throw reason('LICENSE_NETWORK');
   if(license.status==='active')throw reason('LICENSE_STILL_VALID');
   if(license.subscription&&license.subscription.state!=='canceled')throw reason('SUBSCRIPTION_OPEN');
   const plans=await client.listPlans();
   if(!expectedCatalog(plans))throw reason('PLAN_UNAVAILABLE');
   const plan=plans.find(p=>p.id===planId);
   if(!expectedPlan(plan))throw reason('PLAN_UNAVAILABLE');
   const {payUrl,ref,token,expiresAt}=await client.startPayment(action,plan);
   if(!client.isCashier(payUrl,plan)||expiresAt<=now())throw reason('LICENSE_RESPONSE');
   const retryAt=expiresAt+60_000;
   const entry={status:'pending',action,ticket:{ref,token,expiresAt},retryAt,keepUntil:retryAt+KEEP_ISSUE};
   lastPoll=-Infinity;
   await put(entry);
   await alarm();
   let tab;
   try{tab=await chrome.tabs.create({url:payUrl});}catch{return closed(entry);}
   await put({...entry,tabId:tab.id});
   return visible(entry);
  }),
 };
}

export function paymentMessage(state){
 if(state?.status==='pending'&&state.tabClosed){
  const retry=state.retryAt?'未付款可在 '+new Date(state.retryAt).toLocaleString('zh-CN')+'（本地时间）后重新检查再试。':'';
  return '收银台已关闭，仍在核对订单。已付款请勿重复支付。'+retry;
 }
 if(state?.status==='pending')return '请在 Waffo 收银台完成付款，付款前请保留原标签页。已付款请勿重复支付。';
 if(state?.status==='confirming'||state?.status==='claimed')return '已收到付款，正在同步浏览器授权。';
 if(state?.status==='review')return '这笔订单需要人工核对，请勿再次付款。';
 if(state?.status==='expired')return '付款会话已失效，正在核对最后状态。若已付款请联系支持，请勿重复付款。';
 return '';
}

export function paymentError(code){
 return code==='TERMS_REQUIRED'?'请先阅读并同意服务条款。':
  ['PLAN_UNAVAILABLE','PLANS_UNAVAILABLE'].includes(code)?'会员卡已变更或不可用，请重新检查。':
  code==='LICENSE_NETWORK'?'网络连接超时，请重新检查授权和订单状态。':
  code==='CHECKOUT_IN_PROGRESS'?'已有未完成的结账，请返回原收银台。若已关窗，请等待原订单过期或联系客服。已付款请勿重复支付。':
  code==='LICENSE_STILL_VALID'?'本期会员仍然有效，到期后可重新购买。':
  code==='SUBSCRIPTION_OPEN'?'当前订阅尚未结束，请先核对自动续费状态，不要重复付款。':
  code==='DEVICE_ALREADY_ACTIVATED'?'本机已绑定，请重新检查。':
  code==='RENEW_CARD_UNAVAILABLE'?'本机的授权状态需要核对，请重新检查。':'暂时无法打开收银台，请重新检查。已付款请勿重复支付。';
}
