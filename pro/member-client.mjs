// Authorization uses the original license service. No activation codes, admin
// keys, operation tokens or transfer proofs are ever sent to the payment API.
import {browserIdentity,signChallenge} from './browser-identity.mjs';
import {MEMBER_API} from './environment.mjs';
import {reason} from './client.mjs';
const known=new Set(['active','expired','unbound','suspended','revoked','other_install']);
export function normalizeCode(raw){
 const code=typeof raw==='string'?raw.trim().toUpperCase():'';
 if(!/^DB-[0-9A-F]{32}$/.test(code))throw reason('INVALID_CARD');
 return code;
}
export function createMemberClient({identity=browserIdentity,fetchFn=fetch,now=Date.now}={}){
 async function post(path,value){
  let r,data;
  try{
   r=await fetchFn(MEMBER_API+'/v1/member/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(value),credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(13500)});
   data=await r.json();
  }catch{throw reason('LICENSE_NETWORK');}
  if(!r.ok)throw reason(/^[A-Z_]{3,48}$/.test(data?.error)?data.error:'LICENSE_NETWORK');
  if(!data||typeof data!=='object')throw reason('LICENSE_RESPONSE');
  return data;
 }
 async function verify(action,raw){
  if(!['activate','status','pair'].includes(action))throw reason('INVALID_ACTION');
  const extra=action==='activate'?{code:normalizeCode(raw)}:{};
  const {privateKey,publicKey,installId}=await identity();
  const {challenge}=await post('challenge',{action,publicKey,installId,...extra});
  if(typeof challenge!=='string'||challenge.length>1400||!/^[-_a-zA-Z0-9]+\.[-_a-zA-Z0-9]{43}$/.test(challenge))throw reason('LICENSE_RESPONSE');
  const signature=await signChallenge(privateKey,challenge);
  const result=await post('prove',{publicKey,challenge,signature});
  if(action==='pair'){
   const {pairCode,expiresAt}=result;
   if(typeof pairCode!=='string'||pairCode.length>700||!/^DS1\.[\w-]+\.[\w-]{43}$/.test(pairCode)||
      !Number.isSafeInteger(expiresAt)||expiresAt<=now())throw reason('LICENSE_RESPONSE');
   return {pairCode,expiresAt};
  }
  const {status,expiresAt,features,source,cardStatus,waffoStatus,refunded,token,tokenExp}=result;
  if(!known.has(status)||!known.has(cardStatus)||!known.has(waffoStatus)||!Array.isArray(features)||
    !(expiresAt===null||Number.isSafeInteger(expiresAt))||
    !(source==='card'?status===cardStatus:source==='waffo'?status===waffoStatus:source===null&&status==='unbound')||
    (refunded===true&&(status!=='expired'||source!=='waffo')))throw reason('LICENSE_RESPONSE');
  const state={status,expiresAt,source,cardStatus,waffoStatus};
  const lookup=result.cardSupport;
  if(source==='card'&&['active','suspended','expired'].includes(status)&&
     typeof lookup?.ref==='string'&&/^DS-[A-F0-9]{8}-[A-F0-9]{8}$/.test(lookup.ref)&&
     typeof lookup.tail==='string'&&/^[A-F0-9]{4}$/.test(lookup.tail)){
   state.cardSupport={ref:lookup.ref,tail:lookup.tail};
  }
  if(['monthly','trial','subscription'].includes(result.passType))state.passType=result.passType;
  if(result.subscription!=null){
   const {state:billing,paidUntil}=result.subscription;
   if(!['active','past_due','canceling','canceled'].includes(billing)||
      !Number.isSafeInteger(paidUntil)||paidUntil<=0)throw reason('LICENSE_RESPONSE');
   state.subscription={state:billing,paidUntil};
  }
  if(status==='active'){
   if(expiresAt<=now()||!features.includes('pro'))throw reason('LICENSE_RESPONSE');
   if(typeof token==='string'&&token.length<=1024&&/^[\w-]+(\.[\w-]+){2}$/.test(token)&&
      Number.isSafeInteger(tokenExp)&&tokenExp>now()&&tokenExp<=expiresAt)Object.assign(state,{token,tokenExp});
  }
  if(refunded===true)state.refunded=true;
  return state;
 }
 return {verify};
}
