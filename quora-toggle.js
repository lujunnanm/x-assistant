(()=>{
 const {find,read,expand}=globalThis.XAssistantQuora;
 const runtime=globalThis.XAssistantRuntime,attr='data-sacred-quora-copy',selector='['+attr+']';
 const entries=new Map(),pending=new Set(),scope='xAssistantPostingCopiesV1';
 const title='读取并按默认语言改写 Quora 内容，只加入灯神文案库';
 let timer=null,closed=false;
 function show(entry,state,why=title){
  const b=entry.button,value={ready:'+',busy:'···',saved:'✓',error:'↻'}[state];
  if(b.textContent!==value)b.textContent=value;
  b.disabled=state==='busy'||state==='saved';b.dataset.state=state;b.title=why;b.setAttribute('aria-label',why);globalThis.XAssistantRuntime.memberUI?.describe(b,why);
 }
 async function refresh(items){
  for(let i=0;i<items.length;i+=100){
   const refs=items.slice(i,i+100).map(entry=>[entry,++entry.seq]);
   try{
    const {existing}=await runtime.call({kind:'QUORA_REWRITE_STATUS',ids:[...new Set(refs.map(([e])=>e.row.id.key))]});
    const stored=new Set(existing);
    for(const [e,s] of refs)if(e.button.isConnected&&e.seq===s&&!e.busy){
     if(stored.has(e.row.id.key)){if(e.button.dataset.state!=='saved')show(e,'saved','已加入文案库');}
     else if(e.button.dataset.state==='saved')show(e,'ready');
    }
   }catch{}
  }
 }
 async function collect(event,entry){
  event.stopPropagation();event.preventDefault();
  const initial=entry.row,key=initial.id.key,url=location.href;
  if(!event.isTrusted||pending.has(key)||!entry.button.isConnected||entry.button.disabled||closed)return;
  pending.add(key);
  try{
   if(!await runtime.memberUI?.allow(event,entry.button)||closed||!entry.button.isConnected||url!==location.href)return;
   for(const e of entries.values())if(e.row.id.key===key){
    e.busy=true;e.seq++;show(e,'busy','正在读取 Quora 正文和媒体附件');
   }
   const row=await expand(initial);
   if(closed||url!==location.href||row.id.key!==key)throw Error('页面已变化，请在目标帖子重新点击「+」');
   const result=await runtime.memberUI.collect('QUORA_REWRITE_ADD',read(row));
   const detail=[result.mediaCount?'已保存 '+result.mediaCount+' 个附件':null,
    result.omittedImages?'受 4 个附件上限影响，未保存 '+result.omittedImages+' 张配图':null,
    result.mixedMedia?'已保留混合媒体，自动发帖前需拆分':null].filter(Boolean);
   for(const e of entries.values())if(e.row.id.key===key){
    e.seq++;show(e,'saved',['已加入文案库',...detail].join('；'));
   }
  }catch(error){
   for(const e of entries.values())if(e.row.id.key===key)show(e,'error','未入库：'+error.message);
  }finally{
   for(const e of entries.values())if(e.row.id.key===key)e.busy=false;
   pending.delete(key);
  }
 }
 function insertionPoint(row){
  // A translated byline can clip everything after the date. Place the
  // control outside an ellipsized line, never inside the date link itself.
  const stamp=row.anchor.matches('a.post_timestamp');
  const parent=row.anchor.parentElement;
  const clipped=stamp&&parent?.closest('.qu-truncateLines--1,.qu-textOverflow--ellipsis,[style*="text-overflow: ellipsis"]');
  const node=clipped&&row.card.contains(clipped)&&clipped!==row.card?clipped:row.anchor;
  const wrapper=node.parentElement?.closest('a,button,[role="button"]');
  return wrapper&&wrapper!==row.card&&row.card.contains(wrapper)?wrapper:node;
 }
 function scan(){
  timer=null;if(closed)return;
  const added=[],seen=new Set();
  for(const row of find())for(const anchor of [insertionPoint(row),row.footer]){
   if(!anchor?.isConnected)continue;
   // One target per insertion point; independent question and answer actions
   // have different anchors even inside the same visible card.
   if(seen.has(anchor))continue;seen.add(anchor);
   const old=entries.get(anchor);
   if(old?.row.id.key===row.id.key&&old.button.isConnected&&old.button.parentElement===anchor.parentElement){
    old.row=row;
    if(old.button.hidden)old.button.hidden=false;
    if(old.button.style.display==='none')old.button.style.removeProperty('display');
    continue;
   }
   old?.button.remove();
   if(anchor.nextElementSibling?.matches(selector))anchor.nextElementSibling.remove();
   const button=document.createElement('button');
   button.type='button';button.className='x-assistant-copy-post sacred-quora-copy notranslate';button.setAttribute(attr,'');
   button.dataset.quoraPlacement=anchor===row.footer?'action':'primary';
   const entry={row,button,seq:0,busy:false};entries.set(anchor,entry);
   button.translate=false;runtime.memberUI?.guard?.(button);
   show(entry,'ready');button.addEventListener('click',event=>collect(event,entry));anchor.after(button);added.push(entry);
  }
  for(const [anchor,entry] of entries)if(!seen.has(anchor)){entry.button.remove();entries.delete(anchor);}
  if(added.length)void refresh(added);
 }
 const schedule=()=>{if(!closed&&timer===null)timer=setTimeout(scan,120);};
 const observer=new MutationObserver(changes=>{
  if(changes.some(x=>{
   if(x.type==='attributes'){
    if(x.attributeName==='class'||x.attributeName==='style'){
     return x.target===document.documentElement||x.target.matches(selector+',a.post_timestamp,.qu-zIndex--action_bar,.qu-userSelect--text')||
       x.target.closest('.q-click-wrapper')&&/translat|display\s*:\s*none/i.test((x.target.getAttribute(x.attributeName)||'')+' '+x.oldValue);
    }
    return true;
   }
   return !x.target.closest?.(selector)&&(x.removedNodes.length||[...x.addedNodes].some(n=>!n.matches?.(selector)));
  }))schedule();
 });
 observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeOldValue:true,
  attributeFilter:['href','aria-hidden','hidden','inert','data-src','data-srcset','srcset','class','style','lang']});
 const onStorage=(changes,area)=>{if(area==='local'&&changes[scope])void refresh([...entries.values()]);};
 globalThis.chrome?.storage?.onChanged?.addListener(onStorage);
 window.addEventListener('pageshow',schedule);
 window.addEventListener('popstate',schedule);
 window.navigation?.addEventListener('currententrychange',schedule);
 window.addEventListener('x-assistant-invalidate',()=>{
  closed=true;clearTimeout(timer);observer.disconnect();entries.forEach(x=>x.button.remove());entries.clear();
  window.removeEventListener('pageshow',schedule);
  window.removeEventListener('popstate',schedule);
  window.navigation?.removeEventListener('currententrychange',schedule);
  globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorage);
 },{once:true});
 schedule();
})();
