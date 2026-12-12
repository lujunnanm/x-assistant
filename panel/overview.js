// 总览：该做什么、现在在跑什么、哪里需要处理。
import {$,h,send,note,action,onLocalChange} from './ui.js';
import {KEYS} from '../state.mjs';
import {eligiblePostingCopies} from '../posting-copy.mjs';
import {API_KEY_STORAGE} from '../ai/deepseek.mjs';
import {detectAccount,rememberHomeTimeline} from './account.js';

const SERVICE_KEY='xAssistantManagedServiceV1',COPIES_KEY='xAssistantPostingCopiesV1',SEARCH_KEY='xAssistantFriendSearchV1';
// 与悬浮窗相同的模块图标。
const ICONS={
 posting:'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m4.1 17.9 1.4-5.1L16.1 2.3a1.5 1.5 0 0 1 2.1 0l2.6 2.6a1.5 1.5 0 0 1 0 2.1L10.2 17.5Z"/><path d="m14 4.4 4.7 4.7M5.5 12.8l4.7 4.7M3.5 21.2h17"/></svg>',
 interaction:'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 6.8h.8a3.7 3.7 0 0 1 3.7 3.7v4.6a3.7 3.7 0 0 1-3.7 3.7v2.1l-3.1-2.1h-2.3a3.7 3.7 0 0 1-3.6-3.1"/><path d="M6 3.2h7.2A3.8 3.8 0 0 1 17 7v4.1a3.8 3.8 0 0 1-3.8 3.8H8l-3.1 2.3v-2.4a3.8 3.8 0 0 1-2.7-3.6V7A3.8 3.8 0 0 1 6 3.2Z"/><path d="M6 7.7h7.1M6 10.5h5.2"/></svg>',
 notifications:'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.4a8.5 8.5 0 0 1-8.5 8.5H4l1.8-4a8.5 8.5 0 1 1 15.2-4.5Z"/><path d="M8.6 11.7h.1m3.7 0h.1m3.7 0h.1"/></svg>',
 followback:'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7.4" r="3.5"/><path d="M2.8 20.4v-1.3a6.2 6.2 0 0 1 10.6-4.4m1.8 2.5 2.5 2.5 4-4.6"/></svg>',
};
const MODULES={
 posting:{name:'发帖',about:'按顺序发布文案库里启用的文案',link:['#library','文案库']},
 interaction:{name:'互动',about:'在别人的帖子下回复，可顺带关注蓝 V',link:['#interaction-settings','回复规则']},
 notifications:{name:'回帖',about:'回复别人给你的评论和提及',link:['#ai','AI 设置']},
 followback:{name:'回关',about:'回关已关注你的蓝 V 账号',link:['#followback-settings','规则']},
};
const uncertain=run=>run?.phase==='unknown'||!run?.active&&['submitting','deleting'].includes(run?.phase);
// 与浮窗一致：报错时可以关闭原标签页、重开工作页；平台限流冷却期间除外。
export function canReopen(module,state,run,now=Date.now()){
 const worker=state?.workers?.[module];
 if(!state?.enabled||!state.selected?.[module]||!worker)return false;
 if((worker.retryReason==='rate_limit'||['RATE_LIMIT','FOLLOW_RATE_LIMIT'].includes(worker.code))&&Number(worker.retryAt)>now)return false;
 // 发帖、回帖的未知结果要先在浮窗里核对。
 if(uncertain(run))return ['interaction','followback'].includes(module);
 return !!worker.restartAt||['blocked','missing','error'].includes(worker.status)||worker.status==='retrying'&&!!worker.error||worker.code==='RECOVERY_EXHAUSTED';
}

let service=null,runs={},logs=[],setup={key:false,eligible:0,total:0,account:null,hasTab:false};
const cards={};

// 与 X 页面浮窗用同一套判断顺序，措辞更直白。
export function describe(module,state,run,now=Date.now()){
 const selected=state?.selected?.[module]===true,worker=state?.workers?.[module]||{};
 if(!selected)return {tone:'off',label:'未开启'};
 if(!state.enabled)return {tone:'off',label:'等总开关'};
 if(uncertain(run))return {tone:'warn',label:'待核对',detail:['posting','notifications'].includes(module)?'上次发送结果未知，不会自动重发。请在任一 X 页面点浮窗里的图标核对。':'上次发送结果未知，同一条不会重发。'};
 if(worker.restartAt||worker.followbackRestart)return {tone:'warn',label:'等待重启',detail:worker.error,until:worker.restartAt||worker.retryAt};
 if(['blocked','missing','error'].includes(worker.status))return {tone:'warn',label:'需要处理',detail:worker.error||'工作页不可用'};
 if(worker.status==='retrying')return {tone:'wait',label:'稍后重试',detail:worker.error,until:worker.retryAt};
 if(!run?.active)return {tone:'wait',label:worker.status==='starting'?'准备中':'等待中',detail:run?.error};
 const until=Math.max(['waiting','paused_waiting'].includes(run.phase)&&run.nextAt||0,run.activity?.until||0);
 return {tone:until>now?'wait':'on',label:until>now?'等待下一次':'运行中',detail:run.activity?.step,until:until>now?until:undefined};
}

const clock=ms=>{
 const s=Math.max(0,Math.ceil(ms/1000)),m=Math.floor(s/60);
 return m>=60?Math.floor(m/60)+' 小时 '+(m%60)+' 分':m?m+' 分 '+(s%60)+' 秒':s+' 秒';
};

function buildCards(){
 for(const [module,info] of Object.entries(MODULES)){
  const toggle=h('button',{type:'button',role:'switch','aria-checked':'false','aria-label':info.name+'模块',onclick:action(()=>setModule(module),'service')},'开启');
  const lamp=h('span',{class:'lamp'}),detail=h('p',{class:'module-detail'}),meta=h('p',{class:'module-meta'});
  const focus=h('button',{type:'button',class:'secondary small',onclick:action(()=>send('SERVICE_FOCUS',{module}),'service')},'查看工作页');
  const reopen=h('button',{type:'button',class:'small',title:'关闭原标签页并重开工作页',onclick:action(()=>reopenModule(module),'service')},'重开工作页');
  const icon=h('span',{class:'module-key','aria-hidden':'true',innerHTML:ICONS[module]});
  const card=h('section',{class:'module-card',data:{module}},
   h('div',{class:'module-head'},icon,h('h3',{},info.name),lamp,toggle),
   h('p',{class:'hint'},info.about),detail,meta,
   h('div',{class:'bar'},focus,reopen,h('a',{href:info.link[0]},info.link[1])));
  cards[module]={card,toggle,lamp,detail,meta,focus,reopen};
  $('module-cards').append(card);
 }
}

function renderCards(){
 const now=Date.now();
 for(const [module,view] of Object.entries(cards)){
  const run=runs[module]||{},state=describe(module,service,run,now),on=service?.selected?.[module]===true;
  view.card.dataset.tone=state.tone;
  view.toggle.setAttribute('aria-checked',String(on));view.toggle.textContent=on?'已开启':'已关闭';view.toggle.disabled=!service;
  view.lamp.textContent=state.label+(state.until>now?' · '+clock(state.until-now):'');
  view.detail.textContent=state.detail||'';view.detail.hidden=!state.detail;
  const meta=[];
  if(module==='posting'){meta.push('可发文案 '+setup.eligible+' 条');if(run.lastPostedAt)meta.push('上次发布 '+new Date(run.lastPostedAt).toLocaleString());}
  view.meta.textContent=meta.join(' · ');view.meta.hidden=!meta.length;
  view.focus.hidden=!Number.isInteger(service?.workers?.[module]?.tabId);
  view.reopen.hidden=!canReopen(module,service,run,now);
 }
}

function renderMaster(){
 const enabled=!!service?.enabled,chosen=Object.keys(MODULES).filter(m=>service?.selected?.[m]);
 const button=$('master-switch');
 if(service)document.body.dataset.master=String(enabled);
 button.disabled=!service;button.setAttribute('aria-checked',String(enabled));button.textContent=enabled?'运行中':'已停止';
 const account=service?.account?'账号 @'+service.account.slice(1):'';
 $('master-note').textContent=!service?'读取中…':enabled
  ?(chosen.length?'正在运行：'+chosen.map(m=>MODULES[m].name).join('、'):'已开启，请在下面选择模块')+(account?' · '+account:'')
  :'开启前请先在本浏览器登录 X。'+(chosen.length?'开启后运行：'+chosen.map(m=>MODULES[m].name).join('、'):'还没有选择模块');
 const chip=$('run-state');chip.textContent=enabled?'运行中':'已停止';chip.dataset.tone=enabled?'on':'off';
}

function renderSetup(){
 const steps=[
  {done:setup.key,title:'填写 DeepSeek 密钥',text:'改写、互动和回帖都需要',button:h('a',{class:'button',href:'#ai'},'去填写')},
  {done:setup.eligible>0,title:'准备发帖文案',text:setup.total?'库里有 '+setup.total+' 条，但没有可发的':'手动添加，或在各平台点「+」收集；只用互动、回帖可跳过',button:h('a',{class:'button',href:'#library'},'打开文案库')},
  {done:!!(setup.account||service?.account),title:'登录 X',text:setup.hasTab?'已打开 X，但还没读到登录账号':'在本浏览器打开并登录 x.com',
   button:h('button',{type:'button',onclick:action(async()=>{await chrome.tabs.create({url:'https://x.com/home'});},'service')},'打开 X')},
 ];
 const done=steps.filter(step=>step.done).length;
 $('setup').hidden=done===steps.length;
 $('setup-progress').textContent=done+' / '+steps.length+' 已完成';
 $('setup-steps').replaceChildren(...steps.map(step=>h('li',{data:{done:String(step.done)}},
  h('div',{},h('strong',{},step.title),h('span',{class:'hint'},step.done?'已完成':step.text)),step.done?null:step.button)));
}

function renderLogs(){
 $('recent-logs').replaceChildren(...logs.slice(0,5).map(l=>h('div',{},new Date(l.time).toLocaleString()+' · '+l.message)));
}
const render=()=>{renderMaster();renderCards();renderSetup();};

// 开启时核对当前登录账号，和在 X 页面浮窗里操作等价。
async function currentAccount(){
 const found=await detectAccount();
 setup.account=found.account;setup.hasTab=found.hasTab;
 if(!found.account)throw Error(found.hasTab?'没有读到登录账号，请在 X 页面确认已登录后重试':'请先在本浏览器打开并登录 x.com');
 return found;
}
async function usesHomeTimeline(){return (await chrome.storage.local.get(SEARCH_KEY))[SEARCH_KEY]===false;}

async function setModule(module){
 const next=!service?.selected?.[module];
 if(module==='interaction'&&next&&await usesHomeTimeline()){
  const found=await detectAccount();if(found.tabId)await rememberHomeTimeline(found.tabId);
 }
 service=await send('SERVICE_SET',{selected:{[module]:next}});render();
 note(MODULES[module].name+(next?'已开启':'已关闭')+(next&&!service.enabled?'，打开总开关后运行':''));
}

async function reopenModule(module){
 const token=service.workers?.[module]?.token,{account}=await currentAccount();
 service=await send('SERVICE_REPLACE_WORKER',{module,account,token});render();note(MODULES[module].name+'工作页已重开');
}

async function toggleMaster(){
 if(service.enabled){service=await send('SERVICE_SET',{enabled:false});render();note('灯神已停止');return;}
 const {account,tabId}=await currentAccount();
 if(service.selected?.interaction&&await usesHomeTimeline())await rememberHomeTimeline(tabId);
 service=await send('SERVICE_SET',{enabled:true,account});render();note('灯神已开启');
}

async function load(){
 const keys=[COPIES_KEY,API_KEY_STORAGE,...Object.values(KEYS)];
 const [state,app,data]=await Promise.all([send('SERVICE_GET'),send('GET'),chrome.storage.local.get(keys)]);
 service=state;logs=app.logs||[];
 for(const module of Object.keys(MODULES))runs[module]=data[KEYS[module]]||{};
 applyData(data[API_KEY_STORAGE],data[COPIES_KEY]);
 render();renderLogs();
 if(!service.account){const found=await detectAccount();setup.account=found.account;setup.hasTab=found.hasTab;renderSetup();}
}
function applyData(key,copies){
 if(key!==undefined)setup.key=!!key;
 if(copies!==undefined){const rows=copies?.rows||[];setup.total=rows.length;setup.eligible=eligiblePostingCopies(rows).length;
  $('nav-count').textContent=rows.length;$('nav-count').hidden=!rows.length;}
}

export function init(){
 buildCards();
 $('master-switch').onclick=action(toggleMaster,'service');
 onLocalChange([SERVICE_KEY,COPIES_KEY,API_KEY_STORAGE,'app',...Object.values(KEYS)],changes=>{
  if(changes[SERVICE_KEY])service={...changes[SERVICE_KEY].newValue};
  for(const module of Object.keys(MODULES))if(changes[KEYS[module]])runs[module]=changes[KEYS[module]].newValue||{};
  if(changes[API_KEY_STORAGE])setup.key=!!changes[API_KEY_STORAGE].newValue;
  if(changes[COPIES_KEY])applyData(undefined,changes[COPIES_KEY].newValue||null);
  if(changes.app){logs=changes.app.newValue?.logs||[];renderLogs();}
  render();
 });
 // 倒计时：只在总览可见时刷新。
 setInterval(()=>{if(!document.hidden&&!$('module-cards').closest('[data-page]').hidden)renderCards();},1000);
 load().catch(e=>note(e.message,'error'));
}
