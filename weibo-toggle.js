// Weibo's per-post "+"; this content script only collects into the library.
(()=>{
 const {view,read,expand}=globalThis.XAssistantWeibo;
 const attr='data-sacred-weibo-copy', selector='['+attr+']';
 const ready='按默认语言改写微博并加入文案库（最多 4 张配图或 1 张动图）';
 const cards=new Map();
 let scheduled=false,stopped=false;
 function state(button,key,message){
  const mark={ready:'+',busy:'···',saved:'✓',error:'↻'}[key];
  if(button.textContent!==mark)button.textContent=mark;
  button.dataset.state=key;button.disabled=key==='busy'||key==='saved';
  button.title=message;button.setAttribute('aria-label',message);globalThis.XAssistantRuntime.memberUI?.describe(button,message);
 }
 async function fetchStatus(items){
  if(!items.length)return;
  for(let i=0;i<items.length;i+=100){
   const batch=items.slice(i,i+100).map(entry=>[entry,++entry.status]);
   try{
    const s=await globalThis.XAssistantRuntime.call({kind:'WEIBO_REWRITE_STATUS',ids:batch.map(([entry])=>entry.identity.key)});
    const existing=new Set(s.existing);
    for(const [entry,sequence] of batch){
     if(cards.get(entry.card)!==entry||entry.status!==sequence||entry.busy)continue;
     if(existing.has(entry.identity.key))state(entry.button,'saved','已加入文案库');
     else if(entry.button.dataset.state==='saved')state(entry.button,'ready',ready);
    }
   }catch{} // The add handler still checks activation and duplicates.
  }
 }
 async function collect(event,entry){
  if(!event.isTrusted||cards.get(entry.card)!==entry||entry.button.disabled)return;
  event.preventDefault();event.stopPropagation();
  if(!await globalThis.XAssistantRuntime.memberUI?.allow(event,entry.button))return;
  entry.busy=true;entry.status++;
  state(entry.button,'busy','正在读取当前微博并加入文案库');
  try{
   await expand(entry.card,entry.identity);
   const post=read(entry.card,entry.identity);
   const result=await globalThis.XAssistantRuntime.memberUI.collect('WEIBO_REWRITE_ADD',post);
   if(cards.get(entry.card)!==entry)return;
   state(entry.button,'saved',result.omittedImages?'已加入文案库；仅保留前 4 张配图':'已加入文案库');
  }catch(error){
   if(cards.get(entry.card)===entry)state(entry.button,'error','未入库：'+(error?.message||'未知错误'));
  }finally{entry.busy=false;}
 }
 function scan(){
  scheduled=false;if(stopped)return;
  const seen=new Set(),added=[];
  for(const card of document.querySelectorAll('article')){
   const current=view(card);if(!current)continue;
   seen.add(card);
   const existing=cards.get(card);
   if(existing?.identity.key===current.identity.key&&existing.anchor===current.anchor&&existing.button.isConnected)continue;
   existing?.button.remove();
   current.anchor.parentElement?.querySelector(selector)?.remove(); // stale UI after extension reload
   const button=document.createElement('button');
   button.type='button';button.className='x-assistant-copy-post sacred-weibo-copy';button.setAttribute(attr,'');
   const entry={...current,button,status:0,busy:false};
   cards.set(card,entry);state(button,'ready',ready);
   button.addEventListener('click',event=>collect(event,entry));
   // Keep in the metadata row; do not insert inside the time link or its wrappers.
   const mount=current.anchor.parentElement?.closest('a,button,[role="button"]');
   (mount&&mount!==card&&card.contains(mount)?mount:current.anchor).after(button);
   added.push(entry);
  }
  for(const [card,entry] of cards)if(!seen.has(card)){entry.button.remove();cards.delete(card);}
  void fetchStatus(added);
 }
 const schedule=()=>{if(!stopped&&!scheduled){scheduled=true;requestAnimationFrame(scan);}};
 const observer=new MutationObserver(changes=>{if(changes.some(r=>!r.target.closest?.(selector)))schedule();});
 observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});
 const onStorage=(changes,area)=>{if(area==='local'&&changes.xAssistantPostingCopiesV1)void fetchStatus([...cards.values()]);};
 globalThis.chrome?.storage?.onChanged?.addListener(onStorage);
 window.addEventListener('pageshow',schedule);
 window.addEventListener('popstate',schedule);
 window.addEventListener('x-assistant-invalidate',()=>{
  stopped=true;observer.disconnect();for(const entry of cards.values())entry.button.remove();cards.clear();
  globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorage);
 },{once:true});
 schedule();
})();
