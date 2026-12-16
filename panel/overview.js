// 页眉状态、页脚日志和工作页诊断。只有 X 悬浮窗可以启停单个模块。
import {$,h,send,note,action,onLocalChange} from './ui.js';
import {KEYS} from '../state.mjs';
import '../service-policy.js';
import {eligiblePostingCopies} from '../posting-copy.mjs';
import {detectAccount} from './account.js';

const SERVICE_KEY='xAssistantManagedServiceV1',COPIES_KEY='xAssistantPostingCopiesV1',AI_KEY='xAssistantAIStatusV2';
// 与悬浮窗相同的模块图标。
const ICONS=globalThis.DengshenKeys;
const MODULES={
 posting:{name:'发帖',about:'按顺序发布文案库里启用的文案',link:['#library','文案库']},
 interaction:{name:'互动',about:'在别人的帖子下回复，可顺带关注蓝 V',link:['#interaction-settings','回复规则']},
 notifications:{name:'回帖',about:'回复别人给你的评论和提及',link:['#ai','AI 设置']},
 followback:{name:'回关',about:'回关已关注你的蓝 V 账号',link:['#followback-settings','规则']},
};
const isEnabled=(state,module)=>state?.enabled===true&&state.selected?.[module]===true;
const uncertain=run=>run?.phase==='unknown'||!run?.active&&['submitting','deleting'].includes(run?.phase);
// 与浮窗共用实时状态；限流可换页，但不提前执行。
export function canReopen(module,state,run,now=Date.now(),aiState){
 if(!isEnabled(state,module)||state.trial||!state.workers?.[module]?.token)return false;
 if(uncertain(run))return ['interaction','followback'].includes(module);
 return ['waiting','fault'].includes(globalThis.XAssistantServicePolicy.moduleIndicator(module,state,run,aiState,now).visual);
}

let service=null,runs={},ai={},logs=[],eligible=0;
const cards={};
const isMember=()=>document.documentElement.dataset.tier==='pro';

// 浮窗和诊断页共享颜色、文案和倒计时，诊断页另外展示错误详情。
export function describe(module,state,run,now=Date.now(),aiState){
 const indicator=globalThis.XAssistantServicePolicy.moduleIndicator(module,state,run,aiState,now);
 const tone={idle:'off',working:'on',waiting:'wait',fault:'warn'}[indicator.visual];
 const worker=state?.workers?.[module];
 let detail;
 if(tone==='on')detail=run?.active?run.activity?.step:undefined;
 else if(tone!=='off'){
  if(uncertain(run))detail=['posting','notifications'].includes(module)?'上次发送结果未知，不会自动重发。请在 X 页面点模块图标，核对后重开。':'上次发送结果未知，同一条不会重发。';
  else if(worker?.manualRateUntil>now)detail='新工作页已就绪，平台限流结束后继续';
  else detail=indicator.aiRetry?aiState.error:worker?.error||run?.error||(tone==='warn'?'请检查工作页':undefined);
 }
 return {...indicator,tone,detail};
}

const clock=ms=>{
 const s=Math.max(0,Math.ceil(ms/1000)),m=Math.floor(s/60);
 const two=v=>String(v).padStart(2,'0');
 return (m>=60?Math.floor(m/60)+':':'')+two(m%60)+':'+two(s%60);
};

function buildCards(){
 for(const [module,info] of Object.entries(MODULES)){
  const lamp=h('span',{class:'lamp'}),detail=h('p',{class:'module-detail'}),meta=h('p',{class:'module-meta'});
  const focus=h('button',{type:'button',class:'secondary small',disabled:true,onclick:action(()=>isMember()&&send('SERVICE_FOCUS',{module}),'service')},'查看工作页');
  const reopen=h('button',{type:'button',class:'small',disabled:true,title:'关闭原标签页并重开工作页',onclick:action(()=>reopenModule(module),'service')},'重开工作页');
  const icon=h('span',{class:'module-key','aria-hidden':'true',innerHTML:ICONS[module]});
  const drawer=h('div',{id:'options-'+module,class:'module-options',hidden:true},
   h('p',{class:'hint'},info.about),detail,meta,
   h('div',{class:'bar'},focus,reopen,h('a',{href:info.link[0]},info.link[1])));
  const open=h('button',{type:'button',class:'module-name',disabled:true,
   'aria-controls':drawer.id,'aria-expanded':'false',onclick:()=>{
    if(!isMember())return;
    drawer.hidden=!drawer.hidden;
    open.setAttribute('aria-expanded',String(!drawer.hidden));
   }},icon,info.name);
  const warning=h('p',{class:'module-warning',role:'status',hidden:true});
  const card=h('section',{class:'module-card',data:{module}},
   h('div',{class:'module-head'},open,lamp),warning,drawer);
  cards[module]={card,open,drawer,lamp,detail,meta,focus,reopen,warning};
  $('module-cards').append(card);
 }
}

function renderCards(){
 const now=Date.now(),active=isMember();
 for(const [module,view] of Object.entries(cards)){
  const run=runs[module]||{},state=describe(module,service,run,now,ai[module]),on=isEnabled(service,module);
  view.card.dataset.tone=state.tone;
  view.card.dataset.visual=state.visual;
  view.card.dataset.selected=String(on);
  const countdown=state.until>now,warning=state.tone==='warn'||(state.tone==='wait'&&!!state.detail);
  const timer=countdown?clock(state.until-now):'';
  view.lamp.textContent=countdown&&state.label==='等待下一次'?timer:state.label+(timer?' · '+timer:'');
  view.open.disabled=!active;
  view.open.title=active?'查看'+MODULES[module].name+'详情与操作':'';
  view.lamp.hidden=!active&&!on&&!warning;
  if(!active){
   view.drawer.hidden=true;
   view.open.setAttribute('aria-expanded','false');
  }
  view.lamp.classList.toggle('countdown',!!timer);
  view.lamp.title=[state.label,state.detail].filter(Boolean).join(' · ');
  view.warning.textContent=warning?state.detail||'请展开模块查看详情':'';
  view.warning.hidden=!warning;
  view.detail.textContent=state.detail||'';view.detail.hidden=warning||!state.detail;
  const meta=[];
  if(module==='posting'){meta.push('可发文案 '+eligible+' 条');if(run.lastPostedAt)meta.push('上次发布 '+new Date(run.lastPostedAt).toLocaleString());}
  view.meta.textContent=meta.join(' · ');view.meta.hidden=!meta.length;
  view.focus.disabled=view.reopen.disabled=!active;
  view.focus.hidden=!active||!Number.isInteger(service?.workers?.[module]?.tabId);
  view.reopen.hidden=!active||!canReopen(module,service,run,now,ai[module]);
 }
}

function renderLogs(){
 const log=logs[0],last=$('recent-logs');
 last.textContent=log?new Date(log.time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+'　'+log.message:'';
 last.title=log?new Date(log.time).toLocaleString()+' · '+log.message:'查看记录';
}
function render(){
 const chip=$('run-state');
 const count=Object.keys(MODULES).filter(module=>isEnabled(service,module)).length;
 chip.textContent=!service?'读取中':count?count+' 项已开启':'已停止';
 chip.dataset.tone=count?'on':'off';
 renderCards();
}

async function currentAccount(){
 const found=await detectAccount();
 if(!found.account)throw Error(found.hasTab?'暂未识别到当前账号，请等 X 主页加载完成后重试':'请先在本浏览器打开并登录 x.com');
 return found;
}

// 只修复已运行的异常工作页，不切换模块或启动已关闭的任务。
async function reopenModule(module){
 if(!isMember()||!canReopen(module,service,runs[module],Date.now(),ai[module]))return;
 const token=service.workers[module].token,{account}=await currentAccount();
 if(!isMember()||!canReopen(module,service,runs[module],Date.now(),ai[module])||service.workers[module].token!==token)return;
 const next=await globalThis.XAssistantServicePolicy.reopenWorker(extra=>send('SERVICE_REPLACE_WORKER',{module,account,token,...extra}));
 if(!next)return;
 service=next;render();note(MODULES[module].name+'工作页已重开');
}

async function load(){
 const keys=[COPIES_KEY,AI_KEY,...Object.values(KEYS)];
 const [state,app,data]=await Promise.all([send('SERVICE_GET'),send('GET'),chrome.storage.local.get(keys)]);
 service=state;logs=app.logs||[];ai=data[AI_KEY]||{};
 for(const module of Object.keys(MODULES))runs[module]=data[KEYS[module]]||{};
 applyCopies(data[COPIES_KEY]);
 render();renderLogs();
}
function applyCopies(copies){
 const rows=copies?.rows||[];
 eligible=eligiblePostingCopies(rows).length;
 $('nav-count').textContent=rows.length;$('nav-count').hidden=!rows.length;
}

export function init(){
 buildCards();
 document.addEventListener('ds-tier-change',renderCards);
 onLocalChange([SERVICE_KEY,COPIES_KEY,AI_KEY,'app',...Object.values(KEYS)],changes=>{
  if(changes[SERVICE_KEY])service={...changes[SERVICE_KEY].newValue};
  if(changes[AI_KEY])ai=changes[AI_KEY].newValue||{};
  for(const module of Object.keys(MODULES))if(changes[KEYS[module]])runs[module]=changes[KEYS[module]].newValue||{};
  if(changes[COPIES_KEY])applyCopies(changes[COPIES_KEY].newValue);
  if(changes.app){logs=changes.app.newValue?.logs||[];renderLogs();}
  render();
 });
 // 仅查看工作页状态时刷新倒计时。
 setInterval(()=>{if(!document.hidden&&!$('worker-details').hidden&&!$('module-cards').closest('[data-page]').hidden)renderCards();},1000);
 load().catch(e=>note(e.message,'error'));
}
