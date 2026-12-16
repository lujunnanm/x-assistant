// 工作台的被动采集：只读你正在浏览的 X 页面，不滚动、不点击、不改页面。
(()=>{
 if(globalThis.__dsWorkbenchCapture)return;globalThis.__dsWorkbenchCapture=true;
 const SETTINGS='dsWbSettingsV1',QUOTE='[role="link"]:not(a),[data-testid="quoteTweet"],[data-testid="card.wrapper"]';
 let enabled=false,stopped=false,timer=0,due=0;
 const sent=new Map();let page={id:'',ended:false,replies:new Set()};

 const textOf=node=>{
  let out='';
  for(const child of node?.childNodes||[]){
   if(child.nodeType===3)out+=child.nodeValue;
   else if(child.nodeName==='IMG')out+=child.getAttribute('alt')||'';
   else out+=textOf(child);
  }
  return out;
 };
 const outsideQuote=(article,element)=>{const quote=element.closest(QUOTE);return !quote||!article.contains(quote);};
 function read(article){
  const time=[...article.querySelectorAll('a[href*="/status/"] time')].find(t=>outsideQuote(article,t));
  const reader=globalThis.DengshenXRead;
  const href=reader?reader.permalink(article)?.getAttribute('href'):time?.closest('a')?.getAttribute('href');
  const path=href?.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)$/);
  if(!path)return null; // 没有时间戳链接的是广告或占位卡片
  const bodies=[...article.querySelectorAll('[data-testid="tweetText"]')];
  const own=reader?reader.text(article):bodies.find(e=>outsideQuote(article,e)),quoted=bodies.find(e=>!outsideQuote(article,e));
  const at=reader?.createdAt(article);
  const nameBlock=[...article.querySelectorAll('[data-testid="User-Name"]')].find(e=>outsideQuote(article,e));
  const group=reader?reader.postGroup(article):[...article.querySelectorAll('[role="group"][aria-label]')].find(e=>outsideQuote(article,e));
  return {id:path[2],url:'https://x.com/'+path[1]+'/status/'+path[2],name:textOf(nameBlock?.querySelector('a')).trim(),
   text:textOf(own).trim(),quote:textOf(quoted).trim(),postedAt:Number.isFinite(at)?new Date(at).toISOString():time?.getAttribute('datetime')||'',
   truncated:[...article.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].some(e=>outsideQuote(article,e)),
   metricsLabel:group?.getAttribute('aria-label')||''};
 }
 // 详情页里，主帖之后、“发现更多”标题之前的卡片是回复。
 function replies(focalId){
  if(page.id!==focalId)page={id:focalId,ended:false,replies:new Set()};
  if(page.ended)return [];
  const column=document.querySelector('[data-testid="primaryColumn"]');
  if(!column)return [];
  const cells=[...column.querySelectorAll('[data-testid="cellInnerDiv"]')].map(cell=>{
   const article=cell.querySelector('article[data-testid="tweet"]');
   return {post:article?read(article):null,heading:!article&&!!cell.querySelector('h2,[role="heading"]')};
  });
  const focalAt=cells.findIndex(c=>c.post?.id===focalId),found=[];
  for(let i=focalAt+1;i<cells.length;i++){
   const cell=cells[i];
   if(cell.heading){page.ended=true;break;}
   // 主帖被虚拟列表卸载后，只收比主帖更新的卡片。
   if(cell.post&&(focalAt>=0||BigInt(cell.post.id)>BigInt(focalId)))found.push(cell.post);
  }
  return found;
 }
 const signature=post=>post.metricsLabel+'|'+post.text.length+'|'+post.truncated;
 function stop(){stopped=true;observer.disconnect();clearTimeout(timer);}
 async function scan(){
  timer=0;due=0;
  if(stopped||!enabled||location.pathname.startsWith('/i/grok'))return;
  try{const permit=await chrome.runtime.sendMessage({kind:'WB_CAPTURE_READY'});if(!permit?.ok||!permit.state?.enabled||stopped||!enabled)return;}
  catch(error){if(/context invalidated/i.test(error.message))stop();return;}
  const posts=(globalThis.DengshenXRead?.posts()??[...document.querySelectorAll('article[data-testid="tweet"]')]).map(read).filter(Boolean);
  const fresh=posts.filter(p=>sent.get(p.id)!==signature(p)).slice(0,60);
  const focal=location.pathname.match(/^\/[A-Za-z0-9_]{1,15}\/status\/(\d+)/)?.[1];
  const answers=focal?replies(focal).filter(r=>!page.replies.has(r.id)).slice(0,40):[];
  if(!fresh.length&&!answers.length)return;
  // 主帖一起带上，后台才能把回复挂到它上面。
  const main=answers.length&&posts.find(p=>p.id===focal);
  const batch=main&&!fresh.includes(main)?[main,...fresh]:fresh;
  try{
   if(!chrome.runtime?.id)return stop();
   const response=await chrome.runtime.sendMessage({kind:'WB_CAPTURE',posts:batch,detail:answers.length?{id:focal,replies:answers}:null});
   if(response?.code==='WORKBENCH_UNAVAILABLE')return stop();
   if(!response?.ok)return;
   for(const p of fresh)sent.set(p.id,signature(p));
   for(const r of answers)page.replies.add(r.id);
   if(sent.size>3000)sent.clear();
  }catch(error){if(/context invalidated/i.test(error.message))stop();}
 }
 // 防抖，但连续滚动时最多等 4 秒。
 function plan(){
  if(stopped)return;
  const now=Date.now();due||=now+4000;
  clearTimeout(timer);timer=setTimeout(scan,Math.max(0,Math.min(1200,due-now)));
 }
 const observer=new MutationObserver(plan);
 chrome.storage.local.get(SETTINGS).then(data=>{enabled=data[SETTINGS]?.captureEnabled===true;plan();}).catch(()=>{});
 chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local'||!changes[SETTINGS])return;
  enabled=changes[SETTINGS].newValue?.captureEnabled===true;sent.clear();page={id:'',ended:false,replies:new Set()};plan();
 });
 observer.observe(document.documentElement,{childList:true,subtree:true});
})();
