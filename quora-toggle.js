(()=>{
 const {find,read,expand}=globalThis.XAssistantQuora;
 const runtime=globalThis.XAssistantRuntime,attr='data-sacred-quora-copy',selector='['+attr+']';
 const entries=new Map(),scope='xAssistantPostingCopiesV1';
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
  if(!event.isTrusted||entry.busy||!entry.button.isConnected||entry.button.disabled)return;
  event.stopPropagation();event.preventDefault();
  if(!await globalThis.XAssistantRuntime.memberUI?.allow(event,entry.button))return;
  entry.busy=true;entry.seq++;show(entry,'busy','正在读取 Quora 正文和媒体附件');
  try{
   const row=await expand(entry.row);
   const result=await runtime.memberUI.collect('QUORA_REWRITE_ADD',read(row));
   const detail=[result.mediaCount?'已保存 '+result.mediaCount+' 个附件':null,
    result.omittedImages?'受 4 个附件上限影响，未保存 '+result.omittedImages+' 张配图':null,
    result.mixedMedia?'已保留混合媒体，自动发帖前需拆分':null].filter(Boolean);
   if(entry.button.isConnected)show(entry,'saved',['已加入文案库',...detail].join('；'));
  }catch(error){if(entry.button.isConnected)show(entry,'error','未入库：'+error.message);}
  finally{entry.busy=false;void refresh([...entries.values()].filter(e=>e!==entry&&e.row.id.key===entry.row.id.key));}
 }
 function scan(){
  timer=null;if(closed)return;
  const added=[],seen=new Set();
  for(const row of find()){
   // Vote and question anchors can be nested inside a site button/link.
   const wrapper=row.anchor.parentElement?.closest('a,button,[role="button"]');
   const anchor=wrapper&&wrapper!==row.card&&row.card.contains(wrapper)?wrapper:row.anchor;
   // One target per insertion point; independent question and answer actions
   // have different anchors even inside the same visible card.
   if(seen.has(anchor))continue;seen.add(anchor);
   const old=entries.get(anchor);
   if(old?.row.id.key===row.id.key&&old.button.isConnected){old.row=row;continue;}
   old?.button.remove();
   if(anchor.nextElementSibling?.matches(selector))anchor.nextElementSibling.remove();
   const button=document.createElement('button');
   button.type='button';button.className='x-assistant-copy-post sacred-quora-copy';button.setAttribute(attr,'');
   const entry={row,button,seq:0,busy:false};entries.set(anchor,entry);
   show(entry,'ready');button.addEventListener('click',event=>collect(event,entry));anchor.after(button);added.push(entry);
  }
  for(const [anchor,entry] of entries)if(!seen.has(anchor)){entry.button.remove();entries.delete(anchor);}
  if(added.length)void refresh(added);
 }
 const schedule=()=>{if(!closed&&timer===null)timer=setTimeout(scan,120);};
 const observer=new MutationObserver(changes=>{
  if(changes.some(x=>!x.target.closest?.(selector)&&
    (x.type==='attributes'||[...x.addedNodes,...x.removedNodes].some(n=>!n.matches?.(selector)))))schedule();
 });
 observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['href','aria-hidden']});
 const onStorage=(changes,area)=>{if(area==='local'&&changes[scope])void refresh([...entries.values()]);};
 globalThis.chrome?.storage?.onChanged?.addListener(onStorage);
 window.addEventListener('pageshow',schedule);
 window.addEventListener('popstate',schedule);
 window.addEventListener('x-assistant-invalidate',()=>{
  closed=true;clearTimeout(timer);observer.disconnect();entries.forEach(x=>x.button.remove());entries.clear();
  globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorage);
 },{once:true});
 schedule();
})();
