// Tencent portal: use one textual link per article. Thumbnail links and the
// card's summary are never a source of text or media for the library.
(()=>{
 const {page,listPage}=globalThis.XAssistantTencentSource;
 const entries=new Map(),buttons=new WeakMap();
 const linkSelector='a[href*="/rain/a/"],a[href*="/omn/"]';
 const ready='读取腾讯新闻原文，按默认语言改写并加入文案库（默认启用，最多 4 张图片）';
 let frame=0,stopped=false,ticket=0;
 function paint(entry,state,tip){
  const b=entry.button;
  b.disabled=state==='busy'||state==='saved';
  b.dataset.state=state;
  b.title=tip;b.setAttribute('aria-label',tip);globalThis.XAssistantRuntime.memberUI?.describe(b,tip);
  const glyph={ready:'+',busy:'···',saved:'✓',error:'↻'}[state];
  if(b.textContent!==glyph)b.textContent=glyph;
 }
 async function check(){
  const ids=Array.from(entries.keys()),request=++ticket;
  for(let i=0;i<ids.length;i+=300){
   const batch=ids.slice(i,i+300);
   try{
    const result=await XAssistantRuntime.call({kind:'TENCENT_LIST_STATUS',ids:batch});
    if(stopped||ticket!==request)return;
    const saved=new Set(result.existing);
    for(const key of batch){
     const entry=entries.get(key);
     if(!entry||entry.busy)continue;
     if(saved.has(key))paint(entry,'saved','已加入文案库');
     else if(entry.button.dataset.state==='saved')paint(entry,'ready',ready);
    }
   }catch{return;} // ADD independently rechecks the library before loading a tab.
  }
 }
 async function collect(event){
  event.preventDefault();event.stopPropagation();
  const entry=buttons.get(event.currentTarget);
  if(!event.isTrusted||!entry||entry.busy||entry.button.disabled||stopped)return;
  if(!await globalThis.XAssistantRuntime.memberUI?.allow(event,entry.button,true))return;
  const {identity,link}=entry;
  if(entries.get(identity.key)!==entry||!listPage(location.href)||!link.isConnected||
    page(link.href)?.key!==identity.key){schedule();return;}
  entry.busy=true;paint(entry,'busy','正在读取原文并改写，请稍候');
  try{
   const result=await XAssistantRuntime.call({kind:'TENCENT_LIST_ADD',url:identity.url});
   paint(entry,'saved',result.omittedImages?'已入库，保留前 4 张正文图片':'已加入文案库');
  }catch(e){paint(entry,'error','入库失败：'+e.message+'。点击重试');}
  finally{entry.busy=false;}
 }
 function update(){
  frame=0;
  if(stopped)return;
  const found=new Map();
  if(listPage(location.href)){
   for(const link of document.querySelectorAll(linkSelector)){
    const identity=page(link.href);
    if(!identity||found.has(identity.key)||link.textContent.trim().length<4||
       link.closest('nav,footer,button,[hidden],[aria-hidden="true"],[data-ad],.ad-wrap,.advertisement')||
       !link.getClientRects().length)continue;
    found.set(identity.key,{link,identity});
   }
  }
  let added=false;
  for(const [key,entry] of entries)if(!found.has(key)){
   entry.button.remove();entries.delete(key);
  }
  for(const [key,{link,identity}] of found){
   let entry=entries.get(key);
   if(!entry){
    const button=document.createElement('button');button.type='button';
    button.className='x-assistant-copy-post sacred-tencent-copy';
    button.setAttribute('data-sacred-tencent-list','');
    entry={button,identity,link,busy:false};entries.set(key,entry);buttons.set(button,entry);
    button.addEventListener('click',collect);paint(entry,'ready',ready);
    added=true;
   }
   entry.link=link;
   if(link.nextElementSibling!==entry.button)link.after(entry.button);
  }
  if(added)check();
 }
 function schedule(){if(!frame&&!stopped)frame=requestAnimationFrame(update);}
 const related=node=>node.nodeType===1&&(node.matches(linkSelector)||node.querySelector(linkSelector)||buttons.has(node));
 const observer=new MutationObserver(changes=>{
  if(changes.some(r=>!buttons.has(r.target)&&(r.type==='attributes'||r.target.closest?.(linkSelector)||
    [...r.addedNodes,...r.removedNodes].some(related))))schedule();
 });
 observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['href','hidden','aria-hidden']});
 const changed=(data,area)=>{if(area==='local'&&data.xAssistantPostingCopiesV1)check();};
 chrome.storage.onChanged.addListener(changed);
 window.addEventListener('pageshow',schedule);
 window.addEventListener('popstate',schedule);
 window.addEventListener('resize',schedule);
 window.addEventListener('x-assistant-invalidate',()=>{
  stopped=true;observer.disconnect();cancelAnimationFrame(frame);chrome.storage.onChanged.removeListener(changed);
  for(const entry of entries.values())entry.button.remove();
  entries.clear();
 },{once:true});
 schedule();
})();
