// 运行规则：互动来源与筛选、各类时间间隔。这里的设置都不会启动任务。
import '../time-policy.js';
import {makeInterval} from './interval.mjs';
import '../interaction-preferences.js';
import {$,h,send,note,action,onLocalChange,bindSwitch} from './ui.js';

const timing=globalThis.XAssistantTimePolicy,prefs=globalThis.XAssistantInteractionPrefs,local=chrome.storage.local;
const METRICS=['views','likes','comments'];

function bindSources(){
 bindSwitch($('interaction-search-toggle'),{key:'xAssistantFriendSearchV1',label:'从搜索结果互动',status:$('interaction-search-status'),
  onRender:on=>{$('interaction-search-options').hidden=!on;$('interaction-search-status').textContent=on?'按下面的关键词搜索选帖':'改用 X 首页时间线选帖';}});
 bindSwitch($('interaction-follow-toggle'),{key:'xAssistantAutoFollowV1',label:'互动时自动关注'});
}

// 滑块：拖动时只更新数字，松手后保存；连续调整时只写最后一个值。
function bindRange(name,{key,valid,unit}){
 const input=$('interaction-'+name),output=$('interaction-'+name+'-value'),status=$('interaction-filter-status');
 let saved=Number(input.value),writing=Promise.resolve(),dragging=false;
 const label=()=>{output.textContent='大于 '+Number(input.value).toLocaleString('zh-CN')+' '+unit;input.setAttribute('aria-valuetext',output.textContent);};
 const render=()=>{if(!dragging){input.value=String(saved);label();}};
 input.oninput=()=>{dragging=true;label();};
 input.onblur=input.onpointercancel=()=>{dragging=false;render();};
 input.onchange=()=>{
  dragging=false;const next=Number(input.value);
  if(!valid(next)){render();return;}
  writing=writing.then(()=>local.set({[key]:next})).then(()=>{saved=next;status.textContent='筛选规则已保存';},()=>{status.textContent='保存失败，仍用之前的规则';}).then(render);
 };
 return value=>{saved=value;render();input.disabled=false;};
}

function bindFilters(){
 const metric=$('interaction-metric'),status=$('interaction-filter-status');
 const show=value=>{metric.value=value;for(const name of METRICS)$('interaction-'+name+'-field').hidden=name!==value;};
 const set={
  views:bindRange('views',{key:prefs.VIEWS_KEY,valid:prefs.validViews,unit:'次'}),
  likes:bindRange('likes',{key:prefs.LIKES_KEY,valid:prefs.validLikes,unit:'个'}),
  comments:bindRange('comments',{key:prefs.COMMENTS_KEY,valid:prefs.validComments,unit:'条'}),
 };
 const keys=[prefs.KEY,prefs.VIEWS_KEY,prefs.LIKES_KEY,prefs.COMMENTS_KEY,prefs.METRIC_KEY];
 const load=async()=>{
  const data=await local.get(keys),base=data[prefs.KEY];
  set.views(prefs.effectiveViews(prefs.normalize(base),data[prefs.VIEWS_KEY]));
  set.likes(prefs.validLikes(data[prefs.LIKES_KEY])?data[prefs.LIKES_KEY]:0);
  set.comments(prefs.validComments(data[prefs.COMMENTS_KEY])?data[prefs.COMMENTS_KEY]:0);
  show(METRICS.includes(data[prefs.METRIC_KEY])?data[prefs.METRIC_KEY]:'views');metric.disabled=false;
 };
 metric.onchange=async()=>{
  show(metric.value);
  try{await local.set({[prefs.METRIC_KEY]:metric.value});status.textContent='筛选规则已保存';}
  catch{status.textContent='保存失败';}
 };
 onLocalChange(keys,()=>load().catch(()=>{}));
 load().catch(()=>{status.textContent='读取筛选规则失败，请刷新页面';});
}

function bindKeywords(){
 const form=$('interaction-search-options'),input=$('interaction-keywords'),button=$('interaction-filters-save'),status=$('interaction-filters-status');
 let saved=prefs.normalize(),dirty=false;
 const render=()=>{if(!dirty)input.value=saved.keywords.join('\n');};
 const load=async()=>{saved=prefs.normalize((await local.get(prefs.KEY))[prefs.KEY]);render();input.disabled=button.disabled=false;};
 input.oninput=()=>{dirty=true;status.textContent='有未保存的关键词';};
 form.onsubmit=action(async()=>{
  const keywords=prefs.parseKeywords(input.value);
  if(JSON.stringify(keywords)!==JSON.stringify(saved.keywords))await local.set({[prefs.KEY]:{...saved,keywords},[prefs.INDEX_KEY]:0});
  saved={...saved,keywords};dirty=false;render();status.textContent='关键词已保存';
 },'keywords');
 onLocalChange([prefs.KEY],changes=>{saved=prefs.normalize(changes[prefs.KEY].newValue);render();});
 load().catch(()=>{status.textContent='读取关键词失败';});
}

function bindTiming(){
 const status=$('time-status');let dirty=false,saved=timing.normalize();
 const render=config=>{
  const values=timing.normalize(config);saved=values;dirty=false;
  $('time-fields').replaceChildren(...Object.entries(timing.fields).filter(([,field])=>!field.legacy).map(([name,field])=>{
   if(field.range)return makeInterval(name,field,values[name]);
   const id=`time-${name}-min`;
   return h('div',{class:'time-row'},h('label',{for:id},field.label),
    h('label',{class:'time-value'},h('input',{type:'number',required:true,min:field.floor,max:field.ceiling,step:1,id,value:values[name].min,'aria-label':field.label+'（秒）'}),'秒'));
  }));
 };
 $('time-form').addEventListener('input',()=>{dirty=true;status.textContent='有未保存的时间设置';});
 $('time-form').onsubmit=action(async()=>{
  const config=Object.fromEntries(Object.entries(timing.fields).map(([name,field])=>{
   if(field.legacy)return [name,saved[name]];
   const min=Number($(`time-${name}-min`).value),max=field.range?Number($(`time-${name}-max`).value):min;
   return [name,{min,max}];
  }));
  render(await send('TIME_SAVE',{config:timing.normalize(config)}));status.textContent='已保存，下一次计时生效';
 },'timing');
 $('time-reset').onclick=()=>{render({...saved,...Object.fromEntries(Object.entries(timing.fields).filter(([,field])=>!field.legacy))});dirty=true;status.textContent='已填入默认值，点保存后生效';};
 onLocalChange([timing.KEY],changes=>{if(!dirty)render(changes[timing.KEY].newValue);});
 send('TIME_GET').then(config=>{if(!dirty){render(config);status.textContent='';}$('time-form').inert=false;}).catch(e=>{status.textContent=e.message;note(e.message,'error');});
}

export function init(){bindSources();bindFilters();bindKeywords();bindTiming();}
