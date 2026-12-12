import {sendAuthorizationMessage} from '../workbench/grok-connection.mjs';
import {connectPayment} from './payment-ui.mjs';
import {connectCard} from './card-view.mjs';

const $=id=>document.getElementById(id);
const box=$('device-gate'), controls=$('device-open'), shell=document.querySelector('.workspace');
const status=$('device-status'), form=$('device-form'), refresh=$('device-refresh');
const unavailable={"unbound":"当前 Chrome 用户资料尚未激活","other_install":"请联系管理员解绑","suspended":"激活码已停用","expired":"会员已过期","revoked":"激活码已作废","BROWSER_IDENTITY":"无法读写当前 Chrome 的授权凭证，请确认使用普通窗口并重试；不要清除原授权资料。","LICENSE_NOT_CONFIGURED":"在线验卡服务尚未配置。","LICENSE_NETWORK":"暂时无法连接在线验卡后台，请检查网络后重试。","INVALID_CARD":"激活码无效，请粘贴完整的 DB- 激活码。旧版卡和测试卡不能在此使用。","CARD_ALREADY_BOUND":"这张卡已绑定另一个 Chrome 用户资料，请联系管理员解绑。","DEVICE_ALREADY_ACTIVATED":"此 Chrome 用户资料已绑定激活码，请点击重新检查。","ACTIVATION_STALE":"卡的绑定状态已变更，请重新提交激活码。","TRY_LATER":"请求过于频繁，请稍后重试。"};
let current=null,pending=false,loaded=null;
const card=connectCard({box:$('device-card'),statusText:()=>status.textContent});
function show(state){
 current=state.status;
 const active=current==='active'&&state.expiresAt>Date.now();
 if(active){
  // Load original settings only after the first positive online verification.
  if(!loaded)loaded=import('../panel/main.js').catch(error=>{loaded=null;show({status:'unavailable',reason:'SETTINGS_LOAD'});console.error(error);});
 }else{
  status.textContent=unavailable[current]||unavailable[state.reason]||(state.reason==='SETTINGS_LOAD'?'原设置页面加载失败，请刷新。':'暂时无法验证浏览器授权。');
  form.hidden=!['unbound','expired','revoked'].includes(current);
 }
 shell.hidden=!active;shell.inert=!active;
 box.hidden=active;
 controls.dataset.status=current;
 $('device-renew').hidden=current!=='expired';
}
async function act(kind,data={}){
 if(pending)return;
 pending=true;refresh.disabled=true;$('device-activate').disabled=true;
 try{
  const r=await sendAuthorizationMessage(kind,data);
  if(!r?.ok)throw Object.assign(Error('授权未完成'),{code:r?.code});
  if(kind==='PRO_ACTIVATE')$('device-code').value='';
  show(r.state);
 }catch(e){
  if(kind!=='PRO_ACTIVATE')show({status:'unavailable',reason:e.code||'LICENSE_NETWORK'});
  else status.textContent=unavailable[e.code]||'激活未完成，请重新检查后再试。';
 }finally{pending=false;refresh.disabled=false;$('device-activate').disabled=false;if(!box.hidden)card.refresh();}
}
form.addEventListener('submit',e=>{e.preventDefault();const code=$('device-code').value;act('PRO_ACTIVATE',{code});});
refresh.addEventListener('click',()=>act('PRO_STATUS',{fresh:true}));
connectPayment({buy:$('device-buy'),renew:$('device-renew'),feedback:$('device-payment-status'),
 onClaim:()=>act('PRO_STATUS')});
const tick=()=>{if(!document.hidden)act('PRO_STATUS');};
const timer=setInterval(tick,15_000);window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
document.addEventListener('visibilitychange',tick);tick();
