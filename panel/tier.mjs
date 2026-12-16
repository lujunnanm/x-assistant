import {$,send} from './ui.js';
import {remaining} from '../pro/countdown.mjs';
import {createCountdown} from './countdown.mjs';

const DAY=86_400_000,REMIND_MS=3*DAY,LEASE_REMIND_MS=DAY;

const LABELS={
 checking:'正在核对会员状态',unbound:'免费版',expired:'会员已到期',suspended:'会员已停用',
 revoked:'会员已失效',refunded:'月卡已退款',other_install:'已绑定其他浏览器',unavailable:'暂时无法核验，请联网后重试'
};
// A membership confirmed earlier stays usable while the server cannot be
// reached, until leaseUntil (at most 72 hours after the last confirmation).
const leased=(state,t=Date.now())=>!state?.offline||state.leaseUntil>t;
function tierOf(state){
 if(!state||state.status==='unavailable'||!leased(state))return 'unavailable';
 if(state.refunded===true)return 'refunded';
 if(state.status==='active'){
  if(!Number.isSafeInteger(state.expiresAt))return 'unavailable';
  return state.expiresAt>Date.now()?'active':'expired';
 }
 return Object.hasOwn(LABELS,state.status)?state.status:'unavailable';
}

// Membership changes never reload the panel, discard drafts, or start tasks.
// Keep native fieldsets disabled as well as inert: loading child settings
// asynchronously may independently change a child control's disabled state.
export function initPanelTier(){
 const groups=document.querySelectorAll('fieldset[data-member-only]');
 let status,deadline=0,expiry,busy=false,disposed=false,lastCheck=-Infinity,dirty=false,latest=null;
 const refresh=$('tier-refresh');
 const displayRemaining=createCountdown($('tier-countdown'),()=>{},'剩 ');
 // A reminder strip only when action is needed: the last 3 days without
 // auto-renewal, or the last day of offline grace.
 function remind(){
  const t=Date.now(),active=status==='active'&&latest;
  if(!active)return;
  const lease=latest.offline&&latest.leaseUntil<latest.expiresAt&&latest.leaseUntil-t<LEASE_REMIND_MS;
  const renewing=['active','past_due'].includes(latest.subscription?.state);
  const text=lease?'会员核验暂时连不上，请在 '+remaining(latest.leaseUntil-t)+' 内联网一次，否则自动模块会暂停':
   !renewing&&latest.expiresAt-t<REMIND_MS?'会员还剩 '+remaining(latest.expiresAt-t)+'，到期后会员功能会停止':'';
  $('tier-bar').hidden=!text;
  if(text)$('tier-status').textContent=text;
 }
 // A 30-day pass is longer than a signed 32-bit JS timer. Re-arm from the
 // absolute deadline instead of wrapping the delay and expiring it immediately.
 function scheduleExpiry(){
  clearTimeout(expiry);
  if(!deadline||disposed)return;
  expiry=setTimeout(()=>{
   if(deadline>Date.now())return scheduleExpiry();
   expire();
  },Math.min(2147483647,Math.max(0,deadline-Date.now())));
 }
 // until: when this answer stops unlocking the panel (expiry, or the end of
 // offline grace). The countdown always shows the membership expiry.
 function render(next,until=0){
  const active=next==='active';
  deadline=active?until:0;
  displayRemaining(active&&latest?latest.expiresAt:0);
  scheduleExpiry();
  if(status===next)return remind();
  status=next;
  document.documentElement.dataset.tier=active?'pro':next==='checking'?'checking':'free';
  $('tier-bar').hidden=active;
  $('tier-status').textContent=LABELS[next]||'会员已开通';
  $('tier-open').textContent=['unbound','expired'].includes(next)?'开通或激活':'会员与付款';
  for(const group of groups){
   group.disabled=!active;
   group.toggleAttribute('inert',!active);
  }
  document.dispatchEvent(new CustomEvent('ds-tier-change',{detail:{active,status}}));
  remind();
 }
 function expire(){
  if(!deadline||Date.now()<deadline)return;
  render(latest&&Date.now()<latest.expiresAt?'unavailable':'expired');
  if(!document.hidden)check();
 }
 async function check(fresh=false){
  expire();
  if(disposed||busy)return;
  busy=true;refresh.disabled=true;
  dirty=false;lastCheck=Date.now();
  try{
   const result=await send('PRO_STATUS',{fresh});
   latest=result;
   if(!disposed)render(tierOf(result),result?.offline?Math.min(result.expiresAt,result.leaseUntil):result?.expiresAt);
  }catch{if(!disposed)render('unavailable');}
  finally{busy=false;refresh.disabled=false;}
 }
 // These are local worker-cache queries; the worker owns the network cadence
 // (every 3 hours for members). Only the button asks the server right away.
 const wake=()=>{
  if(document.hidden)return;
  if(dirty||Date.now()-lastCheck>=60_000||deadline&&deadline<=Date.now()||
     !deadline&&Date.now()-lastCheck>=2000)check();
 };
 const timer=setInterval(()=>{if(!document.hidden){check();remind();}},60_000);
 // A payment or a revocation in another tab can change the worker's stored
 // verification snapshot. It is only a wake-up signal, never proof of access.
 const changed=(changes,area)=>{
  if(area!=='local'||!changes.dengshenLicenseGraceV1)return;
  dirty=true;
  if(!document.hidden)check();
 };
 chrome.storage.onChanged.addListener(changed);
 refresh.onclick=()=>check(true);
 document.addEventListener('visibilitychange',wake);
 window.addEventListener('focus',wake);
 window.addEventListener('pageshow',wake);
 window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  disposed=true;clearInterval(timer);clearTimeout(expiry);
  chrome.storage.onChanged.removeListener?.(changed);
  document.removeEventListener('visibilitychange',wake);
  window.removeEventListener('focus',wake);
  window.removeEventListener('pageshow',wake);
 });
 render('checking');
 return check();
}
