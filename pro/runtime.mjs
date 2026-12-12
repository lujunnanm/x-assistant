import {createProClient,summarizeCopies,reason} from './client.mjs';
import {createAccess} from './access.mjs';
import {LICENSE_API} from './environment.mjs';
import {storeToken} from './prompts.mjs';
import {createPayment,PAYMENT_ALARM} from './payment.mjs';
import {readCard,rememberCard,forgetCard} from './card.mjs';
import {browserIdentity} from './browser-identity.mjs';

const client=createProClient({base:LICENSE_API});
let halt=()=>{},notice=()=>{};
// 6.6：上次通过的授权和第一次连不上的时间，供后台/浏览器重启后继续计算 1 小时宽限。
const GRACE_KEY='dengshenLicenseGraceV1';
const graceMemory={
 load:async()=>(await chrome.storage.local.get(GRACE_KEY))[GRACE_KEY]||null,
 save:value=>value?chrome.storage.local.set({[GRACE_KEY]:value}):chrome.storage.local.remove(GRACE_KEY),
};
export const membership=createAccess({
 verify:client.verify,
 memory:graceMemory,
 onLocked:value=>halt(value),
 onNotice:value=>notice(value),
 onUpdate:value=>{
  // 宽限中的结果是旧答复，不重写激活码和令牌（令牌没过期时提示词照样能用）。
  if(value.offline)return;
  if(value.card)rememberCard(chrome.storage.local,value.card,true).catch(()=>{});
  // 令牌仅存会话内存（chrome.storage.session），重启即失，不落盘。
  if(value.status==='active'&&value.token)storeToken({token:value.token,tokenExp:value.tokenExp}).catch(()=>{});
  else storeToken(null).catch(()=>{});
 },
});
const payment=createPayment({client,membership,chrome,onNewCard:()=>forgetCard(chrome.storage.local)});
chrome.alarms.onAlarm?.addListener(alarm=>{
 if(alarm.name===PAYMENT_ALARM)payment.check().catch(()=>{});
});
payment.recover().catch(()=>{});
export const onMembershipLocked=callback=>{halt=callback;};
export const onMembershipNotice=callback=>{notice=callback;};
const exactPage=(sender,path)=>typeof sender.url==='string'&&sender.url.split('#')[0]===chrome.runtime.getURL(path);
const top=s=>(!Number.isInteger(s.frameId)||s.frameId===0)&&(!s.documentLifecycle||s.documentLifecycle==='active');
const allowedPage=s=>top(s)&&(exactPage(s,'panel.html')||exactPage(s,'pro/index.html')||exactPage(s,'workbench/workbench.html')||exactPage(s,'deletion.html'));
const fromX=s=>top(s)&&typeof s.url==='string'&&/^https:\/\/x\.com\//.test(s.url);
const canActivate=s=>top(s)&&(exactPage(s,'panel.html')||exactPage(s,'pro/index.html'));
// 激活码和本机编号各自读取，验卡服务连不上时照样能看到。
async function cardInfo(){
 const [card,identity]=await Promise.all([readCard(chrome.storage.local).catch(()=>null),browserIdentity().catch(()=>null)]);
 const {version,version_name}=chrome.runtime.getManifest();
 return {card:card?.code||null,bound:card?.bound===true,deviceId:identity?.installId||null,version:version_name||version};
}
async function activate(code){
 let bound=false,rejected=false;
 try{
  const state=await membership.mutate('activate',code);
  bound=['active','expired','suspended','revoked'].includes(state.status);
  return state;
 }catch(e){rejected=e.code==='INVALID_CARD';throw e;}
 finally{if(!rejected)await rememberCard(chrome.storage.local,code,bound).catch(()=>{});}
}
export async function proRequest(msg,sender,readRows){
 if(sender.id!==chrome.runtime.id)throw reason('INVALID_ORIGIN');
 const page=allowedPage(sender),external=fromX(sender);
 if(!page&&!external)throw reason('INVALID_ORIGIN');
 if(msg.kind==='PRO_STATUS')return membership.status({fresh:(page||external)&&msg.fresh===true});
 if(msg.kind==='PRO_CARD'&&(external||canActivate(sender)))return cardInfo();
 if(msg.kind==='PRO_OPEN'&&external){await chrome.runtime.openOptionsPage();return null;}
 if(canActivate(sender)||external){
  if(msg.kind==='PRO_BUY')return payment.begin(false,{planId:typeof msg.planId==='string'?msg.planId:undefined,src:external?'float':'pro'});
  if(msg.kind==='PRO_PAYMENT_STATUS')return payment.check();
  // Plan URLs stay in the background; pages only name a plan by id.
  if(msg.kind==='PRO_PLANS')return (await client.listPlans()).map(({url,...plan})=>plan);
 }
 if(msg.kind==='PRO_CLAIM_PAGE'&&external){await chrome.tabs.create({url:client.buyUrl('float')});return null;}
 if(!canActivate(sender))throw reason('INVALID_ORIGIN');
 if(msg.kind==='PRO_RENEW')return payment.begin(true);
 if(msg.kind==='PRO_ACTIVATE')return activate(msg.code);
 if(msg.kind==='PRO_CHECK_DUPLICATES'){
  const license=await membership.status({fresh:true});
  return {license,summary:license.status==='active'?summarizeCopies(await readRows()):null};
 }
 throw reason('INVALID_ACTION');
}

const always=new Set(['ACTION_SETTLE','REPLY_SETTLE','FOLLOWBACK_SETTLE','STOP_ALL','WORKSPACE_HELLO','SERVICE_GET']);
const sensitive=new Set(['SERVICE_SET','SERVICE_REPAIR','SERVICE_REPLACE_WORKER','SERVICE_TRIAL_ONCE','ACTION_ACQUIRE','FOLLOW_NOW']);
export function operationPolicy(kind,msg){
 if(always.has(kind)||(kind==='SERVICE_SET'&&msg.enabled===false&&Object.keys(msg.selected||{}).length===0))return {check:false};
 return {check:true,fresh:sensitive.has(kind)};
}
