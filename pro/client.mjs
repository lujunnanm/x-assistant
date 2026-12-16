import {browserIdentity,signChallenge} from './browser-identity.mjs';
import {PAY_HOSTS,skuFor,expectedPlan,expectedCatalog,planFor} from './environment.mjs';
// Only canonical, live Waffo checkout sessions; never replay an external product link.
export const payUrlOk=(url,hosts=PAY_HOSTS)=>url instanceof URL&&url.protocol==='https:'&&!url.username&&!url.password&&
 !url.href.includes('#')&&!url.port&&PAY_HOSTS.includes(url.hostname)&&hosts.includes(url.hostname);
const checkoutPath=/^\/(?:[\w.%-]+\/)*checkout\/cs_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const known=new Set(['active','unbound','other_install','expired','suspended','revoked']);
export const reason=code=>Object.assign(new Error(code),{code});

export function createProClient({base,fetchFn=fetch,identity=browserIdentity,sign=signChallenge,now=Date.now,payHosts=PAY_HOSTS}){
 async function api(path,body){
  let response,data;
  try{
   response=await fetchFn(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    signal:AbortSignal.timeout(path==='/pay/checkout/extension-start'?19000:10000),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   data=await response.json();
  }catch{throw reason('LICENSE_NETWORK');}
  if(!response.ok)throw reason(typeof data?.error==='string'?data.error:'LICENSE_NETWORK');
  return data;
 }
 async function deviceProof(action,plan){
  const {publicKey,installId,privateKey}=await identity();
  const {challenge}=await api('/v1/browser/challenge',{action,publicKey,installId,...(plan?{plan}:{})});
  if(typeof challenge!=='string'||challenge.length>1400||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]{43}$/.test(challenge))throw reason('LICENSE_RESPONSE');
  const signature=await sign(privateKey,challenge);
  return {publicKey,challenge,signature};
 }
 async function verify(action){
  if(action!=='status')throw reason('INVALID_ACTION');
  const proof=await deviceProof(action);
  const {status,expiresAt,features,token,tokenExp,refunded,subscription}=await api('/v1/browser/prove',proof);
  if(!known.has(status)||(expiresAt!==null&&!Number.isSafeInteger(expiresAt))||!Array.isArray(features))throw reason('LICENSE_RESPONSE');
  if(status==='active'&&(expiresAt===null||expiresAt<=now()||!features.includes('pro')))throw reason('LICENSE_RESPONSE');
  const hasToken=typeof token==='string'&&token.length<=1024&&/^[-_A-Za-z0-9]+(\.[-_A-Za-z0-9]+){2}$/.test(token)&&Number.isSafeInteger(tokenExp);
  const result=hasToken?{status,expiresAt,token,tokenExp}:{status,expiresAt};
  if(subscription!=null||(refunded===true&&status!=='expired'))throw reason('LICENSE_RESPONSE');
  if(refunded===true)result.refunded=true;
  return result;
 }
 async function listPlans(){
  let response,data;
  try{
   response=await fetchFn(base+'/pay/plans?channel=waffo',{signal:AbortSignal.timeout(8_000),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   data=await response.json();
  }catch{throw reason('LICENSE_NETWORK');}
  const plans=data?.plans;
  if(!response.ok||!expectedCatalog(plans)||data.autoCheckout!==true||
     !plans.every(p=>typeof p.label==='string'&&p.label.trim()))
   throw reason('PLANS_UNAVAILABLE');
  return plans.map(p=>({...planFor(p.id),label:p.label.trim().slice(0,40)}));
 }
 function isCashier(link,plan){
  if(typeof link!=='string'||!/^https:\/\/(checkout|pancake)\.waffo\.ai\//.test(link)||/[\s\\]/.test(link))return false;
  try{
   const url=new URL(link);
   // Authenticated subscription checkout. A one-time payment can never carry a buyer token.
   if(plan?.billing==='monthly'){
    if(!expectedPlan(plan)||!/^#token=[A-Za-z0-9._-]{32,4096}$/.test(url.hash))return false;
    url.hash='';
   }
   return payUrlOk(url,payHosts)&&checkoutPath.test(url.pathname)&&!/%(?:2f|5c|3f|23)/i.test(url.pathname)&&
    (!link.includes('?')||url.search==='?pid='+skuFor(plan));
  }catch{return false;}
 }
 async function startPayment(action,plan){
  if(!expectedPlan(plan))throw reason('PLAN_UNAVAILABLE');
  if(action!=='new'&&action!=='extend')throw reason('INVALID_ACTION');
  const proof=await deviceProof(action==='extend'?'renew-checkout':'purchase-checkout',plan.id);
  const {ref,token,expiresAt,payUrl,action:returned,plan:returnedPlan}=await api('/pay/checkout/extension-start',
   {...proof,plan:plan.id,channel:'waffo'});
  // Waffo 收银台链接里不带我们的订单号，所以由服务器回传所选套餐 id；不一致就不打开，避免付错套餐。
  if(returnedPlan!==plan.id||returned!==action||!/^ds[a-f0-9]{32}$/.test(ref)||!(/^[a-f0-9]{64}$/).test(token)||
     !Number.isSafeInteger(expiresAt)||expiresAt<=now()||!isCashier(payUrl,plan))
   throw reason('LICENSE_RESPONSE');
  return {ref,token,expiresAt,payUrl};
 }
 async function readPayment({ref,token}){
  const {status,action,expiresAt}=await api('/pay/checkout/status',{ref,token});
  if(status==='pending'||status==='refunded')return {status};
  if(status!=='claimed'||!['new','extend'].includes(action)||!Number.isSafeInteger(expiresAt))throw reason('LICENSE_RESPONSE');
  return {status,action,expiresAt};
 }
 async function cancelSubscription(){
  const proof=await deviceProof('cancel-subscription');
  const {state}=await api('/pay/subscription/cancel',proof);
  if(!['canceling','canceled'].includes(state))throw reason('LICENSE_RESPONSE');
  return {state};
 }
 return {verify,listPlans,startPayment,readPayment,isCashier,cancelSubscription};
}

export function summarizeCopies(rows){
 const groups=new Map();
 for(let i=0;i<rows.length;i++){
  const value=typeof rows[i].text==='string'?rows[i].text.normalize('NFC').replace(/\s+/gu,' ').trim():'';
  if(!value)continue;
  let group=groups.get(value);if(!group){group={count:0,excerpt:value.slice(0,100),positions:[]};groups.set(value,group);}
  group.count++;if(group.positions.length<20)group.positions.push(i+1);
 }
 const repeated=[...groups.values()].filter(group=>group.count>1).sort((a,b)=>b.count-a.count);
 return {total:rows.length,duplicateCount:repeated.length,groups:repeated.slice(0,20)};
}
