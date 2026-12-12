import {browserIdentity,signChallenge} from './browser-identity.mjs';
const CARD=/^DB-[A-F0-9]{32}$/;
const known=new Set(['active','unbound','other_install','expired','suspended','revoked']);
export const reason=code=>Object.assign(new Error(code),{code});

export function createProClient({base,fetchFn=fetch,identity=browserIdentity,sign=signChallenge,now=Date.now}){
 async function api(path,body){
  let response,data;
  try{
   response=await fetchFn(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    signal:AbortSignal.timeout(8_000),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   data=await response.json();
  }catch{throw reason('LICENSE_NETWORK');}
  if(!response.ok)throw reason(typeof data?.error==='string'?data.error:'LICENSE_NETWORK');
  return data;
 }
 async function deviceProof(action,code){
  const {publicKey,installId,privateKey}=await identity();
  const {challenge}=await api('/v1/browser/challenge',{action,publicKey,installId,...(action==='activate'?{code}:{})});
  if(typeof challenge!=='string'||challenge.length>1400||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]{43}$/.test(challenge))throw reason('LICENSE_RESPONSE');
  const signature=await sign(privateKey,challenge);
  return {publicKey,challenge,signature};
 }
 async function verify(action,rawCode){
  const code=typeof rawCode==='string'?rawCode.trim().toUpperCase():'';
  if(action==='activate'&&!CARD.test(code))throw reason('INVALID_CARD');
  if(!['status','activate'].includes(action))throw reason('INVALID_ACTION');
  const proof=await deviceProof(action,code);
  const {status,expiresAt,features,token,tokenExp,code:serverCard}=await api('/v1/browser/prove',proof);
  if(!known.has(status)||(expiresAt!==null&&!Number.isSafeInteger(expiresAt))||!Array.isArray(features))throw reason('LICENSE_RESPONSE');
  if(status==='active'&&(expiresAt===null||expiresAt<=now()||!features.includes('pro')))throw reason('LICENSE_RESPONSE');
  const hasToken=typeof token==='string'&&token.length<=1024&&/^[-_A-Za-z0-9]+(\.[-_A-Za-z0-9]+){2}$/.test(token)&&Number.isSafeInteger(tokenExp);
  const result=hasToken?{status,expiresAt,token,tokenExp}:{status,expiresAt};
  return CARD.test(serverCard)?{...result,card:serverCard}:result;
 }
 async function listPlans(){
  let response,data;
  try{
   response=await fetchFn(base+'/pay/plans',{signal:AbortSignal.timeout(8_000),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   data=await response.json();
  }catch{throw reason('LICENSE_NETWORK');}
  const plans=data?.plans;
  if(!response.ok||!Array.isArray(plans)||!plans.length||plans.length>12)throw reason('PLANS_UNAVAILABLE');
  const parsed=plans.map(plan=>{
   let url;
   try{url=new URL(plan?.url);}catch{throw reason('PLANS_UNAVAILABLE');}
   const label=typeof plan.label==='string'?plan.label.trim().slice(0,40):'';
   const id=url.searchParams.get('plan_id')||url.pathname.split('/').pop();
   if(!label||!id||!Number.isSafeInteger(plan.days)||plan.days<=0||!Number.isSafeInteger(plan.cents)||plan.cents<=0||
      url.origin!=='https://afdian.com'||url.username||url.password)throw reason('PLANS_UNAVAILABLE');
   return {id,label,days:plan.days,cents:plan.cents,url:url.href};
  });
  if(new Set(parsed.map(p=>p.id)).size!==parsed.length)throw reason('PLANS_UNAVAILABLE');
  return parsed;
 }
 const buyUrl=src=>base+'/buy?src='+(src==='float'?'float':'pro');
 async function startPayment(action,plan){
  if(action!=='new'&&action!=='extend')throw reason('INVALID_ACTION');
  const proof=await deviceProof(action==='extend'?'renew-checkout':'purchase-checkout');
  const {ref,token,expiresAt,payUrl,action:returned}=await api('/pay/checkout/extension-start',
   plan?{...proof,plan:plan.id,days:plan.days}:proof);
  let url;
  try{url=new URL(payUrl);}catch{throw reason('LICENSE_RESPONSE');}
  // The cashier must be for the chosen plan, so a different one is never opened silently.
  if((plan&&url.searchParams.get('plan_id')!==plan.id)||returned!==action||!/^ds[a-f0-9]{32}$/.test(ref)||!(/^[a-f0-9]{64}$/).test(token)||
     !Number.isSafeInteger(expiresAt)||expiresAt<=now()||url.origin!=='https://afdian.com'||
     url.pathname!=='/order/create'||url.username||url.password||url.hash||url.searchParams.get('custom_order_id')!==ref)
   throw reason('LICENSE_RESPONSE');
  return {ref,token,expiresAt,payUrl:url.href};
 }
 async function readPayment({ref,token}){
  const {status,action,expiresAt}=await api('/pay/checkout/status',{ref,token});
  if(status==='pending')return {status};
  if(status!=='claimed'||!['new','extend'].includes(action)||!Number.isSafeInteger(expiresAt))throw reason('LICENSE_RESPONSE');
  return {status,action,expiresAt};
 }
 return {verify,listPlans,buyUrl,startPayment,readPayment};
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

export function createProHandler({license,readRows}){
 return async msg=>{
  if(msg.kind==='PRO_STATUS')return license.verify('status');
  if(msg.kind==='PRO_ACTIVATE')return license.verify('activate',msg.code);
  if(msg.kind==='PRO_CHECK_DUPLICATES'){
   const state=await license.verify('status'); // Never honor a UI cache or a previous result.
   if(state.status!=='active')return {license:state,summary:null};
   return {license:state,summary:summarizeCopies(await readRows())};
  }
  throw reason('INVALID_ACTION');
 };
}
