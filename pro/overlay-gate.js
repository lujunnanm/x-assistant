// The card shown on X while this browser has no licence: pick a plan, pay on Afdian,
// then follow the order until the licence is issued or extended.
(()=>{
 const root=document.getElementById('x-assistant-float');if(!root)return;
 const api=globalThis.XAssistantRuntime;
 const el=(tag,className,text)=>{const node=document.createElement(tag);node.className=className;if(text)node.textContent=text;return node;};
 const key=(className,text)=>{const node=el('button',className,text);node.type='button';return node;};

 const box=el('div','ds-device-card');
 const brand=el('div','ds-gate-brand'),mark=el('span','dengshen-wordmark');
 mark.setAttribute('role','img');mark.setAttribute('aria-label','灯神');
 const art=chrome.runtime.getURL('icons/dengshen-switch-wordmark.png');
 for(const part of ['deng','shen','dot']){const img=el('img','dengshen-stroke dengshen-stroke--'+part);img.src=art;img.alt='';mark.append(img);}
 brand.append(mark);
 const heading=el('strong','ds-gate-title','浏览器授权');
 const status=el('p','ds-gate-status','正在核对授权…');status.setAttribute('role','status');
 const list=el('div','ds-gate-plans');list.setAttribute('role','radiogroup');list.setAttribute('aria-label','选择套餐');
 const pay=key('ds-gate-pay','支付并开通');
 const note=el('p','ds-gate-note');note.setAttribute('role','status');
 const links=el('div','ds-gate-links');
 const claim=key('ds-gate-link','已付款？填订单号');
 const auth=key('ds-gate-link','已有激活码，去授权');
 const retry=key('ds-gate-link','重新检查');
 links.append(claim,auth,retry);
 // 联系管理员用：激活码与本机编号。
 const info=el('div','ds-gate-card');info.hidden=true;
 const codeLabel=el('span','ds-card-label'),codeValue=el('code','ds-card-value'),deviceValue=el('code','ds-card-value');
 const copy=key('ds-gate-link','复制给管理员');
 info.append(codeLabel,codeValue,el('span','ds-card-label','本机编号'),deviceValue,copy);
 box.append(brand,heading,status,list,pay,note,links,info);root.append(box);
 let card=null;

 const BUYABLE=new Set(['unbound','expired']),TRACKING=new Set(['pending','confirming']);
 let license=null,payment={status:'idle'},plans=null,selected=null,problem='';
 let busy=false,checking=false,loadingPlans=false,redeeming=false,retired=false,celebrateUntil=0;
 const isActive=()=>license?.status==='active'&&license.expiresAt>Date.now();

 const statusText=()=>!license?'正在核对授权…':
  ({unbound:'此浏览器尚未开通',expired:'授权已到期',other_install:'授权在另一浏览器，请联系管理员解绑',
    suspended:'激活码已停用，请联系管理员',revoked:'激活码已作废，请联系管理员'})[license.status]||'暂时无法核验授权';
 const paymentText=()=>payment.tabClosed?'支付页已关闭。已付款请等待自动查单；未付款请等本次订单过期后再下单。':
  ({pending:'请在爱发电完成付款，灯神会自动查单。已付款请勿重复支付。',
    confirming:'已收到付款，正在同步授权。',
    review:'这笔订单需要人工核对，请勿再次付款。',
    expired:'付款会话已失效。若已付款请联系支持，请勿重复付款。',
    manual:'自动发卡暂未开通。付款后复制爱发电订单号，点下方「填订单号」'+(payment.action==='extend'?'，用原激活码续费。':'领激活码。')})[payment.status]||'';
 const errorText=code=>({LICENSE_NETWORK:'连不上授权服务器，请检查网络或代理后重试。',
  TRY_LATER:'请求太频繁，请稍后再试。',
  BROWSER_IDENTITY:'读不到本机授权凭证，请用普通窗口重试。',
  DEVICE_ALREADY_ACTIVATED:'本机已绑定，请点「重新检查」。',
  PLAN_UNAVAILABLE:'这个套餐已下架，请重新选择。',
  RENEW_CARD_UNAVAILABLE:'本机的激活码暂时不能续费，请联系管理员。',
  PLANS_UNAVAILABLE:'暂时加载不到套餐。'})[code]||'暂时无法打开支付页，请稍后重试'+(code?'（'+code+'）':'')+'。';

 function render(){
  if(retired)return;
  const active=isActive(),done=active&&celebrateUntil>Date.now(),state=license?.status;
  root.dataset.license=active&&!done?'active':'locked';
  box.hidden=active&&!done;
  const buyable=BUYABLE.has(state),settled=['confirming','review','expired'].includes(payment.status);
  heading.textContent=done?(payment.action==='extend'?'续费成功':'开通成功'):'浏览器授权';
  status.textContent=done?'有效期至 '+new Date(license.expiresAt).toLocaleDateString('zh-CN'):statusText();
  list.hidden=!buyable||!plans||settled||payment.status==='pending';
  pay.hidden=!buyable||settled;
  pay.disabled=busy;
  pay.textContent=busy?'正在打开…':payment.status==='pending'?'回到支付页':!plans?'打开购买页':state==='expired'?'支付并续费':'支付并开通';
  note.textContent=done?'':problem||paymentText();
  note.hidden=!note.textContent;
  claim.hidden=!buyable;
  claim.dataset.highlight=String(payment.status==='manual');
  auth.hidden=!['unbound','expired','revoked'].includes(state);
  retry.hidden=!license||active;
  links.hidden=done;
 }

 function drawCard(){
  if(!card)return;
  codeLabel.textContent=card.card&&!card.bound?'上次输入的激活码':'激活码';
  codeValue.textContent=card.card||'本机没有记录';
  deviceValue.textContent=card.deviceId||'读取失败';
  info.hidden=false;
 }
 copy.onclick=async event=>{
  if(!event.isTrusted||!card)return;
  const text=['灯神授权信息','激活码：'+(card.card?card.card+(card.bound?'':'（上次输入）'):'本机没有记录'),
   '本机编号：'+(card.deviceId||'读取失败'),'当前状态：'+status.textContent,'版本：'+card.version].join('\n');
  try{await navigator.clipboard.writeText(text);copy.textContent='已复制';}
  catch{copy.textContent='复制失败，请手动选中';}
  setTimeout(()=>{copy.textContent='复制给管理员';},2000);
 };

 function choose(id,focus){
  selected=id;
  for(const row of list.children){
   const on=row.dataset.plan===id;row.setAttribute('aria-checked',String(on));row.tabIndex=on?0:-1;
   if(on&&focus)row.focus();
  }
 }
 function drawPlans(){
  list.replaceChildren(...plans.map(plan=>{
   const row=key('ds-plan');row.setAttribute('role','radio');row.dataset.plan=plan.id;
   row.append(el('span','ds-plan-name',plan.label),el('span','ds-plan-price','¥'+(plan.cents/100).toFixed(2)));
   row.onclick=()=>choose(plan.id);
   return row;
  }));
  choose(plans.some(plan=>plan.id===selected)?selected:plans[0].id);
 }
 list.onkeydown=event=>{
  const step={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[event.key];if(!step||!plans)return;
  event.preventDefault();event.stopPropagation();
  const index=plans.findIndex(plan=>plan.id===selected);
  choose(plans[(index+step+plans.length)%plans.length].id,true);
 };
 async function loadPlans(){
  if(retired||plans||loadingPlans||!BUYABLE.has(license?.status))return;
  loadingPlans=true;
  try{
   const rows=await api.call({kind:'PRO_PLANS'});
   if(Array.isArray(rows)&&rows.length){plans=rows;drawPlans();if(problem===errorText('PLANS_UNAVAILABLE'))problem='';}
  }catch(error){problem=errorText(error.code);}
  finally{loadingPlans=false;render();}
 }

 async function refresh({fresh=false,order=false}={}){
  if(document.hidden||checking||retired)return;checking=true;
  try{
   const before=payment.status;
   // Read the order first: a claimed order has already refreshed the cached licence.
   if(order||TRACKING.has(before)){
    try{
     const next=await api.call({kind:'PRO_PAYMENT_STATUS'});
     // An idle background must not erase the manual redemption instructions.
     if(next&&!(next.status==='idle'&&payment.status==='manual'))payment={...next,...(payment.tabClosed&&next.status==='pending'?{tabClosed:true}:{})};
    }catch{}
   }
   license=await api.call({kind:'PRO_STATUS',...(fresh?{fresh:true}:{})});
   if(TRACKING.has(before)&&payment.status==='claimed'&&isActive()){celebrateUntil=Date.now()+6000;setTimeout(render,6100);}
  }catch{license={status:'unavailable'};}
  finally{checking=false;render();}
  if(!isActive())try{card=await api.call({kind:'PRO_CARD'});drawCard();}catch{}
  loadPlans();
 }

 async function openBuyPage(){
  redeeming=true;problem='';
  try{await api.call({kind:'PRO_CLAIM_PAGE'});}catch{problem='无法打开购买页，请从灯神设置进入。';}
  render();
 }
 pay.onclick=async event=>{
  if(!event.isTrusted||busy)return;
  if(!plans&&payment.status!=='pending')return openBuyPage();
  busy=true;problem='';render();
  try{
   payment=await api.call({kind:'PRO_BUY',planId:selected??undefined})||{status:'idle'};
   if(payment.status==='manual')redeeming=true;
  }catch(error){
   problem=errorText(error.code);
   if(error.code==='PLAN_UNAVAILABLE')plans=null;
  }finally{busy=false;render();loadPlans();}
 };
 claim.onclick=event=>{if(event.isTrusted)openBuyPage();};
 auth.onclick=async()=>{try{await api.call({kind:'PRO_OPEN'});}catch{problem='无法打开设置，请点击 Chrome 工具栏里的灯神图标。';render();}};
 retry.onclick=()=>{problem='';plans=null;refresh({fresh:true,order:true});};

 // Back from Afdian or the buy page: look again instead of trusting the 15 minute cache.
 const wake=()=>refresh({fresh:redeeming&&!isActive(),order:!isActive()});
 const slow=setInterval(()=>refresh(),16_000);
 const fast=setInterval(()=>{if(TRACKING.has(payment.status))refresh();},6_000);
 const stop=()=>{retired=true;clearInterval(slow);clearInterval(fast);document.removeEventListener('visibilitychange',wake);};
 window.addEventListener('pagehide',stop,{once:true});window.addEventListener('x-assistant-invalidate',stop,{once:true});
 document.addEventListener('visibilitychange',wake);render();refresh({order:true});
})();
