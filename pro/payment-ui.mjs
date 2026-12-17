import {createTerms} from './terms.mjs';
import {paymentError,paymentMessage,refunded} from './payment.mjs';
import {expectedCatalog,planFor} from './environment.mjs';
import {sendAuthorizationMessage} from '../workbench/grok-connection.mjs';
import {createCountdown} from '../panel/countdown.mjs';
import {supportInstallId} from './browser-identity.mjs';

const accounts={unbound:'当前浏览器尚未开通',active:'当前浏览器已开通',expired:'会员已到期',suspended:'会员已停用',revoked:'授权已作废',other_install:'已绑定其他用户资料',unavailable:'暂时无法连接授权服务'};
const date=ts=>new Date(ts).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'UTC'})+' UTC';
const cardExpired='本机绑定的手动激活码已到期。请联系客服续期，或由客服解绑后再使用新码。';
// Use only the verified catalog, never the display label or a DOM value,
// for the price, currency and duration.
const oneDay=p=>p.days===1;
const recurring=p=>p?.billing==='monthly';
const monthlyCard=p=>!recurring(p)&&!oneDay(p);
const amount=p=>p.currency==='CNY'?'¥'+(p.cents/100):'US$'+(p.cents/100).toFixed(2);
const planTitle=p=>recurring(p)?'连续包月':oneDay(p)?'1 天体验卡':'30 天月卡';
function createSupportNumber(host){
 const label=document.createElement('span'),number=document.createElement('code');
 const copy=document.createElement('button'),feedback=document.createElement('small');
 label.textContent='浏览器编号';number.tabIndex=0;
 copy.type='button';copy.className='secondary';copy.textContent='复制编号';
 feedback.setAttribute('role','status');
 host.append(label,number,copy,feedback);
 let value=null;
 copy.addEventListener('click',async()=>{
  if(!value)return;
  const id=value;
  try{
   await window.navigator.clipboard.writeText(id);
   if(value===id)feedback.textContent='编号已复制，请发给客服。';
  }catch{
   if(value!==id)return;
   feedback.textContent='请选中并手动复制编号。';
   number.focus();
   const selection=window.getSelection();
   selection?.selectAllChildren(number);
  }
 });
 return (id,card)=>{
  label.textContent=card?'授权编号 · 激活码尾号 '+card.tail:'浏览器编号';
  copy.textContent=card?'复制授权编号':'复制编号';
  if(id===value&&id)return;
  value=id;number.textContent=id||'';
  copy.hidden=number.hidden=!id;
  feedback.textContent=id?'':'暂时无法读取编号，请在原浏览器重新检查，或凭订单号联系客服。';
 };
}
// Informational only. Never put reference prices in the checkout catalog.
function showReferencePrices(list){
 const price=id=>amount(planFor(id));
 for(const [title,term,value] of [
  ['30 天月卡','一次性付款',price('pro-30d-cny')+' 或 '+price('pro-30d-usd')],
  ['1 天体验卡','24 小时 · 一次性付款',price('test-usd-1')],
  ['连续包月','每月自动续费',price('pro-monthly')+'/月']
 ]){
  const row=document.createElement('li');
  for(const [tag,text] of [['strong',title],['span',term],['b',value]]){
   const part=document.createElement(tag);part.textContent=text;row.append(part);
  }
  list.append(row);
 }
}
const cardErrors={
 SUBSCRIPTION_OPEN:'当前订阅尚未结束，请先核对自动续费状态。',
 INVALID_CARD:'激活码无效，请核对完整号码或联系发码客服。',
 CARD_ALREADY_BOUND:'该激活码已绑定其他浏览器资料。请切回原资料，或联系客服解绑。',
 DEVICE_ALREADY_ACTIVATED:'本机已绑定激活码。请先重新检查，换码需联系客服解绑。',
 CARD_EXPIRED:'激活码已过期，请联系发码客服续期。',
 CARD_SUSPENDED:'激活码已停用，请联系发码客服核查。',
 CARD_REVOKED:'激活码已作废，请联系发码客服核查。',
 TERMS_REQUIRED:'请阅读并同意手动激活的服务条款。',
 ACTIVATION_STALE:'授权状态已变化，请重新检查后再试。',
 LICENSE_STILL_VALID:'本期会员仍然有效，无需激活新码。请重新检查。',
 CHECKOUT_IN_PROGRESS:'有未完成的付款订单，暂不能激活。请返回原收银台或联系客服，切勿重复付款。',
 PAYMENT_NEEDS_REVIEW:'订单需要人工核对，暂不能激活。请凭订单号联系客服，切勿重复付款。',
 LICENSE_NETWORK:'无法确认激活结果，请联网后重新检查。请勿重复激活或付款。'
};
export function initBilling({panel=false,onAccess=()=>{}}={}){
 const $=id=>document.getElementById(id);
 const status=$(panel?'device-status':'state'),refresh=$(panel?'device-refresh':'refresh');
 const box=$('contact-support'),embedded=window.top!==window.self;
 let updateSupportId=()=>{};
 const send=async(kind,args={})=>{
  const r=await sendAuthorizationMessage(kind,args);
  if(!r?.ok)throw Error(r?.code||'LICENSE_NETWORK');
  return r.state;
 };
 if(!embedded){
  box.innerHTML=`
   <div class="ds-member-summary">
    <div class="ds-top"><span class="ds-badge" id="membership-source"></span></div>
    <div id="member-countdown" role="timer" aria-live="off" hidden></div>
    <p id="sub-state"></p>
    <div id="support-id" class="ds-support-id" hidden></div>
    <p id="support-prep" hidden>请使用原浏览器的编号。已付款请勿重付，也可提供订单号。</p>
   </div>
   <p class="ds-billing-note" id="later-options" hidden></p>
   <div id="subscription-manager" hidden>
    <strong id="subscription-heading"></strong>
    <p id="subscription-note"></p>
    <button type="button" class="secondary" id="cancel-renewal" aria-controls="cancel-confirm" aria-expanded="false" hidden>取消自动续费</button>
    <div id="cancel-confirm" role="group" aria-labelledby="cancel-detail" hidden>
     <p id="cancel-detail"></p>
     <div class="ds-cancel-buttons">
      <button type="button" class="secondary" id="cancel-back">返回</button>
      <button type="button" id="cancel-submit" disabled>确认取消自动续费</button>
     </div>
    </div>
    <p id="cancel-result" role="status" aria-live="polite" hidden></p>
   </div>
   <p id="manual-notice" hidden></p>
   <details id="manual-activation" hidden>
    <summary>已有激活码？手动激活</summary>
    <p>一码绑定一份浏览器资料，无需付款。</p>
    <label for="manual-code">激活码</label>
    <div class="ds-code-row">
     <input id="manual-code" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="DB- 后跟 32 位十六进制字符" aria-describedby="manual-result" disabled>
     <button type="button" class="secondary" id="manual-reveal" aria-controls="manual-code" aria-pressed="false" disabled>显示</button>
    </div>
    <p class="ds-code-warning">提交前将清除本机 Grok 配置，激活失败也需重设。</p>
    <div id="manual-conditions"></div>
    <label class="ds-agree"><input id="manual-agree" type="checkbox" autocomplete="off" disabled><span>我已阅读并同意服务条款</span></label>
    <button id="manual-submit" class="ds-primary" type="button" disabled>激活</button>
    <p id="manual-result" role="status" aria-live="polite" hidden></p>
   </details>
   <div id="waffo-options" hidden>
    <div class="ds-plan-picker" id="plan-picker" hidden>
     <div class="ds-plan-heading"><strong id="plan-heading">选择套餐</strong><span>同享 PRO 权益 · Waffo 收银台</span></div>
     <div id="plan-options" role="group" aria-labelledby="plan-heading"></div>
     <div id="currency-picker" hidden>
      <div class="ds-plan-heading"><strong id="currency-heading">月卡结算币种</strong><span>同一张月卡，只需支付一次</span></div>
      <div id="currency-options" role="group" aria-labelledby="currency-heading"></div>
     </div>
    </div>
    <ul class="ds-features"><li>绑定当前浏览器资料</li><li>付款确认后自动开通</li><li id="renewal-feature"></li><li>全额退款后本期立即结束</li></ul>
    <p class="ds-billing-note" id="plan-notice" aria-live="polite"></p>
    <div id="conditions"></div>
    <label class="ds-agree" id="consent" hidden><input id="agree" type="checkbox" autocomplete="off" disabled><span id="plan-consent"></span></label>
   </div>
   <button id="subscribe" class="ds-primary" type="button" disabled hidden>购买会员卡</button>
   <p id="payment-status" role="status" aria-live="polite" hidden></p>
   <details id="price-reference" hidden>
    <summary>查看套餐与价格<span>暂不可付款</span></summary>
    <ul aria-label="套餐参考价"></ul>
    <p>仅供参考，实际价格以开通时的收银台为准。</p>
   </details>
   <p class="ds-billing-note" id="billing-note"></p>
   <dl class="ds-benefits">
    <div><dt>免费</dt><dd>数据分析、搜索、文案库、记录、设置、清理</dd></div>
    <div><dt>PRO</dt><dd>自动发帖、互动、回帖、回关和「+」改写</dd></div>
   </dl>
   <p class="ds-billing-note ds-key-note">使用 AI 需自备 DeepSeek 密钥，费用另计。开通会员不会自动启动任务。</p>
   <div id="pair-transfer" hidden>
    <button id="pair-generate" class="secondary" type="button" disabled>生成换机码</button>
    <p>在新浏览器生成，仅发给管理员。15 分钟内有效，不会自动绑定。转移后点「重新检查」。</p>
    <div id="pair-result" hidden>
     <textarea id="pair-code" aria-label="换机码" rows="3" readonly autocomplete="off" spellcheck="false"></textarea>
     <button id="pair-copy" type="button" class="secondary">复制换机码</button>
    </div>
    <p id="pair-message" role="status" aria-live="polite" hidden></p>
   </div>
   <div class="ds-help">
    <button type="button" id="support-open" aria-haspopup="dialog" aria-controls="support-dialog">
     <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
      <path fill-rule="evenodd" d="M1 1h6v6H1zm1.5 1.5v3h3v-3zM9 1h6v6H9zm1.5 1.5v3h3v-3zM1 9h6v6H1zm1.5 1.5v3h3v-3z"/>
      <path d="M9 9h2v2H9zm4 0h2v4h-2zm-2 2h2v4H9v-2h2zm3 3h1v1h-1z"/>
     </svg>联系客服
    </button>
   </div>
   <dialog id="support-dialog" aria-labelledby="support-title" aria-describedby="support-hint" closedby="any">
    <div class="ds-support-head">
     <strong id="support-title">微信扫码添加客服</strong>
     <button id="support-close" type="button" aria-label="关闭客服窗口" autofocus>×</button>
    </div>
    <img id="support-qr" width="258" height="258" alt="灯神客服微信好友二维码" hidden>
    <p id="support-hint">备注「灯神」。这是好友码，不是付款码。</p>
    <div id="dialog-id" class="ds-support-id" hidden></div>
    <p id="support-request" hidden>请说明「会员已停用」，并发给客服原浏览器编号或订单号。无需提供完整激活码。</p>
    <p class="ds-support-mail">邮件联系 <a href="mailto:lujunnanm@protonmail.com">lujunnanm@protonmail.com</a></p>
   </dialog>`;
  const summary=box.querySelector('.ds-member-summary');
  const row=status.closest('.sync-row');
  if(!panel&&row&&row.contains(refresh)){
   summary.querySelector('.ds-top').prepend(status);
   const actions=box.querySelector('.ds-help');
   actions.append(refresh);summary.append(actions);row.remove();
   const views=[$('support-id'),$('dialog-id')].map(createSupportNumber);
   let revision=0,shown;
   updateSupportId=async(force=false)=>{
    const card=cardLookup();
    if(!force&&shown===card)return;
    shown=card;
    const request=++revision;
    if(!card){
     $('dialog-id').hidden=true;
     for(const show of views)show(null);
    }
    const id=card?card.ref:await supportInstallId().catch(()=>null);
    if(disposed||request!==revision)return;
    for(const show of views)show(id,card);
    $('dialog-id').hidden=false;
   };
  }
  const prices=$('price-reference');
  prices.addEventListener('toggle',()=>{
   const list=prices.querySelector('ul');
   if(prices.open&&!prices.hidden&&!list.childElementCount)showReferencePrices(list);
  });
  // Keep support independent of billing, including when account checks are offline.
  const support=$('support-dialog'),qr=$('support-qr');
  qr.addEventListener('error',()=>{
   qr.hidden=true;
   $('support-hint').textContent='二维码加载失败，请通过下方邮箱联系客服。';
  });
  $('support-open').addEventListener('click',()=>{
   updateSupportId(true);
   if(!qr.hasAttribute('src')){
    qr.hidden=false;
    qr.src=new URL('./wechat.png',import.meta.url).href;
   }
   support.showModal();
  });
  $('support-close').addEventListener('click',()=>support.close());
  $('manual-conditions').append(createTerms());
  $('agree').checked=$('manual-agree').checked=false;
 }
 const buy=$('subscribe'),agree=$('agree');
 const cancel=$('cancel-renewal'),cancelBack=$('cancel-back'),cancelSubmit=$('cancel-submit');
 const manual=$('manual-activation'),code=$('manual-code'),reveal=$('manual-reveal'),accept=$('manual-agree'),submit=$('manual-submit');
 const transfer=$('pair-transfer'),generate=$('pair-generate'),pairCode=$('pair-code'),copy=$('pair-copy');
 let checkedAt=-Infinity,lastWake=-Infinity,cacheChanged=false;
 let license=null,plan=null,order='idle',busy=false,syncing=false,disposed=false,receipt=null,issue='';
 function cardLookup(){
  const lookup=license?.cardSupport;
  return license?.source==='card'&&['active','expired','suspended'].includes(license.status)&&
   typeof lookup?.ref==='string'&&/^DS-[A-F0-9]{8}-[A-F0-9]{8}$/.test(lookup.ref)&&
   typeof lookup.tail==='string'&&/^[A-F0-9]{4}$/.test(lookup.tail)?lookup:null;
 }
 let planRequest=0,planIssue='',catalog=[],monthly=null,acceptedPlan=null;
 let activating=false,cardIssue='',mustRecheck=false;
 let pairing=false,pairUntil=0,pairMessage='';
 let cancelFor=null,canceling=false,cancelIssue='';
 const displayRemaining=createCountdown($('member-countdown'),render);
 const covered=()=>license?.status==='active'&&!license.offline&&!license.refunded&&
  Number.isSafeInteger(license.expiresAt)&&license.expiresAt>Date.now();
 // The countdown also runs during offline grace: the membership is still usable.
 const usable=()=>covered()||license?.status==='active'&&license.offline&&license.leaseUntil>Date.now()&&
  !license.refunded&&Number.isSafeInteger(license.expiresAt)&&license.expiresAt>Date.now();
 const checkingPayment=()=>['pending','confirming','expired'].includes(order)||
  (order==='claimed'&&license?.status!=='active');
 const openSubscription=()=>license?.subscription!=null&&license.subscription.state!=='canceled';
 const eligible=()=>['unbound','expired'].includes(license?.status)&&!license.offline&&!mustRecheck&&!openSubscription();
 const canCancel=()=>['active','past_due'].includes(license?.subscription?.state)&&!license.offline&&license.status!=='unavailable'&&!cancelIssue;
 const canActivate=()=>eligible()&&order==='idle'&&(license.cardStatus==null||license.cardStatus==='unbound');
 const canPair=()=>eligible()&&order==='idle'&&license.cardStatus==='unbound'&&!manual.open;
 function showCode(visible){
  code.type=visible?'text':'password';
  reveal.textContent=visible?'隐藏':'显示';
  reveal.setAttribute('aria-pressed',String(visible));
 }
 function clearCard(){
  code.value='';accept.checked=false;
  showCode(false);
 }
 function clearPair(message=''){
  pairUntil=0;pairCode.value='';pairMessage=message;
 }
 function resetConsent(){
  acceptedPlan=null;agree.checked=false;
 }
 function clearPlans(){
  ++planRequest;plan=null;monthly=null;catalog=[];planIssue='';resetConsent();
  $('plan-options').replaceChildren();
  $('currency-options').replaceChildren();
  $('conditions').replaceChildren();
 }
 function selectPlan(p){
  plan=p;if(monthlyCard(p))monthly=p;resetConsent();
  const selection=recurring(p)?'本次选择：连续包月，'+amount(p)+'/月。':
   '本次选择：'+planTitle(p)+'，一次性支付 '+amount(p)+'，有效期 '+(oneDay(p)?'1 天（24 小时）':'30 天')+'。';
  $('conditions').replaceChildren(createTerms({selection,subscription:recurring(p)}));
 }
 function choose(p){
  if(disposed||busy||syncing||order!=='idle'||manual.open||!eligible()||!catalog.includes(p)||plan===p)return;
  selectPlan(p);render();
 }
 function addPlan(p){
  const button=document.createElement('button');
  button.type='button';button.className='ds-plan';button.dataset.planId=p.id;
  button.dataset.tier=recurring(p)?'recurring':oneDay(p)?'day':'month';
  const title=document.createElement('span'),price=document.createElement('b'),period=document.createElement('small');
  title.textContent=planTitle(p);price.textContent=amount(p);
  period.textContent=recurring(p)?'每月自动续费':oneDay(p)?'24 小时 · 一次性':'一次性 · 双币可选';
  button.append(title,price,period);
  button.addEventListener('click',()=>{
   if(catalog.includes(p))choose(monthlyCard(p)?monthly:p);
  });
  $('plan-options').append(button);
 }
 function addCurrency(p){
  const button=document.createElement('button');
  button.type='button';button.className='ds-currency';button.dataset.planId=p.id;
  button.textContent=(p.currency==='CNY'?'人民币 ':'美元 ')+amount(p);
  button.addEventListener('click',()=>{if(plan&&monthlyCard(plan))choose(p);});
  $('currency-options').append(button);
 }
 function renderSubscription(active){
  const sub=license?.subscription,manager=$('subscription-manager');
  manager.hidden=!sub;
  if(!sub){
   cancelFor=null;cancel.disabled=cancelSubmit.disabled=true;
   $('subscription-heading').textContent=$('subscription-note').textContent=$('cancel-detail').textContent='';
   return;
  }
  const state=sub.state,offline=license.offline||license.status==='unavailable';
  const validUntil=Number.isSafeInteger(sub.paidUntil)&&sub.paidUntil>Date.now()&&sub.paidUntil<8640000000000000;
  const through=active&&validUntil?'已付权益可用至 '+date(sub.paidUntil)+'。':'';
  const label={active:'已开启自动续费',past_due:'付款待处理',canceling:'已安排期末取消',canceled:'已取消自动续费'}[state]||'状态待核对';
  $('subscription-heading').textContent='连续包月 · '+(offline?'等待联网核验':label)+' · '+amount(planFor('pro-monthly'))+'/月';
  $('subscription-note').textContent=offline?'请联网后重新检查或联系客服，暂时无法核对续费状态。请勿重复购买。':
   state==='active'?'按月自动扣款。'+(active?'取消自动续费后仍可使用至本期末。':'当前权益尚未确认，请重新检查或联系客服，切勿重复购买。'):
   state==='past_due'?'本期付款尚未完成，请核对原订单或联系客服。切勿重复购买。':
   state==='canceling'?'正在等待订阅结束。'+(through||'未结束前请勿重复购买。'):
   state==='canceled'?'不会再自动扣款。'+through:'请联系客服核对订阅，切勿重复购买。';
  if(!canCancel()||sub!==cancelFor)cancelFor=null;
  cancel.hidden=!canCancel()||!!cancelFor;
  cancel.disabled=busy||syncing||cancel.hidden;
  cancel.setAttribute('aria-expanded',String(!!cancelFor));
  $('cancel-confirm').hidden=!cancelFor;
  $('cancel-detail').textContent=cancelFor?'确认取消连续包月的自动续费？本次操作不退款。'+
   (through||'已付款的权益保留至本期末，取消不会开通新的会员期。'):'';
  cancelSubmit.disabled=cancelBack.disabled=!cancelFor||busy||syncing;
  cancelSubmit.textContent=canceling?'正在取消…':'确认取消自动续费';
  $('cancel-result').hidden=!cancelIssue;
  $('cancel-result').textContent=cancelIssue;
 }
 async function cancelRenewal(){
  if(busy||syncing||disposed||!canCancel()||!cancelFor||cancelFor!==license.subscription)return;
  busy=canceling=true;render();
  try{
   const result=await send('PRO_CANCEL_SUBSCRIPTION',{confirmed:true});
   if(disposed)return;
   if(!['canceling','canceled'].includes(result?.state))throw Error('CANCEL_UNCONFIRMED');
   // Cancellation is not a refund. Never modify coverage or grant time here.
   license={...license,subscription:{...cancelFor,state:result.state}};
   if(eligible())mustRecheck=true;
  }catch{
   cancelIssue='暂时无法确认取消结果。请点击「重新检查」或联系客服，切勿重复操作。';
  }finally{
   cancelFor=null;busy=canceling=false;render();
  }
  if(!cancelIssue&&mustRecheck)sync(true);
 }
 function render(){
  if(disposed)return;
  const active=license?.status==='active'&&license.expiresAt>Date.now();
  const elapsed=license?.status==='active'&&!active;
  status.textContent=(elapsed?'本期已结束，请重新检查':accounts[license?.status]||'正在核对会员状态…')+(license?.offline?' · 等待联网核验':'');
  refresh.disabled=busy||syncing;
  if(embedded)return;
  const suspended=license?.status==='suspended';
  const lookup=cardLookup();
  box.dataset.membership=elapsed?'expired':license?.status||'checking';
  const reference=$('price-reference');
  reference.hidden=!suspended||order!=='idle'||mustRecheck||openSubscription()||license.offline;
  if(reference.hidden){
   reference.open=false;
   reference.querySelector('ul').replaceChildren();
  }
  $('support-prep').hidden=$('support-request').hidden=!suspended;
  $('support-id').hidden=panel||(!suspended&&!lookup);
  if(license)updateSupportId();
  $('support-prep').textContent=lookup?'请勿重复付款。找不到原始激活码也可以凭授权编号核查。':
   '请使用原浏览器的编号。已付款请勿重付，也可提供订单号。';
  $('support-request').textContent=lookup?'请向客服提供授权编号，或提供激活码后 4 位和购买信息。无需发送完整激活码。':
   '请说明「会员已停用」，并发给客服原浏览器编号或订单号。无需提供完整激活码。';
  $('support-open').setAttribute('aria-label',suspended?'联系客服核查停用原因':'联系客服');
  refresh.textContent=syncing?'正在检查…':'重新检查';
  const refund=refunded(license);
  displayRemaining(usable()?license.expiresAt:0);
  const card=active&&license.source==='card';
  // Existing members may compare future options, but cannot open a second checkout.
  const later=$('later-options');
  later.hidden=!active||license.offline||!!license.subscription||order!=='idle';
  later.textContent=later.hidden?'':'到期后可选：30 天月卡 '+amount(planFor('pro-30d-cny'))+' 或 '+amount(planFor('pro-30d-usd'))+
   '、24 小时体验卡 '+amount(planFor('test-usd-1'))+'（均不自动续费），或连续包月 '+amount(planFor('pro-monthly'))+'/月（自动续费）。';
  const pending=eligible()&&order==='pending';
  const blocked=order!=='idle'&&(!pending||receipt?.tabClosed);
  manual.hidden=!canActivate();
  if(manual.hidden){manual.open=false;clearCard();cardIssue='';}
  const editing=manual.open&&!manual.hidden;
  const shopping=eligible()&&order==='idle'&&!editing;
  if(!shopping)resetConsent();
  if((!eligible()||order!=='idle')&&(catalog.length||planIssue))clearPlans();
  code.disabled=accept.disabled=reveal.disabled=busy||syncing||manual.hidden;
  submit.disabled=code.disabled||!accept.checked;
  submit.textContent=activating?'正在激活…':'激活';
  $('manual-result').textContent=cardIssue;
  $('manual-result').hidden=!cardIssue;
  $('manual-notice').textContent=!active&&license?.cardStatus==='expired'?cardExpired:
   eligible()&&order!=='idle'?'核对订单中，暂不能激活。':'';
  $('manual-notice').hidden=!$('manual-notice').textContent;
  $('membership-source').textContent=license?.offline?'等待联网核验':license?.source==='card'?'手动激活码':openSubscription()?'Waffo · 连续包月':active?'Waffo · 不自动续费':license?.source==='waffo'?'Waffo 会员':editing?'手动激活 · 无需付款':'浏览器授权';
  $('billing-note').hidden=suspended;
  $('billing-note').textContent=active?
   '已绑定当前浏览器资料，无需重购。请勿卸载或切换资料。':
   '已付款请勿重付。旧链接或插件外订单不会自动绑定，请凭订单号联系客服。';
  $('sub-state').textContent=suspended?(lookup?'请复制授权编号发给客服，处理后点击「重新检查」。':'请将浏览器编号发给客服核查，无需提供完整激活码。处理后点击「重新检查」。'):
   active?(license.offline?'上次核验的会员':card?'手动激活码':'Waffo 会员卡')+' · 权益截止 '+date(license.expiresAt)+(license.offline?(license.leaseUntil>Date.now()?'（暂时连不上服务器，可继续使用到 '+date(Math.min(license.expiresAt,license.leaseUntil))+'；请勿重复购买）':'（联网重新核验后可用，请勿重复购买）'):''):
   license?.status==='unavailable'||mustRecheck?'暂时无法确认会员或订单状态。请点击「重新检查」，不要重复激活或付款。':
   refund?'已全额退款，本期会员已结束。':
   license?.offline?'暂时无法同步账单，请联网后重新检查。':
   canActivate()?'激活或付款后绑定当前浏览器资料。':
   eligible()?'会员仅绑定当前浏览器资料。':
   license?.status==='other_install'?'请切回原浏览器资料，或联系客服核查绑定。':
   license?.status==='revoked'?'如有疑问，请联系客服核查授权。':'';
  $('sub-state').hidden=!$('sub-state').textContent;
  renderSubscription(active);
  // Never infer a previous order's price from the current catalog, even if
  // that order was created by another tab or an older extension build.
  $('waffo-options').hidden=!shopping||!plan;
  $('plan-picker').hidden=!shopping||!plan;
  $('currency-picker').hidden=!shopping||!plan||!monthlyCard(plan);
  for(const button of $('plan-options').children){
   if(button.dataset.tier==='month'){
    button.dataset.planId=monthly.id;
    button.querySelector('b').textContent=amount(monthly);
   }
   button.setAttribute('aria-pressed',String(button.dataset.planId===plan?.id));
   button.disabled=!shopping||busy||syncing;
  }
  for(const button of $('currency-options').children){
   button.setAttribute('aria-pressed',String(button.dataset.planId===monthly?.id));
   button.disabled=$('currency-picker').hidden||busy||syncing;
  }
  $('renewal-feature').textContent=recurring(plan)?'按月自动续费':'到期后手动续购';
  $('plan-notice').textContent=recurring(plan)?'连续包月 '+amount(plan)+'/月，无免费试用，首期真实扣费，之后每月自动续费。在「会员与付款」取消自动续费后可用至本期末。全额退款成功后会员立即结束并停止续费。已付款请勿重付。':
   plan?(oneDay(plan)?'体验卡需付费，开通后有效 24 小时。':'月卡开通后有效 30 天。')+
   'Waffo 一次性付款，真实扣费，不自动续费。请核对收银台金额，已付款请勿重付。':'';
  $('plan-consent').textContent=recurring(plan)?'我已阅读并同意服务条款，授权首期及其后每月自动扣款 '+amount(plan)+'，直至取消。无免费试用。':
   plan?'我已阅读并同意服务条款，确认以 '+amount(plan)+' 购买'+(oneDay(plan)?' 1 天体验卡（24 小时）':' 30 天会员卡')+'。':'';
  buy.hidden=!eligible()||blocked||editing;
  $('consent').hidden=!shopping||!plan;
  agree.disabled=$('consent').hidden||busy||syncing;
  buy.disabled=busy||syncing||(!pending&&(!agree.checked||!plan||acceptedPlan!==plan))||buy.hidden;
  buy.textContent=busy&&!pairing?'正在打开…':pending?'返回原收银台':recurring(plan)?'开通连续包月 · '+amount(plan)+'/月':plan?'前往付款 · '+amount(plan)+' / '+plan.days+' 天':planIssue?'套餐暂不可用':'正在获取套餐…';
  const message=$('payment-status');
  message.textContent=editing?'':issue||(refund&&order==='confirming'?'正在重新核对订单。':active&&!card&&!license.offline&&order==='claimed'?'付款已确认，会员已开通。':!active?paymentMessage(receipt):'')||(eligible()&&order==='idle'?planIssue:'');
  if(suspended&&order!=='idle'&&!issue)
   message.textContent=['confirming','claimed'].includes(order)?'已有付款记录，请提供订单号由客服核查。':
    '请先联系客服核对原订单，暂勿继续支付。';
  message.hidden=!message.textContent;
  transfer.hidden=!canPair();
  if(transfer.hidden)clearPair();
  else if(pairUntil&&pairUntil<=Date.now())clearPair('换机码已过期，请重新生成。');
  generate.disabled=transfer.hidden||busy||syncing||!!pairUntil;
  generate.textContent=pairing?'正在生成…':'生成换机码';
  $('pair-result').hidden=!pairUntil;
  copy.disabled=busy||syncing||!pairUntil;
  $('pair-message').textContent=pairMessage;
  $('pair-message').hidden=!pairMessage;
 }
 // A slow or unavailable checkout catalog must not block manual activation.
 async function loadPlans(){
  const previous=plan?.id,previousMonthly=monthly?.id;
  clearPlans();
  const request=planRequest;
  try{
   const plans=await send('PRO_PLANS');
   if(request!==planRequest||disposed||!eligible()||order!=='idle')return;
   if(!expectedCatalog(plans))throw Error('PLANS_UNAVAILABLE');
   catalog=plans.map(({id,cents,currency,days,billing})=>({id,cents,currency,days,billing}));
   monthly=catalog.find(p=>p.id===previousMonthly&&monthlyCard(p))||catalog[0];
   selectPlan(catalog.find(p=>p.id===previous)||monthly);
   addPlan(monthly);addPlan(catalog.find(oneDay));
   if(catalog.some(recurring))addPlan(catalog.find(recurring));
   for(const p of catalog)if(monthlyCard(p))addCurrency(p);
  }catch(e){
   if(request===planRequest)planIssue=paymentError(e.message);
  }finally{if(request===planRequest)render();}
 }
 async function sync(fresh=false,receiptOnly=false){
  if(syncing||busy||disposed)return;
  syncing=true;render();
  try{
   if(!receiptOnly)issue='';
   const old=order;
   let receiptError;
   if(!embedded&&(fresh||receiptOnly||mustRecheck||!covered()||checkingPayment())){
    // A failed local receipt lookup must not prevent a fresh access decision.
    try{
     receipt=await send('PRO_PAYMENT_STATUS');
     order=receipt.status;
     if(old!=='idle'&&order==='idle')resetConsent();
     if(old==='idle'&&order!=='idle')render();
    }catch(e){receiptError=e;}
   }
   const changed=old!==order,needsLicense=order==='claimed'&&license?.status!=='active';
   if(receiptOnly&&!changed&&!needsLicense&&!receiptError&&!mustRecheck){
    if(order==='pending'||order==='confirming')issue='';
    return;
   }
   // The first receipt may just be an old acknowledgement. Only a live
   // checkout transition or an explicit action should force a network read.
   const force=fresh||!!license&&changed;
   cacheChanged=false;checkedAt=Date.now();
   const next=await send('PRO_STATUS',{fresh:force});
   if(!embedded){
    if(force)cancelFor=null;
    if(force&&!next.offline&&next.status!=='unavailable')cancelIssue='';
    if(receiptError||license?.status!==next.status||refunded(license)!==refunded(next))resetConsent();
    if(refunded(next)&&order==='claimed'){order='idle';receipt=null;}
   }
   mustRecheck=!!receiptError;issue='';
   license=next;onAccess(next);
   if(!embedded&&fresh&&!cardLookup())updateSupportId(true);
   if(receiptError){issue='订单状态暂时无法确认，请重新检查。';return;}
   if(!embedded&&eligible()&&order==='idle'&&(!plan||fresh))loadPlans();
  }catch{
   license={status:'unavailable'};onAccess(license);issue='';
  }finally{syncing=false;render();}
 }
 async function start(){
  if(busy||syncing||disposed||manual.open||buy.hidden||buy.disabled||!eligible())return;
  if(order!=='pending'&&(order!=='idle'||!agree.checked||!plan||acceptedPlan!==plan||!catalog.includes(plan)))return;
  busy=true;issue='';render();
  try{
   receipt=order==='pending'?await send('PRO_RESUME'):await send('PRO_BUY',{planId:plan.id,termsAccepted:true,...(recurring(plan)?{autoRenewAccepted:true}:{})});
   order=receipt.status;
  }catch(e){mustRecheck=true;issue=paymentError(e.message);}
  finally{resetConsent();busy=false;render();}
  // An expired checkout may disappear while switching back to its tab.
  // Re-read membership before offering a new order; never reuse its consent.
  if(!mustRecheck&&order==='idle')sync(true);
 }
 async function activate(){
  if(disposed||busy||syncing||!manual.open||!canActivate()||!accept.checked)return;
  const value=code.value.trim();
  if(!/^DB-[0-9A-F]{32}$/i.test(value)){
   cardIssue='格式不正确，请输入 DB- 和 32 位十六进制字符（0–9、A–F）。';
   render();code.focus();return;
  }
  // The code is only sent to the extension's card activation handler, never
  // added to checkout data, status messages, logs or extension storage.
  activating=busy=true;resetConsent();cardIssue='';issue='';clearCard();render();
  try{
   const next=await send('PRO_ACTIVATE',{code:value.toUpperCase(),termsAccepted:true});
   if(disposed)return;
   if(next?.status!=='active'||!Number.isSafeInteger(next.expiresAt)||next.expiresAt<=Date.now())throw Error('ACTIVATION_STALE');
   license=next;checkedAt=Date.now();onAccess(next);
  }catch(e){
   const hint=Object.hasOwn(cardErrors,e.message)?cardErrors[e.message]:'激活结果未确认，请重新检查或联系客服。';
   if(['INVALID_CARD','CARD_ALREADY_BOUND','CARD_EXPIRED','CARD_SUSPENDED','CARD_REVOKED','TERMS_REQUIRED'].includes(e.message)){
    cardIssue=hint;
   }else{
    mustRecheck=true;issue=hint;
   }
  }finally{activating=busy=false;render();}
 }
 async function generatePair(){
  if(disposed||busy||syncing||!canPair()||pairUntil)return;
  pairing=busy=true;resetConsent();clearPair();render();
  try{
   const result=await send('PRO_PAIR');
   if(disposed||!canPair())return;
   if(typeof result?.pairCode!=='string'||result.pairCode.length>700||!/^DS1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(result.pairCode)||
    !Number.isSafeInteger(result.expiresAt)||result.expiresAt<=Date.now())throw Error('INVALID_PAIR');
   pairCode.value=result.pairCode;
   pairUntil=result.expiresAt;
   pairMessage='换机码有效至 '+date(pairUntil)+'，请勿公开。';
  }catch(e){
   mustRecheck=true;
   issue=Object.hasOwn(cardErrors,e.message)?cardErrors[e.message]:'无法生成换机码，请重新检查会员和订单状态或联系客服。';
  }finally{pairing=busy=false;render();}
 }
 async function copyPair(){
  if(disposed||busy||syncing||!canPair()||pairUntil<=Date.now()){render();return;}
  const until=pairUntil;
  try{
   await window.navigator.clipboard.writeText(pairCode.value);
   if(pairUntil===until)pairMessage='换机码已复制，仅发给管理员。有效至 '+date(until)+'。';
  }catch{
   if(pairUntil===until){pairCode.select();pairMessage='无法自动复制，请手动复制已选中的换机码，仅发给管理员。';}
  }
  render();
 }
 if(!embedded){
  cancel.addEventListener('click',()=>{
   if(disposed||syncing||busy||!canCancel()||cancelFor)return;
   cancelFor=license.subscription;render();cancelBack.focus();
  });
  cancelBack.addEventListener('click',()=>{
   if(disposed||syncing||busy||!cancelFor)return;
   cancelFor=null;render();cancel.focus();
  });
  cancelSubmit.addEventListener('click',cancelRenewal);
  manual.addEventListener('toggle',()=>{
   if(manual.open)resetConsent();
   else{clearCard();cardIssue='';}
   render();
  });
  reveal.addEventListener('click',()=>showCode(code.type==='password'));
  code.addEventListener('input',()=>{if(cardIssue){cardIssue='';render();}});
  accept.addEventListener('change',render);
  submit.addEventListener('click',activate);
  generate.addEventListener('click',generatePair);
  copy.addEventListener('click',copyPair);
  buy.addEventListener('click',start);
  agree.addEventListener('change',()=>{
   acceptedPlan=agree.checked&&!agree.disabled?plan:null;
   render();
  });
 }
 refresh.addEventListener('click',()=>sync(true));
 const wake=()=>{
  if(document.hidden||syncing||busy||disposed)return;
  if(!cacheChanged&&Date.now()-lastWake<2000)return;
  lastWake=Date.now();
  if(cacheChanged||!covered()||checkingPayment()||Date.now()-checkedAt>=60_000)sync();
 };
 // A local storage change is a signal, never evidence of paid membership.
 const changed=(changes,area)=>{
  if(area!=='local'||!changes.dengshenLicenseGraceV1)return;
  cacheChanged=true;
  if(!document.hidden)sync();
 };
 const updates=globalThis.chrome?.storage?.onChanged;
 updates?.addListener(changed);
 window.addEventListener('focus',wake);
 document.addEventListener('visibilitychange',wake);
 const timer=setInterval(()=>{
  if(pairUntil&&pairUntil<=Date.now())render();
  if(document.hidden)return;
  const elapsed=license?.status==='active'&&checkedAt<license.expiresAt&&license.expiresAt<=Date.now();
  if(cacheChanged||elapsed||Date.now()-checkedAt>=60_000)sync();
  else if(checkingPayment())sync(false,true);
 },embedded?15000:5000);
 window.addEventListener('pagehide',()=>{disposed=true;if(!embedded){clearCard();clearPair();}clearInterval(timer);updates?.removeListener?.(changed);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);},{once:true});
 sync();
}
