import {sendAuthorizationMessage} from '../workbench/grok-connection.mjs';
import {connectPayment} from './payment-ui.mjs';
import {connectCard} from './card-view.mjs';

const $=id=>document.getElementById(id);
const states={active:'已激活 · 此浏览器可用',unbound:'当前 Chrome 用户资料尚未激活',other_install:'此卡已绑定到另一个安装实例，请联系管理员',expired:'会员已到期，可以续费本机激活码',suspended:'激活码已停用，请联系管理员',revoked:'激活码已作废，请联系管理员更换'};
const errors={"BROWSER_IDENTITY":"无法读写当前 Chrome 的授权凭证，请确认使用普通窗口并重试；不要清除原授权资料。","LICENSE_NOT_CONFIGURED":"在线验卡服务尚未配置。","LICENSE_NETWORK":"暂时无法连接在线验卡后台，请检查网络后重试。","INVALID_CARD":"激活码无效，请粘贴完整的 DB- 激活码。旧版卡和测试卡不能在此使用。","CARD_ALREADY_BOUND":"这张卡已绑定另一个 Chrome 用户资料，请联系管理员解绑。","DEVICE_ALREADY_ACTIVATED":"此 Chrome 用户资料已绑定激活码，请点击重新检查。","ACTIVATION_STALE":"卡的绑定状态已变更，请重新提交激活码。","TRY_LATER":"请求过于频繁，请稍后重试。"};
let pending=false,current=null;
const card=connectCard({box:$('card-info'),statusText:()=>$('state').textContent});
const updateButtons=()=>{
 $('refresh').disabled=pending;
 $('submit').disabled=pending;
 $('renew').hidden=!['active','expired'].includes(current);
};
function render(state){
 current=state.status;$('state').textContent=states[current]||'授权状态未知';$('state').removeAttribute('data-error');
 $('expiration').textContent=state.expiresAt?'到期时间：'+new Date(state.expiresAt).toLocaleString():'';
 $('activate').hidden=!['unbound','revoked','expired'].includes(current);updateButtons();
}
async function act(kind,data={}){
 if(pending)return;
 pending=true;updateButtons();
 try{
  const response=await sendAuthorizationMessage(kind,data);
  if(!response?.ok)throw Error(response?.code||'LICENSE_RESPONSE');
  if(kind==='PRO_ACTIVATE')$('code').value='';
  render(response.state);
 }catch(e){
  const was=current;current=null;$('state').setAttribute('data-error','');$('state').textContent=errors[e.message]||'验证没有完成，请重新检查。';
  $('expiration').textContent='';$('activate').hidden=kind!=='PRO_ACTIVATE'&&!['unbound','expired','revoked'].includes(was);
 }finally{pending=false;updateButtons();card.refresh();}
}
$('activate').addEventListener('submit',e=>{e.preventDefault();const code=$('code').value;act('PRO_ACTIVATE',{code});});
$('refresh').addEventListener('click',()=>act('PRO_STATUS',{fresh:true}));
connectPayment({buy:$('buy'),renew:$('renew'),feedback:$('payment-status'),onClaim:()=>act('PRO_STATUS')});
act('PRO_STATUS');
