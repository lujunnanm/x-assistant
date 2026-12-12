// 控制台各页面共用的小工具。
export const $=id=>document.getElementById(id);

export function h(tag,props={},...children){
 const node=document.createElement(tag);
 for(const [key,value] of Object.entries(props||{})){
  if(value===undefined||value===null||value===false)continue;
  if(key==='class')node.className=value;
  else if(key==='data')Object.assign(node.dataset,value);
  else if(key.startsWith('on'))node[key]=value;
  else if(key.includes('-'))node.setAttribute(key,value);
  else node[key]=value;
 }
 node.append(...children.flat().filter(child=>child!==null&&child!==undefined&&child!==false));
 return node;
}

export async function send(kind,extra={}){
 const r=await chrome.runtime.sendMessage({kind,...extra});
 if(!r?.ok)throw Object.assign(Error(r?.error||'后台未响应'),{code:r?.code});
 return r.state;
}

let noteTimer=null;
export function note(text,tone='info'){
 const box=$('message');
 box.textContent=text;box.dataset.tone=tone;
 clearTimeout(noteTimer);
 if(tone!=='error'&&text)noteTimer=setTimeout(()=>{box.textContent='';},6000);
}

// 同一组操作串行，避免连点造成的版本冲突；不同组互不阻塞。
const busy=new Set();
export function action(fn,scope='library'){
 return async event=>{
  if(event?.type==='submit')event.preventDefault();
  if(busy.has(scope)){note('正在处理，请稍候');return;}
  busy.add(scope);document.querySelector('main').setAttribute('aria-busy','true');
  try{await fn(event);}
  catch(e){note(e.message,'error');}
  finally{busy.delete(scope);if(!busy.size)document.querySelector('main').removeAttribute('aria-busy');}
 };
}

// DOM dialog, not window.confirm(): some browsers suppress native prompts from background tabs.
export function confirmChange(message,buttonText){
 const dialog=$('library-confirm'),cancel=$('library-confirm-cancel'),accept=$('library-confirm-accept');
 if(dialog.open)return Promise.resolve(false);
 $('library-confirm-description').textContent=message;accept.textContent=buttonText;
 return new Promise((resolve,reject)=>{
  let approved=false;
  const finish=()=>{cleanup();resolve(approved);};
  const dismiss=()=>{approved=false;if(dialog.open)dialog.close();};
  // A visible extension page can receive a real click while Chromium reports
  // hasFocus() false. The trusted click on this modal is the consent evidence.
  const agree=e=>{if(e.isTrusted&&!document.hidden){approved=true;dialog.close();}};
  function cleanup(){cancel.removeEventListener('click',dismiss);accept.removeEventListener('click',agree);dialog.removeEventListener('close',finish);window.removeEventListener('pagehide',dismiss);}
  cancel.addEventListener('click',dismiss);accept.addEventListener('click',agree);dialog.addEventListener('close',finish);window.addEventListener('pagehide',dismiss);
  try{dialog.showModal();cancel.focus();}catch(e){cleanup();reject(e);}
 });
}

// 订阅本地存储里的若干键。
export function onLocalChange(keys,handler){
 chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&keys.some(key=>changes[key]))handler(changes);
 });
}

export function download(name,payload){
 const url=URL.createObjectURL(payload),link=h('a',{href:url,download:name});
 link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

// 开关按钮（role=switch）绑定一个布尔设置项。
export function bindSwitch(button,{key,label,fallback=true,onRender=()=>{},status}){
 let revision=0;
 const read=value=>fallback?value!==false:value===true;
 const render=value=>{
  const on=read(value);
  button.setAttribute('aria-checked',String(on));button.textContent=label+'：'+(on?'开启':'关闭');
  onRender(on);
 };
 onLocalChange([key],changes=>{revision++;render(changes[key].newValue);});
 const initial=revision;
 chrome.storage.local.get(key).then(data=>{if(revision===initial)render(data[key]);button.disabled=false;})
  .catch(()=>{button.textContent=label+'：读取失败';});
 button.onclick=async()=>{
  if(button.disabled)return;
  const at=revision,next=button.getAttribute('aria-checked')!=='true';
  button.disabled=true;
  try{await chrome.storage.local.set({[key]:next});if(revision===at)render(next);}
  catch{if(status)status.textContent=label+'保存失败，请重试。';}
  finally{button.disabled=false;}
 };
}
