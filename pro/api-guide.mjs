// Only the presence of a local setting matters here. Do not call a model,
// validate credentials over the network, or copy the key into page state.
import {API_KEY_STORAGE} from '../ai/deepseek.mjs';

export function createApiGuide({billing=false,doc=document,win=window,storage=chrome.storage}={}){
 const box=doc.getElementById('ds-api-guide');
 const info=doc.createElement('div'),title=doc.createElement('strong');
 const description=doc.createElement('p'),link=doc.createElement('a');
 info.append(title,description);
 box.setAttribute('role','status');
 box.setAttribute('aria-live','polite');
 box.replaceChildren(info,link);
 let active=false,closed=false,revision=0,result;
 function draw(){
  if(!active||!result||(!billing&&result==='ready')){
   box.hidden=true;
   return;
  }
  const onSettings=!billing&&['#ai','#ai-settings'].includes(win.location.hash);
  const ready=result==='ready',failed=result==='unavailable';
  box.dataset.keyState=result;
  link.hidden=ready;
  if(ready){
   title.textContent='会员已开通 · 已配置 DeepSeek 密钥';
   description.textContent='返回控制台选择功能。';
  }else{
   title.textContent=failed?'会员已解锁 · 暂时无法读取 AI 设置':
    onSettings?'接入 DeepSeek API Key':'会员已解锁 · 请先接入 AI';
   description.textContent=failed?'请检查本机密钥，无需重付。':
    onSettings?'粘贴密钥，点「验证并保存」。':
    '互动、回帖和「+」需 DeepSeek 密钥。原文发帖和回关可直接使用。';
   link.textContent=onSettings?'获取 API Key':failed?'检查 AI 设置':'接入 API Key';
   link.href=onSettings?'https://platform.deepseek.com/api_keys':billing?'../panel.html#ai':'#ai';
   link.target=onSettings?'_blank':'_self';
   link.rel='noopener noreferrer';
  }
  box.hidden=false;
 }
 async function update(){
  const ticket=++revision;
  if(closed||!active){result=null;draw();return;}
  let state;
  try{
   const value=(await storage.local.get(API_KEY_STORAGE))[API_KEY_STORAGE];
   state=typeof value==='string'&&value.trim()?'ready':'missing';
  }catch{state='unavailable';}
  if(ticket!==revision||closed)return;
  result=state;
  draw();
 }
 function setActive(value){
  active=value===true;
  return update();
 }
 function changed(changes,area){
  if(area==='local'&&Object.hasOwn(changes,API_KEY_STORAGE)&&active)update();
 }
 function close(event){
  if(event?.persisted)return;
  closed=true;++revision;
  storage.onChanged?.removeListener(changed);
  win.removeEventListener('hashchange',draw);
  win.removeEventListener('pagehide',close);
 }
 storage.onChanged?.addListener(changed);
 win.addEventListener('hashchange',draw);
 win.addEventListener('pagehide',close);
 return {setActive,close};
}

if(typeof document!=='undefined'&&document.getElementById('ds-api-guide')&&document.getElementById('tier-bar')){
 const guide=createApiGuide();
 const sync=()=>guide.setActive(document.documentElement.dataset.tier==='pro');
 document.addEventListener('ds-tier-change',sync);
 sync();
}
