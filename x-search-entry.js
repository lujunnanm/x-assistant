// The public X search bar only. Never edit its value, submit a form or change a worker's search.
(()=>{
 if(window!==top||location.origin!=='https://x.com'||globalThis.DengshenSearchSeed)return;
 const api=globalThis.XAssistantRuntime,workspace=globalThis.XAssistantWorkspace;
 const fields='input[data-testid="SearchBox_Search_Input"],:is(form[role="search"],[role="search"],form[action="/search"]) input:is([type="search"],[role="searchbox"],[name="q"],[role="combobox"])';
 const excluded='[hidden],[inert],[aria-hidden="true"],article,[role="dialog"],[contenteditable="true"],[data-testid^="tweetTextarea"],[data-testid*="dmDrawer" i],[data-testid*="chat-drawer" i],.sacred-timeline-search,#x-assistant-float';
 const entries=new Map();
 // Only search result tabs with our explicit local threshold may hide posts.
 // The fragment isn't sent to X. All decisions use the post's own public counts.
 const threshold=()=>/^\/search\/?$/.test(location.pathname)&&new URLSearchParams(location.search).has('q')
   ?Number(/^#ds-bookmarks=(\d{1,16})$/.exec(location.hash)?.[1]||0):0;
 const resultCard='[data-testid="primaryColumn"] article[data-testid="tweet"]';
 const marked=new Set();
 let minimum=0;
 function bookmarkCount(article){
  const own=selector=>[...article.querySelectorAll(selector)].find(n=>
   n.closest('article')===article&&!n.closest('[data-testid="quoteTweet"],[data-testid="tweetText"],div[lang],[role="link"]:not(a),[aria-hidden="true"]'));
  const tools=own('[data-testid="bookmark"],[data-testid="removeBookmark"]');
  const group=tools?.closest('[role="group"][aria-label]')||(globalThis.DengshenXRead?globalThis.DengshenXRead.postGroup(article):own('[role="group"][aria-label]'));
  if(!group&&!tools)return null;
  for(const el of [group,tools]){
   const text=el?.getAttribute('aria-label')?.normalize('NFKC')||'';
   const match=text.match(/([0-9]+(?:[,\u202f\u00a0 ]\d{3})*(?:\.\d+)?\s*[kKmMbB万萬亿億]?)\s*(?:个|個|次|件の)?\s*(?:书签|書籤|收藏|bookmarks?\b|ブックマーク)/i);
   if(match){
    const n=match[1].trim();
    return globalThis.DengshenAnalytics?.parseCount(n)??Number(n.replace(/[,\s]/g,''));
   }
  }
  // X omits a zero from the action summary. Don't confuse views with saves.
  return tools&&group?0:null;
 }
 function filterResults(n){
  const wasOn=minimum>0;
  minimum=Number.isSafeInteger(n)&&n>0?n:0;
  if(!minimum&&!wasOn)return;
  const next=new Map();
  let gap=0,anyMatch=false;
  if(minimum)for(const article of globalThis.DengshenXRead?.posts(document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main'))??document.querySelectorAll(resultCard)){
   if(article.closest('[role="dialog"],[data-testid="quoteTweet"]')||article.parentElement.closest('article'))continue;
   const count=bookmarkCount(article);
   if(count===null)continue;
   if(count>=minimum){anyMatch=true;gap=0;continue;}
   // Avoid an unlimited chain of auto-loaded pages when no post qualifies.
   next.set(article,++gap%15===0?'gap':'miss');
  }
  if(!anyMatch&&next.size&&next.size<15)next.set(next.keys().next().value,'empty');
  for(const article of marked)if(!next.has(article)){
   article.removeAttribute('data-ds-bm');marked.delete(article);
  }
  for(const [article,state] of next){
   if(article.dataset.dsBm!==state)article.dataset.dsBm=state;
   marked.add(article);
  }
  for(const {button} of entries.values()){
   const sub=button.querySelector('small');
   if(minimum&&!sub){
    const label=document.createElement('small');label.setAttribute('aria-hidden','true');button.append(label);
   }else if(!minimum)sub?.remove();
   if(minimum){
    const label=sub||button.querySelector('small'),text='收藏 ≥ '+minimum;
    if(label.textContent!==text)label.textContent=text;
   }
   const title=minimum?'高级搜索 · 已加载帖子收藏 ≥ '+minimum+'，点击调整':'高级搜索';
   if(button.title!==title)button.title=title;
  }
 }
 // X has a wide Explore field and a much narrower sidebar on the same screen.
 // Keep the complete label in both; drop the icon first as native tools appear.
 const sizes=typeof ResizeObserver==='function'?new ResizeObserver(changes=>{
  for(const {target,contentRect:{width}} of changes){
   if(!target.hasAttribute('data-ds-search-row'))continue;
   const size=width<190?'small':width<260?'compact':'wide';
   if(target.dataset.dsSearchSize!==size)target.dataset.dsSearchSize=size;
  }
 }):null;
 let retired=false,ready=false,frame=0,busy=false,seed=null,expiry,notice,timer,lastPath='';
 function eligible(){
  if(retired||!ready||!api||api.retired?.()||/^\/(?:messages|compose|settings|login|i\/(?:chat|flow|grok|articles?))(?:\/|$)/i.test(location.pathname))return false;
  const s=workspace?.state?.();
  return !!s&&!s.assignment&&!s.active&&!workspace.active?.()&&!!document.getElementById('x-assistant-float');
 }
 function clearSeed(){clearTimeout(expiry);seed=null;}
 // Single-use handoff in the isolated world. No snippets in storage, messages to the site or button attributes.
 globalThis.DengshenSearchSeed=()=>{
  const snapshot=seed;clearSeed();
  const empty={query:'',sort:'top'};
  if(!eligible())return empty;
  const params=/^\/search\/?$/.test(location.pathname)?new URLSearchParams(location.search):null;
  const query=snapshot?.href===location.href?snapshot.query:params?.get('q')||'';
  const min=threshold();
  return {query,sort:params?.get('f')==='live'?'latest':'top',...(min?{minBookmarks:String(min)}:{})};
 };
 function dismiss(){clearTimeout(timer);notice?.remove();notice=null;}
 function failure(){
  dismiss();notice=document.createElement('div');notice.className='ds-x-search-error';
  notice.setAttribute('role','status');notice.textContent='暂时无法打开筛选，请刷新页面重试';
  document.documentElement.append(notice);timer=setTimeout(dismiss,3200);
 }
 function create(input){
  const button=document.createElement('button');
  button.type='button';button.className='ds-x-search-entry';button.title='高级搜索';
  button.setAttribute('aria-label',button.title);button.setAttribute('aria-haspopup','dialog');
  button.innerHTML='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>高级搜索';
  // Do not blur the input (X may replace the search row on blur).
  button.addEventListener('mousedown',e=>e.preventDefault());
  button.addEventListener('click',async e=>{
   e.preventDefault();e.stopPropagation();
   if(!e.isTrusted||busy||!eligible()||!input.isConnected||input.closest(excluded)||!input.matches(fields)||
      entries.get(input)?.button!==button||!button.isConnected||input.disabled||input.readOnly)return;
   dismiss();clearSeed();busy=true;
   seed={query:input.value,href:location.href};expiry=setTimeout(clearSeed,9000);
   try{await api.call({kind:'OPEN_PANEL',section:'search'});}
   catch{clearSeed();if(!retired)failure();}
   finally{busy=false;}
  });
  return button;
 }
 function findRow(input){
  // With no native form, never climb beyond the immediate input wrapper.
  const scope=input.closest('form,[role="search"]')||input.parentElement;
  if(!scope||scope===document.body||scope===document.documentElement)return null;
  // Join the existing horizontal layout, outside <label>. Native clear and
  // submit buttons retain their own width and event handlers.
  let field=input.closest('label')||input;
  if(field===scope||!scope.contains(field))return null;
  while(field.parentElement&&field!==scope){
   const row=field.parentElement,s=getComputedStyle(row);
   const siblings=[...row.children].filter(n=>n!==field&&!n.matches('.ds-x-search-entry'));
   // Don't turn an autocomplete stack into a row. X wraps the input in
   // a single-child flex row, inside a second row containing the clear button.
   if(siblings.some(n=>n.matches('[role="listbox"],[role="menu"]')||n.querySelector('[role="listbox"],[role="menu"]')))return null;
   if(s.display.includes('flex')&&(!s.flexDirection||s.flexDirection.startsWith('row')))return {row,field,mode:'flex'};
   if(row===scope&&field===input&&!siblings.length&&['block','inline-block'].includes(s.display))return {row,field,mode:'inline'};
   field=row;
  }
  return null;
 }
 function remove(input,entry){
  sizes?.unobserve(entry.row);entry.row.removeAttribute('data-ds-search-size');
  entry.button.remove();entry.field.removeAttribute('data-ds-search-field');
  entry.row.removeAttribute('data-ds-search-row');entries.delete(input);
 }
 function mount(){
  frame=0;lastPath=location.pathname;
  const wanted=new Map(),rows=new Set();
  const enabled=eligible();
  if(enabled){
   for(const input of document.querySelectorAll(fields)){
    if(input.disabled||input.readOnly||!['text','search'].includes(input.type)||input.closest(excluded))continue;
    const pair=findRow(input);
    if(pair&&!rows.has(pair.row)){rows.add(pair.row);wanted.set(input,pair);}
   }
  }else{clearSeed();dismiss();}
  for(const [input,entry] of entries){
   const next=wanted.get(input);
   if(next?.row!==entry.row||next.field!==entry.field||next.mode!==entry.mode||entry.button.parentNode!==entry.row)remove(input,entry);
  }
  for(const [input,{row,field,mode}] of wanted){
   if(entries.has(input))continue;
   const button=create(input);
   row.dataset.dsSearchRow=mode;field.dataset.dsSearchField='';
   entries.set(input,{row,field,button,mode});row.append(button);
   sizes?.observe(row);
  }
  filterResults(enabled?threshold():0);
 }
 function schedule(){if(!retired&&!frame)frame=requestAnimationFrame(mount);}
 // Coalesce one paint, and ignore unrelated timeline churn.
 const observer=new MutationObserver(changes=>{
  if(frame||retired)return;
  if(location.pathname!==lastPath||[...entries].some(([input,e])=>!input.isConnected||!e.button.isConnected))return schedule();
  for(const m of changes){
   if(m.attributeName==='aria-label'&&!minimum)continue;
   if(minimum&&(m.target.closest?.(resultCard)||[...m.addedNodes,...m.removedNodes].some(node=>
     node.nodeType===1&&(node.matches('article')||node.querySelector('article')))))return schedule();
   if(m.attributeName==='data-license'||m.target.matches('input,form,[data-ds-search-row],[role="search"]'))return schedule();
   if(m.attributeName&&m.target.querySelector('input'))return schedule();
   for(const node of m.addedNodes)if(node.nodeType===1&&(node.matches('input')||node.querySelector('input')))return schedule();
  }
 });
 function stop(){
  retired=true;observer.disconnect();sizes?.disconnect();cancelAnimationFrame(frame);clearSeed();dismiss();
  for(const [input,entry] of entries)remove(input,entry);
  filterResults(0);
  window.removeEventListener('x-assistant-workspace-state',schedule);
  window.removeEventListener('popstate',schedule);
  window.removeEventListener('hashchange',schedule);
  window.navigation?.removeEventListener('currententrychange',schedule);
 }
 window.addEventListener('x-assistant-invalidate',stop,{once:true});
 window.addEventListener('pagehide',stop,{once:true});
 Promise.resolve(workspace?.ready).then(()=>{
  if(retired)return;
  ready=true;
  window.addEventListener('x-assistant-workspace-state',schedule);
  window.addEventListener('popstate',schedule);
  window.addEventListener('hashchange',schedule);
  window.navigation?.addEventListener('currententrychange',schedule);
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-license','disabled','readonly','data-testid','aria-label','aria-hidden','hidden','inert']});
  mount();
 },stop);
})();
