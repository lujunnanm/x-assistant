// AI 设置：密钥、每个任务的模型与思考模式、「+」改写风格。
import {$,h,note,action,onLocalChange,bindSwitch} from './ui.js';
import {AI_CONFIG_KEY,AI_MODELS_KEY,AI_LAST_CALL_PREFIX,LEGACY_THINKING_KEY,TASKS,THINKING,PRESETS,normalizeConfig,readConfig,selectableModels,modelInfo,planCall} from '../ai/config.mjs';
import {API_KEY_STORAGE,verifyCredential,saveModelList,probeModel} from '../ai/deepseek.mjs';
import {COPY_LANGUAGE_KEY,translationLanguage} from '../copy-translation.mjs';
import {VIRAL_REWRITE_KEY,VIRAL_RULES_STATUS_KEY} from '../viral-rewrite.mjs';

const LAST_KEYS=Object.keys(TASKS).map(task=>AI_LAST_CALL_PREFIX+task);
let config=null,listed=[],last={},saving=Promise.resolve();
const rows={};

async function keyStatus(){
 const data=await chrome.storage.local.get(API_KEY_STORAGE),saved=!!data[API_KEY_STORAGE];
 $('api-status').dataset.state=saved?'saved':'empty';
 $('api-status').textContent=saved?'密钥已保存在本浏览器，重启无需重填。':'还没有密钥，请粘贴后点「验证并保存」。';
 $('api-chip').textContent=saved?'已配置':'未配置';$('api-chip').dataset.tone=saved?'on':'warn';
 $('api-key').placeholder=saved?'已保存；要更换请粘贴新密钥':'粘贴 API Key';
 $('api-remove').disabled=!saved;
}

async function saveKey(){
 const value=$('api-key').value.trim();
 if(value.length<16||value.length>256||/\s/.test(value))throw Error('密钥格式无效');
 $('api-status').dataset.state='checking';$('api-status').textContent='正在验证…';
 let ids;
 try{ids=await verifyCredential(value);}
 catch(e){$('api-status').dataset.state='error';$('api-status').textContent=e.message+'；新密钥没有保存';throw e;}
 await chrome.storage.local.set({[API_KEY_STORAGE]:value,xAssistantAIStatusV1:{error:null,time:Date.now()}});
 await saveModelList(chrome.storage.local,ids);
 $('api-key').value='';await keyStatus();note('密钥已验证并保存');
}

function lastLine(task){
 const call=last[task];
 if(!call)return '还没有调用记录';
 return ['最近一次 '+new Date(call.at).toLocaleTimeString(),call.ok?'成功':'失败'+(call.error?'（'+call.error+'）':''),
  (call.ms/1000).toFixed(1)+' 秒',modelInfo(call.model).name+' · 思考'+THINKING[call.thinking]?.label,
  call.tokens?call.tokens.toLocaleString()+' tokens':null,call.fallbackFrom?'因含图改用 Flash':null].filter(Boolean).join(' · ');
}

function save(next){
 config=next;render();
 // 串行写入，连续点击时最后一次生效。
 saving=saving.then(()=>chrome.storage.local.set({[AI_CONFIG_KEY]:config})).then(()=>note('AI 设置已保存'),e=>note('保存失败：'+e.message,'error'));
}
const change=(task,patch)=>save({...config,[task]:{...config[task],...patch}});

async function test(task){
 const button=rows[task].test;button.disabled=true;button.textContent='测试中…';
 try{
  const result=await probeModel(planCall(config,task));
  note(TASKS[task].label+' 可用，用时 '+(result.ms/1000).toFixed(1)+' 秒');
 }finally{button.disabled=false;button.textContent='测试';}
}

function buildTasks(){
 for(const [task,info] of Object.entries(TASKS)){
  const model=h('select',{id:'ai-model-'+task,onchange:()=>change(task,{model:model.value})});
  const radios=Object.entries(THINKING).map(([level,meta])=>{
   const input=h('input',{type:'radio',name:'ai-thinking-'+task,value:level,onchange:()=>change(task,{thinking:level})});
   return h('label',{title:meta.note},input,h('span',{},meta.label));
  });
  const testButton=h('button',{type:'button',class:'secondary small',onclick:action(()=>test(task),'probe-'+task)},'测试');
  const modelNote=h('p',{class:'hint model-note'}),lastNote=h('p',{class:'hint last-call'});
  rows[task]={model,radios:radios.map(label=>label.firstChild),test:testButton,modelNote,lastNote};
  $('ai-tasks').append(h('div',{class:'ai-task',data:{task}},
   h('div',{class:'ai-task-title'},h('h3',{},info.label),h('p',{class:'hint'},info.note)),
   h('label',{class:'ai-model',for:'ai-model-'+task},'模型',model),
   h('fieldset',{class:'segmented'},h('legend',{},'思考模式'),h('div',{},radios)),
   testButton,modelNote,lastNote));
 }
 $('presets').append(...Object.entries(PRESETS).map(([name,preset])=>
  h('button',{type:'button',class:'secondary preset',data:{preset:name},onclick:()=>save(structuredClone(preset.config))},
   h('strong',{},preset.label),h('span',{},preset.note))));
}

function render(){
 if(!config)return;
 for(const [task,row] of Object.entries(rows)){
  const {model,thinking}=config[task];
  const ids=selectableModels(listed,model);
  if(row.model.dataset.ids!==ids.join()){row.model.replaceChildren(...ids.map(id=>new Option(modelInfo(id).name,id)));row.model.dataset.ids=ids.join();}
  row.model.value=model;
  for(const input of row.radios)input.checked=input.value===thinking;
  row.modelNote.textContent=modelInfo(model).note+(thinking==='off'?'':' · 思考'+THINKING[thinking].label+'：'+THINKING[thinking].note);
  row.lastNote.textContent=lastLine(task);
 }
 for(const button of $('presets').children)
  button.setAttribute('aria-pressed',String(Object.entries(PRESETS[button.dataset.preset].config)
   .every(([task,value])=>config[task].model===value.model&&config[task].thinking===value.thinking)));
}

function bindLanguage(){
 const select=$('copy-language'),status=$('copy-language-status');let saved='';
 const render=()=>{select.value=saved;select.disabled=false;status.textContent='下一次点「+」时生效，不改已有文案。';};
 chrome.storage.local.get(COPY_LANGUAGE_KEY).then(data=>{saved=translationLanguage(data[COPY_LANGUAGE_KEY]);render();}).catch(e=>{status.textContent='读取失败：'+e.message;});
 select.onchange=async()=>{
  select.disabled=true;
  try{const value=translationLanguage(select.value);await chrome.storage.local.set({[COPY_LANGUAGE_KEY]:value});saved=value;render();}
  catch(e){render();status.textContent='保存失败：'+e.message;}
 };
 onLocalChange([COPY_LANGUAGE_KEY],changes=>{saved=translationLanguage(changes[COPY_LANGUAGE_KEY].newValue);render();});
}

function bindViral(){
 const status=$('viral-status');let on=true,rules=null;
 const render=()=>{status.textContent=on&&rules?.ok===false?'服务器还没下发爆款规则，正在用插件内置规则。':'';};
 bindSwitch($('viral-toggle'),{key:VIRAL_REWRITE_KEY,label:'爆款叙事改写',status,onRender:value=>{on=value;render();}});
 chrome.storage.local.get(VIRAL_RULES_STATUS_KEY).then(d=>{rules=d[VIRAL_RULES_STATUS_KEY]||null;render();}).catch(()=>{});
 onLocalChange([VIRAL_RULES_STATUS_KEY],changes=>{rules=changes[VIRAL_RULES_STATUS_KEY].newValue||null;render();});
}

async function load(){
 const data=await chrome.storage.local.get([AI_MODELS_KEY,...LAST_KEYS]);
 config=await readConfig();listed=data[AI_MODELS_KEY]||[];
 for(const task of Object.keys(TASKS))last[task]=data[AI_LAST_CALL_PREFIX+task];
 render();
}

export function init(){
 buildTasks();
 $('api-form').onsubmit=action(saveKey,'key');
 $('api-remove').onclick=action(async()=>{await chrome.storage.local.remove(API_KEY_STORAGE);await keyStatus();note('密钥已删除');},'key');
 onLocalChange([AI_CONFIG_KEY,LEGACY_THINKING_KEY,AI_MODELS_KEY,...LAST_KEYS],changes=>{
  if(changes[AI_CONFIG_KEY])config=normalizeConfig(changes[AI_CONFIG_KEY].newValue);
  if(changes[AI_MODELS_KEY])listed=changes[AI_MODELS_KEY].newValue||[];
  for(const task of Object.keys(TASKS))if(changes[AI_LAST_CALL_PREFIX+task])last[task]=changes[AI_LAST_CALL_PREFIX+task].newValue;
  render();
 });
 onLocalChange([API_KEY_STORAGE],()=>keyStatus().catch(()=>{}));
 bindLanguage();bindViral();
 keyStatus().catch(()=>note('无法读取密钥状态','error'));
 load().catch(e=>note(e.message,'error'));
}
