import {reason} from './client.mjs';

export const PAYMENT_ALARM='dengshen-direct-payment-v1';
const KEY='dengshenDirectPaymentV1';
const KEEP_ISSUE=15*60_000;
// The server answers these while it has no direct-checkout endpoints.
const NOT_DEPLOYED=['INVALID_ACTION','NOT_FOUND'];

export function createPayment({client,membership,chrome,now=Date.now,onNewCard=async()=>{}}){
 const storage=chrome.storage.session;
 let work=Promise.resolve(),lastPoll=0;
 const serial=fn=>{const next=work.then(fn);work=next.catch(()=>{});return next;};
 const get=async()=>(await storage.get(KEY))[KEY];
 const put=entry=>storage.set({[KEY]:entry});
 const alarm=()=>chrome.alarms.create(PAYMENT_ALARM,{delayInMinutes:1,periodInMinutes:1});
 const stop=()=>chrome.alarms.clear(PAYMENT_ALARM);
 const visible=entry=>!entry?{status:'idle'}:{status:entry.status,action:entry.action,
  ...(Number.isSafeInteger(entry.expiresAt)&&entry.status==='claimed'?{expiresAt:entry.expiresAt}:{})};
 async function settle(entry,receipt){
  // 先清掉旧记录，再查授权（服务器若带回新卡的激活码，会在查询时重新记下）。
  if(receipt.action==='new')await onNewCard().catch(()=>{});
  const state=await membership.status({fresh:true});
  if(state.status!=='active'||state.expiresAt<receipt.expiresAt)return {...entry,status:'confirming'};
  return {status:'claimed',action:receipt.action,expiresAt:receipt.expiresAt,keepUntil:now()+KEEP_ISSUE};
 }
 async function check(){
  let entry=await get();
  if(!entry||entry.keepUntil<=now()){
   if(entry)await storage.remove(KEY);
   await stop();
   return {status:'idle'};
  }
  if(!entry.ticket)return visible(entry);
  if(entry.ticket.expiresAt<=now()){
   entry={status:'expired',action:entry.action,keepUntil:now()+KEEP_ISSUE};
  }else if(now()-lastPoll<7000){
   return visible(entry);
  }else{
   lastPoll=now();
   try{
    const receipt=await client.readPayment(entry.ticket);
    if(receipt.status==='claimed')entry=await settle(entry,receipt);
    else return visible(entry);
   }catch(e){
    if(e.code==='PAYMENT_NEEDS_REVIEW'||e.code==='ORDER_VOID')entry={status:'review',action:entry.action,keepUntil:entry.keepUntil};
    else if(e.code==='CHECKOUT_NOT_FOUND'||e.code==='NOT_FOUND')entry={status:'expired',action:entry.action,keepUntil:now()+KEEP_ISSUE};
    else return visible(entry);
   }
  }
  await put(entry);
  if(!entry.ticket)await stop();
  return visible(entry);
 }
 async function open(entry){
  if(Number.isInteger(entry.tabId)){
   try{await chrome.tabs.update(entry.tabId,{active:true});return true;}
   catch{}
   // Do not automatically open a second cashier after a possibly completed payment.
   return false;
  }
  const tab=await chrome.tabs.create({url:entry.ticket.payUrl});
  await put({...entry,tabId:tab.id});
  return true;
 }
 return {
  check:()=>serial(check),
  async recover(){const entry=await get();if(entry?.ticket&&!await chrome.alarms.get(PAYMENT_ALARM))await alarm();},
  begin:(renewOnly=false,{planId,src='pro'}={})=>serial(async()=>{
   const state=await check();
   if(['pending','confirming'].includes(state.status)){
    return await open(await get())?state:{...state,tabClosed:true};
   }
   if(['review','expired'].includes(state.status))return state;
   const license=await membership.status({fresh:true});
   const action=['active','expired'].includes(license.status)?'extend':'new';
   if((renewOnly&&action!=='extend')||!['active','expired','unbound'].includes(license.status)){
    throw reason(license.reason||'RENEW_CARD_UNAVAILABLE');
   }
   let plan,ticket;
   if(planId!==undefined){
    plan=(await client.listPlans()).find(p=>p.id===planId);
    if(!plan)throw reason('PLAN_UNAVAILABLE');
   }
   try{ticket=await client.startPayment(action,plan);}
   catch(e){
    if(!NOT_DEPLOYED.includes(e.code))throw e;
    // No ticket to track: the buyer redeems the order number on the buy page.
    await chrome.tabs.create({url:plan?plan.url:client.buyUrl(src)});
    return {status:'manual',action};
   }
   const entry={status:'pending',action,ticket,keepUntil:ticket.expiresAt+KEEP_ISSUE};
   await put(entry);
   await alarm();
   await open(entry);
   return visible(entry);
  }),
 };
}

export function paymentMessage(state){
 if(state?.status==='pending')return '请在爱发电确认付款。灯神会自动查单，已付款请勿重复支付。';
 if(state?.status==='manual')return '自动发卡暂未开通。付款后请回购买页填订单号'+(state.action==='extend'?'续费。':'领取激活码。');
 if(state?.status==='confirming')return '已收到付款，正在同步浏览器授权。';
 if(state?.status==='claimed')return (state.action==='extend'?'续费成功，原卡已延长。':'付款成功，已自动开通本机。')+
  (state.expiresAt?'到期：'+new Date(state.expiresAt).toLocaleString():'');
 if(state?.status==='review')return '这笔订单需要人工核对，请勿再次付款。';
 if(state?.status==='expired')return '付款会话已失效。若已付款请联系支持，请勿重复付款。';
 return '';
}

export function paymentError(code){
 return ['INVALID_ACTION','NOT_FOUND'].includes(code)?'自动付款入口尚未上线。':
  code==='DEVICE_ALREADY_ACTIVATED'?'本机已绑定，请点「续费本机」。':
  code==='RENEW_CARD_UNAVAILABLE'?'本机没有可续费的激活码，或授权状态需要核对。':'暂时无法打开爱发电收银台，请稍后重试。';
}
