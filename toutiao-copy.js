// Shared "+" UI for standalone article collectors; no posting code.
(()=>{
 const config=globalThis.XAssistantTencent?['腾讯新闻','TENCENT',globalThis.XAssistantTencent]:
  globalThis.XAssistantNetease?['网易','NETEASE',globalThis.XAssistantNetease]:
  globalThis.XAssistantSohu?['搜狐','SOHU',globalThis.XAssistantSohu]:['头条','TOUTIAO',globalThis.XAssistantToutiao];
 const [platform,prefix,{detail,read}]=config,slug=prefix.toLowerCase(),attr='data-sacred-'+slug+'-copy';
 const selector='['+attr+']';
 let current,scheduled=false,stopped=false;
 const label=(button,state,message)=>{
  const glyph={ready:'+',busy:'···',saved:'✓',error:'↻'}[state];
  if(button.textContent!==glyph)button.textContent=glyph;
  button.dataset.state=state;button.disabled=state==='busy'||state==='saved';
  button.title=message;button.setAttribute('aria-label',message);globalThis.XAssistantRuntime.memberUI?.describe(button,message);
 };
 const ready='按默认语言改写'+platform+'内容并加入文案库（默认启用；最多 4 张图片'+(['NETEASE','TENCENT'].includes(prefix)?'':'或 1 个 MP4 视频')+'）';
 async function status(entry){
  const {button,key}=entry,request=++entry.request;
  try{
   const {existing}=await globalThis.XAssistantRuntime.call({kind:prefix+'_REWRITE_STATUS',ids:[key]});
   if(current!==entry||request!==entry.request||entry.busy)return;
   if(existing.includes(key))label(button,'saved','已加入文案库');
   else if(button.dataset.state==='saved')label(button,'ready',ready);
  }catch{} // The worker checks duplicates again before processing or saving.
 }
 async function collect(event,entry){
  event.preventDefault();event.stopPropagation();
  if(!event.isTrusted||current!==entry||entry.button.disabled)return;
  if(!await globalThis.XAssistantRuntime.memberUI?.allow(event,entry.button))return;
  entry.busy=true;entry.request++;
  const button=entry.button;
  label(button,'busy','正在读取'+platform+'正文和附件并入库');
  try{
   const post=read(entry.identity);
   const result=await globalThis.XAssistantRuntime.memberUI.collect(prefix+'_REWRITE_ADD',post);
   if(current===entry)label(button,'saved',result.omittedImages?'已入库；仅保存前 '+(post.attachments.length-result.omittedImages)+' 张图片':'已加入文案库');
  }catch(error){
   if(current===entry)label(button,'error','入库失败：'+(error?.message||'未知错误'));
  }finally{entry.busy=false;}
 }
 // Prefer a byline within this detail, never another story or the body.
 // Unknown templates retain the original title/toolbar fallback.
 function metadata(view){
  if(view?.identity.type!=='article')return null;
  const selectors={
   TENCENT:'.article-meta,.article-info,.article-source,.content-article-info,.article-author,.qq_articleInfo',
   NETEASE:'.post_info,.post_time_source,#post_time_source',
   TOUTIAO:'.article-meta,.article-info,.article-sub,.article-header .meta',
   SOHU:'.text-title .article-info,.text-title .article-meta,.text-title .article-sub'
  };
  return [...view.root.querySelectorAll(selectors[prefix])].find(el=>
    !view.body?.contains(el)&&!el.contains(view.body)&&
    !el.closest('button,a,[role="link"],[role="button"],[hidden],[aria-hidden="true"]')&&
    el.getClientRects().length>0) || null;
 }
 function update(){
  scheduled=false;if(stopped)return;
  const view=detail(),group=metadata(view)||view?.mount||(view?.identity.type==='article'?view.title:
    view?.identity.type==='w'?view.root.parentElement.querySelector('.wtt-meta')||view.root:
    view?.root?.querySelector('.left-block')||view?.root);
  if(!group||!view){current?.button.remove();current=null;return;}
  if(current?.key===view.identity.key&&current.group===group&&current.button.isConnected)return;
  current?.button.remove();document.querySelectorAll(selector).forEach(b=>b.remove());
  const button=document.createElement('button');button.type='button';button.setAttribute(attr,'');
  button.className='x-assistant-copy-post '+('sacred-'+slug+'-copy');
  const entry={key:view.identity.key,identity:view.identity,button,group,request:0,busy:false};current=entry;
  label(button,'ready',ready);button.addEventListener('click',event=>collect(event,entry));group.append(button);status(entry);
 }
 const schedule=()=>{if(!stopped&&!scheduled){scheduled=true;requestAnimationFrame(update);}};
 const observer=new MutationObserver(changes=>{if(changes.some(record=>!record.target.closest?.(selector)))schedule();});
 const watch={childList:true,subtree:true};
 if(prefix==='TENCENT')Object.assign(watch,{attributes:true,attributeFilter:['href','content','data-article-id','data-news-id']});
 observer.observe(document.documentElement,watch);
 const onStorage=(changes,area)=>{if(area==='local'&&changes.xAssistantPostingCopiesV1&&current)status(current);};
 globalThis.chrome?.storage?.onChanged?.addListener(onStorage);
 const stop=()=>{stopped=true;observer.disconnect();current?.button.remove();current=null;globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorage);};
 window.addEventListener('pageshow',schedule);
 window.addEventListener('popstate',schedule);
 window.addEventListener('x-assistant-invalidate',stop,{once:true});
 schedule();
})();
