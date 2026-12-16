// 灯神 7.0 · X 页面数据采集（只读）。
// 不发帖、不调用 X 接口。仅在扩展自建的隐藏页切换 3M 日期范围或翻阅本人主页，
// 把本人原创帖的曝光/互动记录到浏览器本地（chrome.storage.local），按每小时增量显示流速徽标，不限发布时间。
// 免费数据分析不依赖会员服务；仍核对账号、页面可见性和同步开关。
(()=>{
 const A=globalThis.DengshenAnalytics,RT=globalThis.XAssistantRuntime;
 if(!A||!RT||globalThis.__dengshenAnalyticsCollector)return;
 globalThis.__dengshenAnalyticsCollector=true;

 const SAVE_DELAY=900,SCAN_PAUSE=900;
 let settings=A.mergeSettings(),posts={},watch={},ledger={},retired=false;
 let dirty=false,saveTimer=0,scanTimer=0,scanning=null,observer=null,knownMe='';

 const AUTO='dsAnalyticsAutoEnabledV1';
 let autoEnabled=true,nextCheck=0,ready=false,requested=false,storeError=false;
 const pendingPosts=new Set(),pendingWatch=new Set();
 // Serialize across all X documents, including account changes and storage merges.
 const locked=fn=>navigator.locks?.request?navigator.locks.request('dengshen-analysis-storage',fn):fn();
 const cards=()=>globalThis.DengshenXRead?.posts()??document.querySelectorAll('article[data-testid="tweet"]');
 const selfHandle=()=>{
  const read=globalThis.DengshenXRead;
  const href=(read?read.profile():document.querySelector('[data-testid="AppTabBar_Profile_Link"]'))?.getAttribute('href')||'';
  return /^\/[A-Za-z0-9_]{1,15}$/.test(href)?href.slice(1).toLowerCase():'';
 };
 const log=(kind,detail)=>{
  // 诊断只记结构性信息（数量、是否找到），不记帖子内容。
  locked(()=>RT.storage.get([A.KEYS.diag,A.KEYS.me]).then(r=>{
   if(retired||knownMe&&knownMe!==r[A.KEYS.me])return;
   const d=r[A.KEYS.diag]||{};
   d[kind]={t:Date.now(),...detail};
   return RT.storage.set({[A.KEYS.diag]:d});
  })).catch(()=>{});
 };

 // ---------- 存取 ----------
 const ownerKey=async handle=>{
  const hash=await crypto.subtle.digest('SHA-256',Uint8Array.from(handle,c=>c.charCodeAt(0)));
  return 'dsAnalyticsArchiveV1_'+[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
 };
 // Keep existing public storage keys for the active account; atomically swap
 // all private maps on account changes. Only the enrollment date follows
 // the account; all other settings, including unknown fields, stay shared.
 async function bindAccount(me){
  return locked(async()=>{
   const {me:id,posts:p,watch:w,ledger:l,diag:d,settings:s}=A.KEYS;
   const from=(await RT.storage.get(id))[id];
   if(retired||document.hidden||selfHandle()!==me)return false;
   if(from===me&&loadedMe===me)return true;
   const keys=[p,w,l,d];
   if(from&&from!==me){
    if(!document.hasFocus()||!HANDLE.test(from))return false;
    const [outgoing,incoming]=await Promise.all([ownerKey(from),ownerKey(me)]);
    const raw=await RT.storage.get([...keys,incoming,id,s]);
    if(raw[id]!==from||retired||document.hidden||!document.hasFocus()||selfHandle()!==me)return false;
    const maps=k=>Object.fromEntries(keys.map(key=>[key,k?.[key]||{}]));
    const archive={...maps(raw),[s]:{rewardsStart:A.mergeSettings(raw[s]).rewardsStart}};
    const next=maps(raw[incoming]);
    const prefs={...raw[s],rewardsStart:A.mergeSettings(raw[incoming]?.[s]).rewardsStart};
    await RT.storage.set({[outgoing]:archive,[incoming]:null,[id]:me,...next,[s]:prefs,dsAnalyticsSyncV1:null});
    settings=A.mergeSettings(prefs);
    posts=next[p];watch=next[w];ledger=next[l];
   }else{
    if(!from)await RT.storage.set({[id]:me});
    const current=await RT.storage.get(keys);
    posts=current[p]||{};watch=current[w]||{};ledger=current[l]||{};
   }
   loadedMe=me;return true;
  });
 }
 let loadedMe='';
 async function load(){
  const r=await RT.storage.get([A.KEYS.posts,A.KEYS.watch,A.KEYS.ledger,A.KEYS.settings,AUTO,A.KEYS.me]);
  loadedMe=r[A.KEYS.me]||'';
  autoEnabled=r[AUTO]!==false;
  posts=r[A.KEYS.posts]||{};watch=r[A.KEYS.watch]||{};ledger=r[A.KEYS.ledger]||{};
  settings=A.mergeSettings(r[A.KEYS.settings]);
  // 7.0 早期版本把「账号分析 · 内容」页的帖子读成了空数据（没有曝光、回复也算进来），清掉这些空记录，下次打开那页会按新格式重新读
  const junk=Object.keys(posts).filter(id=>posts[id]?.src==='net'&&posts[id].views==null&&posts[id].likes==null);
  if(junk.length){
   for(const id of junk)delete posts[id];
   await locked(async()=>{
    const active=await RT.storage.get([A.KEYS.posts,A.KEYS.me]);
    if((active[A.KEYS.me]||'')!==loadedMe)return;
    const latest=active[A.KEYS.posts]||{};
    for(const id of junk)if(latest[id]?.src==='net'&&latest[id].views==null&&latest[id].likes==null)delete latest[id];
    await RT.storage.set({[A.KEYS.posts]:latest});
   });
   log('cleanup',{removed:junk.length});
  }
 }
 // Only write records observed by this document. Never replay an entire stale map
 // from another tab on navigation. A per-origin lock protects read/merge/write.
 let saveChain=Promise.resolve(),firstSave=true;
 function scheduleSave(id,other=false){
  if(id)(other?pendingWatch:pendingPosts).add(id);
  dirty=pendingPosts.size>0||pendingWatch.size>0;
  if(!saveTimer&&dirty){
   saveTimer=setTimeout(flush,firstSave?120:SAVE_DELAY);
   firstSave=false;
  }
 }
 let saving=0;
 function flush(){
  clearTimeout(saveTimer);saveTimer=0;
  if(!dirty||retired)return saveChain;
  const mine=[...pendingPosts],observed=[...pendingWatch];
  saving++;
  pendingPosts.clear();pendingWatch.clear();dirty=false;
  saveChain=saveChain.then(()=>locked(async()=>{
   const now=Date.now();
   const r=await RT.storage.get([A.KEYS.posts,A.KEYS.watch,A.KEYS.me]);
   if(retired||knownMe&&knownMe!==r[A.KEYS.me])return;
   const merged=r[A.KEYS.posts]||{},w=r[A.KEYS.watch]||{};
   for(const id of mine){
    const a=merged[id],b=posts[id];
    if(knownReplies.has(id)){delete merged[id];continue;}
    if(!b)continue;
    const recent=(a?.lastSeen||0)>(b.lastSeen||0)?a:b;
    const earlier=recent===a?b:a;
    // A later card can omit metrics already seen in the analytics response.
    const row=earlier?A.mergePost(earlier,{...recent,author:recent.account},recent.lastSeen):recent;
    merged[id]={...row,firstSeen:Math.min(a?.firstSeen??now,b.firstSeen??now)};
   }
   for(const id of observed){
    const a=w[id],b=watch[id];
    if(!b)continue;
    const recent=(a?.s?.at(-1)?.[0]||0)>(b.s?.at(-1)?.[0]||0)?a:b;
    // A different tab may have a newer view snapshot but no visible feed
    // card. Merge the two independent observations, never their owners.
    const next={...recent,s:A.mergeSnaps(a?.s,b.s)};
    const candidate=r=>r&&r.a===recent.a&&r.c===recent.c?r.hot:undefined;
    const hot=mergeHot(candidate(a),candidate(b),knownMe);
    if(hot===undefined)delete next.hot;else next.hot=hot;
    w[id]=next;
   }
   const saved=A.prunePosts(merged,now),watched=A.pruneWatch(w,now);
   await RT.storage.set({[A.KEYS.posts]:saved,[A.KEYS.watch]:watched});
   if(!dirty&&saving===1){posts=saved;watch=watched;}
  })).catch(e=>{
   storeError=true;
   if(RT.isInvalid(e))return retire();
   mine.forEach(id=>pendingPosts.add(id));observed.forEach(id=>pendingWatch.add(id));dirty=true;
  }).finally(()=>{saving--;});
  return saveChain;
 }

 // ---------- 读取页面上的帖子 ----------
 const lastCard=new WeakMap();
 function handleCard(article,me){
  const row=A.readCard(article);
  if(!row||!Number.isFinite(row.createdAt))return null;
  const now=Date.now();
  if(row.createdAt>now)return null;
  // A focus/scroll/DOM sweep is not an independent view observation.
  const signature=JSON.stringify(row),changed=lastCard.get(article)!==signature;
  lastCard.set(article,signature);
  if(row.author===me&&!row.isRepost){
   // 只记原创主帖；回复也会出现在个人主页的“回复”页。X 数据里标明是回复的直接排除，否则按卡片上下文判断。
   if(knownReplies.has(row.id)||isReplyCard(article))return {row,mine:false};
   if(changed){
    posts[row.id]=A.mergePost(posts[row.id],row,now);
    scheduleSave(row.id);
   }
   return {row,mine:true,post:posts[row.id]};
  }
  if(Number.isFinite(row.views)||watch[row.id]){
   const key=row.id,w=watch[key]||{c:row.createdAt,s:[]};
   if(changed&&Number.isFinite(row.views)){
    w.a=row.author;w.x=row.text.slice(0,80);
    w.s=A.addSnap(w.s,now,row.views,row.viewSource);watch[key]=w;scheduleSave(key,true);
   }
   return {row,mine:false,post:{createdAt:row.createdAt,views:w.s.at(-1)?.[1],snaps:w.s}};
  }
  return {row,mine:false};
 }
 // 回复卡片带有“回复 @xxx”/“Replying to”之类的上下文文字，或在会话线程里是后续楼层。
 function isReplyCard(article){
  const ctx=article.querySelector('[data-testid="socialContext"]')?.textContent||'';
  if(/replying|回复|回覆/i.test(ctx))return true;
  const text=[...article.querySelectorAll('div')].slice(0,12).map(n=>n.firstElementChild?null:n.textContent).filter(Boolean).join(' ');
  return /^(replying to|回复\s*@|回覆\s*@)/i.test(text.trim());
 }

 // ---------- X 页面自己加载的数据（来自 analytics/hook.js） ----------
 const knownReplies=new Set(),netQueue=[];
 let hiddenLimitAt=0;
 // Interaction counters often have no visible bookmark label. Keep a bounded
 // in-memory snapshot for the displayed cards, not a second analytics store.
 const homeCounts=new Map();
 const isHome=()=>['','/home'].includes(location.pathname.replace(/\/$/,''));
 // Only a visible, first-level card can qualify a post. The network hook
 // also sees prefetched results and quoted posts; it cannot qualify one.
 const isFeed=()=>isHome()||/^\/(?:search\/?$|explore(?:\/|$))/.test(location.pathname);
 const hotInputs=new Map(),hotFields=['likes','reposts','replies','bookmarks'];
 function mergeHot(a,b,me){
  // A late definitive reply/repost flag revokes an earlier DOM-only match.
  if(a===null||b===null)return null;
  if(!me||a?.owner!==me)a=undefined;
  if(!me||b?.owner!==me)b=undefined;
  if(!a||!b)return b||a;
  if(a.at>b.at)[a,b]=[b,a];
  const out={...b,text:b.text||a.text};
  for(const k of hotFields)out[k]=b[k]??a[k]??null;
  return out;
 }
 function observeHot(row,me,now,at,fromNet,createdAt=row.createdAt){
  if(!isFeed()||row.author===me||now-createdAt>A.DAY||createdAt>now)return;
  const id=row.id,w=watch[id],pair=hotInputs.get(id)||{};
  if(fromNet){
   if(pair.net?.at>at)return;
   const {author,views,text,likes,reposts,replies,bookmarks,isReply,isRepost}=row;
   pair.net={at,author,views,text,likes,reposts,replies,bookmarks,isReply,isRepost};
  }else{
   const signature=JSON.stringify(row);
   pair.visibleAt=now;
   if(pair.card?.signature!==signature)pair.card={...row,signature,at};
  }
  hotInputs.delete(id);hotInputs.set(id,pair);
  if(hotInputs.size>400)hotInputs.delete(hotInputs.keys().next().value);
  if(!w||w.a!==row.author||w.c!==createdAt||w.hot===null||posts[id])return;
  const net=pair.net?.author===w.a?pair.net:null,card=pair.card;
  if(net?.isReply||net?.isRepost){
   if(w.hot){w.hot=null;scheduleSave(id,true);}
   return;
  }
  if(!card||card.author!==w.a||now-pair.visibleAt>40*A.MIN)return;
  const fresh=net&&now-net.at<=40*A.MIN?net:null;
  const precise=fresh?.views!=null&&(card.views==null||card.viewSource==='rounded'||fresh.views>=card.views);
  const views=precise?fresh.views:card.views;
  if(!Number.isSafeInteger(views)||views<500)return;
  const stamp=Math.max(card.views==null?0:card.at,fresh?.at||0);
  const hot={at:stamp,owner:me,text:fresh?.text||card.text,views};
  for(const k of hotFields)hot[k]=precise?fresh[k]??card[k]:card[k]??fresh?.[k]??null;
  const next=mergeHot(w.hot,hot,me);
  if(JSON.stringify(next)!==JSON.stringify(w.hot)){w.hot=next;scheduleSave(id,true);}
 }
 // X renders a buffer outside the viewport. Watch it enter without running
 // another sweep, touching the exposure series, or requesting a sync.
 const hotViewport=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
  if(retired||document.hidden||!knownMe||selfHandle()!==knownMe)return;
  for(const {target,isIntersecting} of entries)if(isIntersecting){
   hotViewport.unobserve(target);
   const row=A.readCard(target);
   if(row)visibleHot(target,row,knownMe);
  }
 }):null;
 function visibleHot(article,row,me){
  const now=Date.now();
  if(!isFeed()||row.author===me||row.isRepost||now-row.createdAt>A.DAY||!article.isConnected||!article.closest('main,[role="main"]')||
     article.parentElement?.closest('article')||article.closest('aside,[role="dialog"],[data-testid="quoteTweet"],[data-testid="placementTracking"]')||
     article.querySelector('[data-testid="placementTracking"],[data-testid="promotedIndicator"],[data-testid="promotedTweet"]')||
     article.checkVisibility?.({visibilityProperty:true})===false)return;
  const r=article.getBoundingClientRect();
  if((r.width||r.height)&&(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth)){
   hotViewport?.observe(article);return;
  }
  const thread=globalThis.XAssistantDOM?.threadIdentity?.(row.id);
  if(thread&&(thread.author!==row.author||thread.parent||thread.root!==row.id))return;
  if(isReplyCard(article))return;
  for(const n of article.querySelectorAll('span,div[dir],[data-testid="socialContext"]')){
   if(n.closest('[data-testid="tweetText"],[data-testid="User-Name"],[data-testid="quoteTweet"],div[role="link"]'))continue;
   if(/^(?:Ad|Promoted|Sponsored|广告|廣告|推广|推廣|プロモーション)$|^(?:Replying to\b|回复\s*@|回覆\s*@)/i.test(n.textContent.trim()))return;
  }
  observeHot(row,me,now,now,false);
 }
 const HANDLE=/^[a-z0-9_]{1,15}$/,ID=/^\d{5,20}$/;
 const safeInt=v=>v===null||Number.isSafeInteger(v)&&v>=0;
 function validTweet(t){
  return t&&typeof t==='object'&&ID.test(t.id)&&HANDLE.test(t.author)&&(t.createdAt===null||Number.isSafeInteger(t.createdAt))&&
   ['views','likes','replies','reposts','quotes','bookmarks'].every(k=>safeInt(t[k]))&&typeof t.isReply==='boolean'&&typeof t.isRepost==='boolean'&&
   (t.kind==='post'||t.kind==='article')&&typeof t.text==='string'&&t.text.length<=200&&Number.isSafeInteger(t.len)&&typeof t.media==='boolean';
 }
 window.addEventListener('message',e=>{
  if(e.source!==window||e.origin!==location.origin||retired)return;
  const m=e.data;
  if(!m||m.type!=='DS_ANALYTICS_NET_V1'||typeof m.op!=='string'||m.op.length>80)return;
  if(m.limited===true){
   if(document.hidden&&Number.isSafeInteger(m.at)&&m.at<=Date.now()&&m.at>Date.now()-A.MIN)hiddenLimitAt=m.at;
   return;
  }
  if(netQueue.length<60)netQueue.push(m.at===undefined&&!m.account?{...m,at:Date.now()}:m);
  if(!document.hidden)queue(true);
 });
 // 告诉页面里的拦截脚本：接收方已就绪，把之前（页面刚加载时）抄到的数据补发过来
 try{window.postMessage({type:'DS_ANALYTICS_READY_V1'},location.origin);}catch{}
 function drainNet(me,only='',profile=null){
  const now=Date.now();let count=0;
  while(netQueue.length){
   const m=netQueue.shift();
   if(profile&&!/^(?:UserOriginalsTimeline|UserTweets)$/i.test(m.op))continue;
   if((profile||only==='content')&&m.at<now-A.MIN)continue;
   // 内容分析响应可能来自切号前的缓存。外层身份冲突时整批丢弃；
   // 旧格式没有外层身份时，也只接受与当前登录账号相符的逐帖作者。
   const content=/^contentPageQuery$/i.test(m.op)||m.contentOwner!==undefined;
   if(only==='content'&&!content)continue;
   if(content&&(!me||me!==knownMe||me!==loadedMe||me!==selfHandle()||
      m.contentOwner!==undefined&&m.contentOwner!==me))continue;
   if((!only||only==='content'||only==='profile')&&Array.isArray(m.tweets)&&
      Number.isSafeInteger(m.at)&&m.at<=now&&m.at>=now-40*A.MIN){
    let seen=0,mine=0;
    for(const t of m.tweets.slice(0,400)){
     if(!validTweet(t))continue;seen++;
     const createdAt=A.postTime(t.id)??t.createdAt;
     if(createdAt>m.at)continue;
     if((only||content)&&(t.author!==me||t.isRepost))continue;
     if(!only&&!content&&t.viewSource!=='organic'&&m.at>=(homeCounts.get(t.id)?.at??0)){
      const {author,views,likes,reposts,replies,bookmarks}=t;
      homeCounts.delete(t.id);
      homeCounts.set(t.id,{at:m.at,author,views,likes,reposts,replies,bookmarks});
      if(homeCounts.size>400)homeCounts.delete(homeCounts.keys().next().value);
     }
     // 回复标记独立于曝光。先撤掉旧版误收的主帖，再判断能否计入本批读数。
     if(t.author===me&&t.isReply){
      if(profile){profile.seen.delete(t.id);profile.precise.delete(t.id);profile.old.delete(t.id);}
      if(!knownReplies.has(t.id)||posts[t.id]){knownReplies.add(t.id);delete posts[t.id];scheduleSave(t.id);}
      continue;
     }
     if(t.author===me&&knownReplies.has(t.id))continue;
     if(profile&&!trackProfile(profile,t.id,createdAt,now))continue;
     if((only||content)&&!Number.isFinite(t.views))continue;
     if(t.author===me&&!t.isRepost){
      const before=posts[t.id],next=A.mergePost(before,{...t,snaps:undefined,createdAt,src:'net'},m.at);
      // A replay, stale response or regressed counter cannot complete a
      // hidden poll. A new, independent response with no increase is valid.
      if(only){
       const last=next.snaps.at(-1);
       if(!last||last[0]!==m.at||last[1]!==t.views||last[2]!==(t.viewSource==='organic'?'organic':'public')||
          before?.snaps?.at(-1)?.[0]>=m.at)continue;
      }
      if(profile)profile.precise.add(t.id);
      posts[t.id]=next;mine++;scheduleSave(t.id);
     }else if(!t.isRepost&&Number.isFinite(t.views)&&Number.isFinite(createdAt)){
      const w=watch[t.id]||{c:createdAt,s:[]};w.a=t.author;w.x=t.text.slice(0,80);
      w.s=A.addSnap(w.s,m.at,t.views,t.viewSource==='organic'?'organic':'public');watch[t.id]=w;scheduleSave(t.id,true);
     }
     if(!only&&!content&&Number.isFinite(createdAt)&&(t.viewSource!=='organic'||t.isReply||t.isRepost)){
      observeHot(t,me,now,m.at,true,createdAt);
     }
    }
    count+=mine;
    if(seen)log('net',{op:m.op,seen,mine,me:!!me});
   }
   if((!only||only==='overview')&&m.account&&typeof m.account==='object'){
    if(handleAccount(m.op,m.account,m.at))count++;
   }
   if(!only&&Array.isArray(m.leaves))handleLeaves(m.op,m.leaves.filter(l=>Array.isArray(l)&&typeof l[0]==='string'&&l[0].length<300&&Number.isFinite(l[1])).slice(0,500));
  }
  return count;
 }
 // 所有对 ledger 的写入排成一队：每次都重新读最新值再改，避免两处同时写时互相覆盖（7.0 首版的日线丢失就是这个原因）。
 let ledgerChain=Promise.resolve();
 function updateLedger(fn){
  ledgerChain=ledgerChain.then(()=>locked(async()=>{
   const r=await RT.storage.get([A.KEYS.ledger,A.KEYS.me]);
   if(retired||knownMe&&knownMe!==r[A.KEYS.me])return;
   const led=r[A.KEYS.ledger]||{};
   if(await fn(led)===false)return;
   ledger=led;
   await RT.storage.set({[A.KEYS.ledger]:led});
  })).catch(e=>{storeError=true;if(RT.isInvalid(e))retire();});
  return ledgerChain;
 }
 // 账号分析概览：每日认证/总曝光、认证粉丝数。合并进 ledger.daily（按 UTC 日），新数据覆盖旧数据。
 const okInt=v=>Number.isSafeInteger(v)&&v>=0;
 let lastOverviewAt=0,overviewWait=null;
 // Only the worker's own overview tab waits for a second, historical
 // response. Polling must never manufacture a second live observation.
 const HISTORY_GRACE_MS=1600,RANGE_GRACE_MS=5000;
 let overviewRange=null;
 // Match a single English preset in the native overview controls, not a
 // text fragment elsewhere in X. Background tabs need not have a layout box.
 function overviewPreset(){
  const mains=document.querySelectorAll('main');
  if(mains.length!==1||document.querySelector('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]'))return null;
  const main=mains[0];
  if(main.querySelector('article,[role="article"],[data-testid="tweet"],[data-testid="tweetText"]'))return null;
  const controls=[...main.querySelectorAll('button,[role="button"],[role="combobox"],[role="switch"]')];
  const names=controls.map(b=>(b.getAttribute('aria-label')||b.textContent||'').trim().replace(/\s+/g,' '));
  const group=['Select date range','7D','2W','4W','3M','1Y'],start=names.indexOf(group[0]);
  if(start<0||names.lastIndexOf(group[0])!==start||names.lastIndexOf('3M')!==start+4||
     group.some((name,i)=>names[start+i]!==name||names.indexOf(name)!==start+i))return null;
  let i=start+group.length;
  if(names[i]==='Download CSV')i++;
  if(names[i]!=='Impressions'||controls[i].getAttribute('role')!=='combobox')return null;
  i+=names[i+1]==='Select secondary metric'?2:1;
  if(names[i]!=='Daily'||controls[i].getAttribute('role')!=='combobox')return null;
  const selected='[aria-pressed="true"],[aria-checked="true"],[aria-selected="true"],[aria-current="true"],[data-state="active"],[data-state="on"]';
  const target=controls[start+4];
  if(controls.some((el,n)=>names[n]==='Verified only'&&el.matches(selected)))return null;
  if(!(target instanceof HTMLElement)||!target.matches('button:not([role]),:is(button,div,span)[role="button"]')||
     (target.textContent.trim()&&target.textContent.trim()!=='3M')||target.matches(selected)||
     target.closest('a,label,form,aside,nav,[role="link"],[role="menu"],[contenteditable="true"],[href],[download]')||
     target.matches(':disabled,[disabled],[form],[formaction],[type="submit"],[type="reset"],[aria-haspopup],[onclick]')||
     target.parentElement.closest('button,[role="button"]')||
     target.querySelector('a,button,input,select,textarea,[role="button"],[role="link"],[download]'))return null;
  for(const el of controls.slice(start,i+1)){
   if(el.closest('[hidden],[inert],[aria-hidden="true"]')||el.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===false)return null;
  }
  return target.closest('[aria-disabled="true"]')?null:target;
 }
 // 3M normally provides about 84 closed days. Use the same sufficiency
 // threshold as the dashboard; old archive entries outside 90d don't count.
 function needsRange(led,now){
  const since=Math.floor(now/A.DAY)*A.DAY-90*A.DAY;
  return A.verifiedHistory(led,now).records.filter(row=>row.date>=since).length<80;
 }
 async function rangeStep(me){
  const now=Date.now(),day=Math.floor(now/A.DAY);
  overviewRange??={me,day,after:now+HISTORY_GRACE_MS,tried:false,until:0};
  const r=overviewRange;
  if(r.me!==me||r.day!==day||!needsRange(ledger,now))return {};
  if(now<r.after)return {holding:true};
  if(r.tried)return {holding:now<r.until};
  // Recheck everything after the final await: no queued click, timer or
  // observer may act once the account changes or someone takes the tab.
  const current=await RT.storage.get([AUTO,A.KEYS.me,A.KEYS.ledger]);
  if(!autoEnabled||retired||current[AUTO]===false)return {status:'disabled'};
  if(me!==selfHandle()||me!==knownMe||me!==loadedMe||current[A.KEYS.me]!==me)return {status:'account'};
  if(!document.hidden||document.hasFocus()||window.top!==window||!onOverview())return {status:'taken'};
  if(hiddenLimitAt>Date.now()-A.MIN||limited())return {status:'limited'};
  if(Math.floor(Date.now()/A.DAY)!==day||!needsRange(current[A.KEYS.ledger]||ledger,Date.now()))return {};
  const button=overviewPreset();
  // A loading skeleton with no current reading is not evidence that the
  // preset is absent. Let a subsequent independently authorized poll check.
  if(!button&&!lastOverviewAt)return {};
  r.tried=true;
  if(!button)return {};
  r.until=Date.now()+RANGE_GRACE_MS;
  button.click();
  return {holding:true};
 }
 function overviewReport(me,previous,waitHistory,holding){
  const now=Date.now(),today=Math.floor(now/A.DAY)*A.DAY;
  if(overviewWait&&(overviewWait.me!==me||overviewWait.day!==today||!waitHistory))overviewWait=null;
  if(lastOverviewAt<today||lastOverviewAt>now||lastOverviewAt<now-5*A.MIN){
   overviewWait=null;
   return {status:'waiting'};
  }
  if(!overviewWait&&lastOverviewAt<=previous)return {status:'waiting'};
  if(holding){
   overviewWait??={me,day:today,until:now+HISTORY_GRACE_MS};
   return {status:'waiting',historyPending:true};
  }
  if(waitHistory){
   // During the gap before payment the last period may begin more than
   // 27 days ago. Include the actual prior period if its start is known.
   const schedule=A.payoutSchedule(ledger,now,settings.rewardsStart);
   const prior=schedule.paid[0],start=schedule.current?.start;
   const from=prior&&prior.endMs===start?Math.max(start-A.CYCLE_DAYS*A.DAY,schedule.opened||0):
    today-(2*A.CYCLE_DAYS-1)*A.DAY;
   const days=Math.min(400,(today-from)/A.DAY);
   const closed=new Set(A.verifiedHistory(ledger,now).records.map(row=>row.date));
   for(let i=1;i<=days;i++)if(!closed.has(today-i*A.DAY)){
    overviewWait??={me,day:today,until:now+HISTORY_GRACE_MS};
    if(now<overviewWait.until)return {status:'waiting',historyPending:true};
    overviewWait=null;
    return {status:'ok',historyPending:true};
   }
  }
  overviewWait=null;
  return {status:'ok'};
 }
 function handleAccount(op,a,at){
  const now=Date.now();
  if(!/^accountOverview/i.test(op)||!okInt(at)||at>now||at<now-5*A.MIN)return false;
  const day=Math.floor(at/A.DAY)*A.DAY;
  const validDay=r=>Array.isArray(r)&&okInt(r[0])&&r[0]<=day&&r[0]%A.DAY===0&&okInt(r[1]);
  const daily=(Array.isArray(a.daily)?a.daily:[]).filter(r=>validDay(r)&&okInt(r[2])&&r[1]<=r[2]).slice(-400);
  const partial=(Array.isArray(a.partial)?a.partial:[]).filter(validDay).slice(-3);
  if(!daily.length&&!partial.length&&!okInt(a.verifiedFollowers)&&!okInt(a.followers))return false;
  let total=0;
  updateLedger(led=>{
   // Only this response's own UTC-day total is a sample. Never timestamp a
   // cached aggregate, follower-only response, or replay as a fresh reading.
   const previous=led.accountSnaps?.at?.(-1);
   const views=daily.find(r=>r[0]===day)?.[2]??partial.find(r=>r[0]===day)?.[1];
   let outdated=at<=(previous?.[0]||0);
   if(!outdated&&okInt(views)){
    const samples=A.addAccountSnap(led.accountSnaps,at,views);
    outdated=samples.at(-1)?.[0]!==at;
    if(!outdated){led.accountSnaps=samples;lastOverviewAt=at;}
   }
   const regressed=okInt(views)&&led.accountSnaps?.some(([t,n])=>t>=day&&n>views);
   const map={...(led.daily||{})};
   // The last reading *before* midnight is not yesterday's closing total.
   const observed=led.dailyAt??={};
   for(const [t,v,all] of daily){
    // A slower response may carry 27 closed days after a live count
    // already arrived. Compare each closed day to its own observation.
    if(observed[t]>=at||t===day&&(outdated||regressed))continue;
    map[t]=[v,all];
    observed[t]=at;
   }
   const keys=Object.keys(map).map(Number).sort((x,y)=>x-y);
   for(const k of keys.slice(0,Math.max(0,keys.length-400)))delete map[k];
   // Keep each retained UTC day's actual sample time. Aging a partial
   // reading must never turn it into a confirmed end-of-day measurement.
   for(const t of Object.keys(observed))if(!Object.hasOwn(map,t))delete observed[t];
   led.daily=map;
   const part={...(led.dailyPartial||{})};
   if(!outdated)for(const [t,all] of partial)if(!map[t]&&!(t===day&&regressed))part[t]=all;
   for(const t of Object.keys(part))if(map[t]||Number(t)<Date.now()-4*A.DAY)delete part[t];
   led.dailyPartial=part;
   if(at>=(led.account?.t||0)&&(okInt(a.verifiedFollowers)||okInt(a.followers)))led.account={t:at,verifiedFollowers:okInt(a.verifiedFollowers)?a.verifiedFollowers:led.account?.verifiedFollowers??null,followers:okInt(a.followers)?a.followers:led.account?.followers??null};
   total=Object.keys(map).length;
  }).then(()=>log('account',{op,days:daily.length,from:daily[0]?.[0]??null,to:daily[daily.length-1]?.[0]??null,total,vf:okInt(a.verifiedFollowers)?a.verifiedFollowers:null}));
  return true;
 }
 // 只读取本人主动查看的 X 账号概览主图，不切换筛选、不触发请求。
 // Pay period 的提示框显示首尾两天（含）；仅保存已结束的完整双周右边界。
 const onOverview=()=>location.origin==='https://x.com'&&/^\/i\/account_analytics\/?$/.test(location.pathname);
 function readPayPeriod(){
  if(!onOverview()||document.hidden||!knownMe||selfHandle()!==knownMe)return;
  const main=document.querySelector('main');
  if(!main||main.querySelector('article, [data-testid="tweet"]'))return;
  const boxes=main.querySelectorAll('button[role="combobox"]');
  if(boxes[0]?.textContent.trim()!=='Impressions'||boxes[2]?.textContent.trim()!=='Pay period')return;
  const chart=main.querySelector('[role="application"]')?.closest('.recharts-wrapper');
  const tip=chart?.querySelector('.recharts-tooltip-wrapper');
  if(!tip||tip.closest('[hidden],[inert],[role="dialog"]')||tip.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===false)return;
  const m=tip.innerText?.normalize('NFKC').trim().match(/^(.{1,24}?)\s+[–—-]\s+(.{1,24}?)\s+Impressions\s+([\d,]+)$/);
  if(!m||A.parseCount(m[3])===null)return;
  const parse=s=>A.parseDateText(s.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/,'$1年$2月$3日'));
  const start=parse(m[1]),through=parse(m[2]);
  if(!start||!through||start<0||through-start!==13*A.DAY)return;
  const end=through+A.DAY;
  if(end>Date.now()||ledger.payPeriodEnd===end)return;
  return updateLedger(led=>{
   if(!onOverview()||document.hidden||selfHandle()!==knownMe)return false;
   const old=led.payPeriodEnd;
   if(Number.isSafeInteger(old)&&old%A.DAY===0&&old<=Date.now()&&old>=end)return false;
   led.payPeriodEnd=end;
  });
 }
 // 「原创内容奖励」页：累计收益、下次发放日、每笔到账。X 这页用二进制格式下发，直接读页面文字更稳。
 // X 实际地址带一段 /jf/：/i/jf/creators/original_content_rewards（2026-12 实测）
 const REWARDS_PATH=/^\/i\/(?:jf\/)?creators\/original_content_rewards/i;
 const ENROLLMENT_PATH=/^\/i\/(?:jf\/)?creators\/original_content_rewards\/?$/i;
 // Never infer enrollment from the oldest visible payment, a generic
 // "Joined" field, Stripe onboarding or a schedule. Only a program-specific
 // label and a full date on its own line or the immediately following line.
 const ENROLLMENT_LABEL=/^(?:原创(?:收益|内容奖励(?:计划)?)开通日期|加入原创内容奖励计划日期|原創(?:收益|內容獎勵(?:計[畫劃])?)開通日期|加入原創內容獎勵計[畫劃]日期|(?:Original Content Rewards|Creator Revenue Sharing) (?:enroll?ment|start) date)\s*:?\s*(.*)$/i;
 function enrollmentDate(text,today){
  const lines=text.normalize('NFKC').split(/\n+/).map(s=>s.trim().replace(/\s+/g,' ')).filter(Boolean);
  const dates=new Set();
  for(let i=0;i<lines.length;i++){
   const label=lines[i].match(ENROLLMENT_LABEL);
   if(!label)continue;
   const date=A.parseDateText(label[1]||lines[i+1]);
   if(date>0&&date<=today)dates.add(date);
  }
  // Missing (undefined) preserves a previous observation; a contradiction
  // (null) invalidates it, including when a later partial load omits a label.
  return dates.size>1?null:dates.values().next().value;
 }
 let rewardsSig='',rewardsReady=false;
 async function readRewardsPage(){
  if(!REWARDS_PATH.test(location.pathname)||!knownMe||selfHandle()!==knownMe)return false;
  const main=document.querySelector('main'),text=(main||document.body)?.innerText||'';
  const r=A.parseRewardsText(text)??{payouts:[],total:null,next:null};
  const now=Date.now(),today=Math.floor(now/A.DAY)*A.DAY;
  const enrolledAt=ENROLLMENT_PATH.test(location.pathname)&&main&&!main.querySelector('article')?
   enrollmentDate(text,today):undefined;
  const paid=r.payouts.filter(p=>p.date>0&&p.date<=today);
  const next=r.next>=today?r.next:null;
  const hasPaymentData=paid.length>0||next!==null||r.total>0;
  if(!hasPaymentData&&enrolledAt===undefined)return false;
  const sig=JSON.stringify([knownMe,today,r,{enrolledAt}]);
  if(sig===rewardsSig)return rewardsReady;
  let written=false,complete=false;
  await updateLedger(led=>{
   if(selfHandle()!==knownMe||!REWARDS_PATH.test(location.pathname))return false;
   const old=led.rewards||{},rows=Array.isArray(led.payouts)?led.payouts:[];
   if(old.t>now)return false;
   const fromX=p=>p?.src==='x'&&Number.isSafeInteger(p.paidAt);
   const rewards={...old};
   if(enrolledAt!==undefined){
    if(!ENROLLMENT_PATH.test(location.pathname))return false;
    rewards.enrolledAt=Object.hasOwn(old,'enrolledAt')&&old.enrolledAt!==enrolledAt?null:enrolledAt;
   }
   if(rewards.enrolledAt&&(paid.some(p=>p.date<rewards.enrolledAt)||
      rows.some(p=>fromX(p)&&p.paidAt>0&&p.paidAt<rewards.enrolledAt)))rewards.enrolledAt=null;
   if(!hasPaymentData){
    // A date alone is useful but cannot complete or invalidate a payment sync.
    led.rewards=rewards;written=true;return;
   }
   const map=new Map(rows.filter(fromX).map(p=>[p.paidAt,p]));
   for(const {date,amount} of paid)map.set(date,{src:'x',paidAt:date,endMs:date,amount});
   led.payouts=[...rows.filter(p=>!fromX(p)),...map.values()];
   const latest=A.payoutSchedule(led,now).last;
   const seenLast=paid.some(p=>p.date===latest);
   // A first payout needs an explicit zero AND next date in this very read.
   // Even a legacy payment or a previously positive total rules it out.
   const hasPayment=r.payouts.length>0||led.payouts.some(p=>p?.src==='x')||old.lastPaidAt>0;
   const firstPending=next!==null&&r.total===0&&!hasPayment&&!(old.total>0);
   complete=firstPending||next!==null&&seenLast&&latest<next;
   if(hasPayment)delete rewards.firstPending;
   else rewards.firstPending=firstPending;
   // Partially loaded fields cannot establish a pair across different reads.
   if(next!==null&&(latest===null||next>latest)){
    if(complete||next!==old.next)rewards.lastPaidAt=complete?latest:null;
    rewards.next=next;
   }
   if(r.total!==null&&!(r.total===0&&old.total>0))rewards.total=r.total;
   if(complete)rewards.t=now;
   led.rewards=rewards;
   written=true;
  });
  if(!written||storeError)return false;
  rewardsSig=sig;rewardsReady=complete;
  if(hasPaymentData)log('rewards',{payouts:paid.length,total:r.total!==null,next:next!==null,complete});
  return complete;
 }
 async function handleLeaves(op,leaves){
  const found=A.pickCreatorMetrics(leaves);
  // 诊断：只记接口名和可能相关的字段路径，方便以后按真实格式调整
  const paths=[...new Set(leaves.map(l=>l[0]).filter(p=>/impression|follower|verified|payout|earning|revenue|amount|views?/.test(p)))].slice(0,40);
  log('creatorNet',{op,found:Object.keys(found),paths});
  if(!found.impr90&&!found.followers)return;
  const now=Date.now();
  await updateLedger(led=>{
   const hist=Array.isArray(led.history)?led.history:[],last=hist[hist.length-1];
   const next={t:now,impr90:found.impr90?.value??last?.impr90??null,followers:found.followers?.value??last?.followers??null,
    ...(found.total?{total:found.total.value}:{}),src:'net'};
   if(last&&last.impr90===next.impr90&&last.followers===next.followers&&now-last.t<6*A.HOUR)return false;
   led.history=[...hist,next].slice(-120);
  });
 }

 // ---------- 流速徽标 ----------
 const BADGE='data-ds-velocity',VIEWS='data-ds-views';
 function clearBadges(){hideSpeed();document.querySelectorAll('['+BADGE+'],['+VIEWS+']').forEach(n=>n.remove());}
 const badgeLevelNames=['平稳','起步','上升','爆发'];
 const PLUS='button[data-sacred-copy-post][data-ds-placement="header"]';
 const GROK='[data-testid*="grok" i],[aria-label*="grok" i],[title*="grok" i]';
 const USER='[data-testid="User-Name"]';
 const EXCLUDE='[data-testid="quoteTweet"],[data-testid="card.wrapper"],[data-testid="tweetText"],[role="group"],[hidden],[inert],[aria-hidden="true"]';
 // Restore only the missing public count. This is deliberately NOT an
 // /analytics link: our read-only label must never become a new observation.
 const IGNORE_FOOTER='[data-testid="quoteTweet"],[data-testid="card.wrapper"],[data-testid="tweetText"],div[role="link"],[hidden],[inert],[aria-hidden="true"]';
 const sampleClock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
 function footerSlot(article,id){
  if(article.parentElement?.closest('article'))return;
  const own=n=>n.closest('article')===article&&!n.closest(IGNORE_FOOTER);
  const [like,other]=[...article.querySelectorAll('[data-testid="like"],[data-testid="unlike"]')].filter(own);
  const group=like?.closest('[role="group"]');
  if(!group||like===group||other||!article.contains(group)||group.closest('a,button,[role="button"]'))return;
  const peer=[...group.querySelectorAll('[data-testid="reply"],[data-testid="retweet"],[data-testid="unretweet"]')].find(own);
  if(!peer)return;
  let after=like;
  while(after.parentElement!==group&&!after.parentElement.contains(peer))after=after.parentElement;
  if(after.parentElement.closest('button,[role="button"],a'))return;
  let icon;
  for(const n of article.querySelectorAll('a[href*="/analytics"],[data-testid="viewCount"],[data-testid="views"],[data-testid="analytics"]')){
   if(!own(n)||n.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===false)continue;
   if(n.matches('a')&&(n.origin!==location.origin||n.pathname.match(/^\/\w+\/status\/(\d+)\/analytics\/?$/)?.[1]!==id))continue;
   if(/\d/.test(n.innerText??n.textContent))return;  // X restored its own count.
   // Keep our number outside both the native hit area and the outermost
   // analytics wrapper so that it will not suppress itself on the next pass.
   if(!icon&&group.contains(n)&&n.querySelector('svg'))icon=n.closest('a,button,[role="button"]')||n;
  }
  return {group,after,icon};
 }
 // Some X variants keep views only in the action summary's accessible name.
 // Do not use the first arbitrary number (usually the reply count).
 function labelViews(group){
  const label=(group.getAttribute('aria-label')||'').normalize('NFKC');
  const match=label.match(/(?:^|[^\d.])(\d[\d,]*(?:\.\d+)?\s*[kmbw万萬亿億]?\+?)\s*(?:views?\b|impressions?\b|(?:次|回)?\s*(?:查看|浏览|瀏覽|观看|觀看|展示|表示|インプレッション))/i);
  if(!match)return;
  const views=A.parseCount(match[1]);
  if(views!=null)return {views,rounded:/[kmbw万萬亿億+]/i.test(match[1])};
 }
 function publicCount(row,group){
  const now=Date.now(),net=homeCounts.get(row.id),mine=posts[row.id],other=watch[row.id];
  const fresh=(at,n)=>at>=Math.max(row.createdAt,now-40*A.MIN)&&at<=now&&okInt(n);
  let latest=net?.author===row.author&&fresh(net.at,net.views)?net:null;
  const series=mine?.account===row.author?mine.snaps:other?.a===row.author?other.s:null;
  const sample=series?.findLast?.(s=>(s?.[2]==='public'||s?.[2]==='page')&&fresh(s[0],s[1]));
  if(sample&&(!latest||sample[0]>latest.at))latest={at:sample[0],views:sample[1]};
  const visible=okInt(row.views)?{views:row.views,rounded:row.viewSource==='rounded'}:labelViews(group);
  if(visible&&!visible.rounded&&(!latest||visible.views>latest.views))return visible;
  return latest||visible;
 }
 function paintViews(article,row){
  const [old,...extra]=[...article.querySelectorAll('['+VIEWS+']')].filter(n=>n.closest('article')===article);
  for(const n of extra)n.remove();
  const slot=row&&footerSlot(article,row.id);
  if(!slot){old?.remove();return;}
  const {group,after,icon}=slot,count=publicCount(row,group);
  const mark=old||document.createElement('span');
  if(!old?.lastElementChild){
   mark.setAttribute('role','img');
   const ns='http://www.w3.org/2000/svg',chart=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
   chart.setAttribute('viewBox','0 0 24 24');chart.setAttribute('aria-hidden','true');
   path.setAttribute('d','M4.5 11V20M9.5 4V20M14.5 7V20M19.5 13V20');
   chart.append(path);mark.replaceChildren(chart,document.createElement('span'));
  }
  const compact=(group.clientWidth||innerWidth)<330;
  const label=count?'展示量 '+(count.rounded?'约 ':'')+count.views.toLocaleString('en-US')+' · X '+
   (count.at?sampleClock.format(count.at)+' 采样':'页面读数'):'展示量 · X 暂未提供公开读数';
  const text=count?(count.rounded?'≈':'')+(compact?A.fmtShort(count.views):A.fmtCount(count.views)):'—';
  if(mark.getAttribute(VIEWS)!==row.id)mark.setAttribute(VIEWS,row.id);
  if(mark.title!==label){mark.title=label;mark.setAttribute('aria-label',label);}
  if(mark.lastElementChild.textContent!==text)mark.lastElementChild.textContent=text;
  mark.toggleAttribute('data-compact',compact);
  mark.toggleAttribute('data-icon-only',!!icon);
  mark.toggleAttribute('data-grow',!icon&&Number(getComputedStyle(after).flexGrow)>0);
  // Keep the native controls and their hit areas intact, including icon-only links.
  const anchor=icon||after;
  if(anchor.nextElementSibling!==mark)anchor.after(mark);
 }
 // Header actions may be wrapped separately or share a single flex row.
 // Never split the copy/More pair, enter a native link, or move an X node.
 function headerSlot(article){
  const own=n=>n.closest('article')===article&&!n.closest(EXCLUDE);
  const first=selector=>[...article.querySelectorAll(selector)].find(own);
  const plus=first(PLUS),more=first('[data-testid="caret"]');
  const grok=[...article.querySelectorAll(GROK)].find(n=>own(n)&&!n.closest(USER)&&
   (n.closest('button,[role="button"],a')||n.matches('[data-testid*="grok" i]')));
  for(const candidate of [grok,plus,more]){
   if(!candidate||getComputedStyle(candidate).display==='none'||getComputedStyle(candidate).visibility==='hidden')continue;
   let fallback;
   for(let at=candidate,i=0;i<8&&at?.parentElement&&at.parentElement!==article;i++,at=at.parentElement){
    const row=at.parentElement;
    if(row.closest('button,a,[role="button"],[role="link"],'+USER))continue;
    const style=getComputedStyle(row);
    if(!style.display.includes('flex')||style.flexDirection!=='row')continue;
    const peers=[...row.children].filter(n=>!n.matches('[data-ds-velocity],[hidden]'));
    if(peers.length<2)continue;
    if(candidate===grok)return at;
    const prev=peers[peers.indexOf(at)-1];
    // X sometimes renders an icon-only Grok button with no accessible name.
    if(prev&&!prev.matches(USER)&&!prev.querySelector(USER+',time')&&
       !prev.matches('a,[role="link"]')&&!prev.matches('[data-testid$="follow" i]')&&
       (prev.matches('button,[role="button"]')||prev.querySelector('button,[role="button"]'))&&
       !prev.textContent.trim())return prev;
    fallback??=at;
    if(row.querySelector(USER+',time'))break;
   }
   if(fallback)return fallback;
  }
  // Some feeds omit all named actions. Only use a distinct, non-link
  // sibling in the same horizontal header, never the body or footer.
  const name=first(USER),row=name?.parentElement;
  if(!row||row===article||row.closest('a,button,[role="button"],[role="link"]')||!name.querySelector('time'))return;
  const style=getComputedStyle(row);
  if(style.display.includes('flex')&&style.flexDirection==='row'){
   const next=[...row.children].filter(el=>!el.matches('[data-ds-velocity],[hidden]'));
   const action='button,[role="button"]';
   if(next.length===2&&next[0]===name&&!next[1].matches(EXCLUDE)&&!next[1].querySelector(EXCLUDE)&&
      (next[1].matches(action)||next[1].querySelector(action)))return next[1];
  }
 }
 function placeBadge(article,badge,before){
  const moved=badge.parentElement!==before.parentElement||badge.nextElementSibling!==before;
  if(moved)before.before(badge);
  let row=before.parentElement;
  while(row.parentElement&&row!==article&&!row.querySelector(USER+',time'))row=row.parentElement;
  const width=row.clientWidth;
  const layout=[width,badge.textContent,before.parentElement.childElementCount].join(':');
  if(!moved&&badge.dataset.layout===layout)return;
  badge.dataset.layout=layout;
  // Keep the numeric reading visible. Give up the icon first on narrow rows.
  badge.toggleAttribute('data-compact',width>0&&width<294);
  // X extends the last native button's hit area ~8px beyond the header.
  // This also happens when there is ample space between the name and tools.
  if(width&&row.scrollWidth>width+12)badge.setAttribute('data-compact','');
 }

 function cardMetrics({row,post},now){
  const cached=homeCounts.get(row.id);
  const net=cached?.author===row.author&&now-cached.at<=40*A.MIN?cached:null;
  const last=post?.snaps?.at(-1);
  const recent=last&&last[0]<=now&&now-last[0]<=40*A.MIN&&last[2]!=='organic'?last[1]:null;
  const visible=row.viewSource==='rounded'?null:row.views;
  const precise=[visible,net?.views,last?.[2]==='rounded'?null:recent].filter(Number.isFinite);
  const views=precise.length?Math.max(...precise):row.views??recent;
  const metrics={createdAt:row.createdAt,views,source:precise.length?'public':'rounded'};
  for(const key of ['likes','reposts','replies','bookmarks'])metrics[key]=net?.[key]??row[key]??post?.[key];
  return metrics;
 }

 // One out-of-flow card for the entire timeline. Keep the X article, its link
 // targets and the stored readings untouched; virtualized rows may be reused.
 const badgeReadings=new WeakMap();
 let tip=null,tipBadge=null,tipTimer=0,tipPinned=false,tipEvents=null,tipSignature='';
 const tipId='dengshen-speed-detail';
 function speedPart(parent,tag,cls,text){
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(text!==undefined)n.textContent=text;
  parent.append(n);
  return n;
 }
 function drawSpeed(data){
  const {metrics,at,v,measured,label,level}=data;
  const d=A.speedInsight(metrics,at);
  const key=JSON.stringify([metrics,d?.hours.toFixed(2),label,level,v?.basis,v?.end,measured?.end,measured?.delta]);
  if(key===tipSignature)return;
  tipSignature=key;
  tip.dataset.level=String(level);
  tip.replaceChildren();
  const head=speedPart(tip,'div','ds-sp-head');
  speedPart(head,'span','ds-sp-icon').append(A.velocityIcon(level,25));
  const summary=speedPart(head,'div','ds-sp-summary');
  speedPart(summary,'strong','',label.replace(/^均 /,''));
  const tiers=v?.basis==='home'?['','刚发芽','起量中','核爆级']:badgeLevelNames;
  speedPart(summary,'span','ds-sp-tier',v?tiers[level]:'暂无读数');
  const live=v?.basis==='exposure';
  const source=metrics.source==='organic'?'自然曝光':'曝光';
  const approx=metrics.source==='rounded'?'≈':'';
  const fmt=n=>n==null?'—':n.toLocaleString('en-US');
  const sub=speedPart(summary,'small','',!d?'等待 X 原帖显示曝光数':
   live?'近 30 分钟实测':v.basis==='average'?'截至采样时的发布均速':'发布均速 · '+['','正在积累曝光','曝光加速中','高流速爆款'][level]);
  if(!d)return;
  if(!live&&d.floor)sub.textContent='新帖 · 按 6 分钟起算';
  const calculation=live?'新增 '+fmt(v.delta)+' 次'+source+' ÷ '+Number(((v.end-v.start)/A.MIN).toFixed(2))+' 分钟 × 60':
   approx+fmt(d.views)+' 次'+source+' ÷ '+Number(d.hours.toFixed(2))+' 小时';
  speedPart(tip,'div','ds-sp-calc',calculation);
  if(!live&&measured)speedPart(tip,'div','ds-sp-note','近 30 分钟实测 · '+A.speedCount(measured.perHour)+'/h');
  else if(live)speedPart(tip,'div','ds-sp-note','累计 '+fmt(d.views)+' 次'+source+' · 发布均速 '+A.homeSpeedText(d.perHour)+'/h');
  else if(v.historical)speedPart(tip,'div','ds-sp-note','历史读数 · '+new Date(v.end).toLocaleString('zh-CN',{hour12:false}));
  const score=speedPart(tip,'div','ds-sp-score');
  const line=speedPart(score,'div','ds-sp-row');
  speedPart(line,'span','','爆款势能'+(d.partial?' · 仅已知项':''));
  speedPart(line,'strong','',d.score+'/100');
  const track=speedPart(score,'div','ds-sp-track');
  speedPart(track,'div','ds-sp-bar').style.width=d.score+'%';
  speedPart(score,'div','ds-sp-signal',d.signal);
  const rate=speedPart(tip,'div','ds-sp-row');
  speedPart(rate,'span','','互动率');
  speedPart(rate,'strong','',d.rate===null?'—':d.rate>0&&d.rate<.0005?'<0.1%':(d.rate*100).toFixed(1)+'%');
  speedPart(tip,'div','ds-sp-counts',fmt(d.likes)+' 赞 + '+fmt(d.reposts)+' 转发 + '+fmt(d.replies)+' 回复');
  speedPart(tip,'div','ds-sp-note','互动量 ÷ '+source+' × 100%');
  speedPart(tip,'div','ds-sp-foot',d.bookmarks===null?'收藏数未公开 · 不计入互动率':fmt(d.bookmarks)+' 次收藏 · 不计入互动率');
  speedPart(tip,'div','ds-sp-source','来源：X 原帖'+(approx?'（曝光为页面缩写）':'')+' · 灯神估算');
 }
 function hideSpeed(){
  clearTimeout(tipTimer);
  tipEvents?.abort();tipEvents=null;
  if(tipBadge){
   tipBadge.setAttribute('aria-expanded','false');
   tipBadge.removeAttribute('aria-describedby');
   tipBadge.title=tipBadge.getAttribute('aria-label')||'';
  }
  tip?.remove();tip=null;tipBadge=null;tipPinned=false;tipSignature='';
 }
 function deferHide(){
  clearTimeout(tipTimer);
  if(!tipPinned)tipTimer=setTimeout(hideSpeed,160);
 }
 function positionSpeed(){
  if(!tipBadge?.isConnected)return hideSpeed();
  const r=tipBadge.getBoundingClientRect(),gap=8,pad=10;
  const w=document.documentElement.clientWidth||innerWidth,h=innerHeight;
  if(r.bottom<0||r.top>h||r.right<0||r.left>w)return hideSpeed();
  const above=r.top-pad-gap,below=h-r.bottom-pad-gap;
  const room=Math.max(above,below);
  tip.style.maxHeight=Math.max(0,room)+'px';
  const x=r.left+(r.width-tip.offsetWidth)/2;
  const y=below>=tip.offsetHeight?r.bottom+gap:r.top-gap-tip.offsetHeight;
  tip.style.left=Math.max(pad,Math.min(w-tip.offsetWidth-pad,x))+'px';
  tip.style.top=Math.max(pad,y)+'px';
 }
 function showSpeed(badge,pin=false){
  const data=badgeReadings.get(badge);
  if(!data||retired||!badge.isConnected)return;
  if(tipBadge!==badge){
   hideSpeed();tipBadge=badge;
   tip=document.createElement('aside');tip.id=tipId;
   tip.setAttribute('role','tooltip');
   tip.addEventListener('mouseenter',()=>clearTimeout(tipTimer));
   tip.addEventListener('mouseleave',deferHide);
   tipEvents=new AbortController();
   const opts={capture:true,signal:tipEvents.signal};
   document.addEventListener('pointerdown',e=>{
    if(!badge.contains(e.target)&&!tip.contains(e.target))hideSpeed();
   },opts);
   document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.stopPropagation();hideSpeed();}
   },opts);
   window.addEventListener('scroll',e=>{if(e.target!==tip)hideSpeed();},opts);
   window.addEventListener('resize',positionSpeed,opts);
   window.addEventListener('blur',hideSpeed,opts);
   document.body.append(tip);
   badge.removeAttribute('title');
   badge.setAttribute('aria-expanded','true');
   badge.setAttribute('aria-describedby',tipId);
  }
  clearTimeout(tipTimer);
  tipPinned=pin||tipPinned;
  drawSpeed(data);
  positionSpeed();
 }
 function bindSpeed(badge){
  badge.setAttribute(BADGE,'');badge.setAttribute('role','button');
  badge.setAttribute('aria-expanded','false');badge.tabIndex=0;
  badge.addEventListener('mouseenter',()=>{if(!tipPinned||tipBadge===badge)showSpeed(badge);});
  badge.addEventListener('mouseleave',deferHide);
  badge.addEventListener('focus',()=>showSpeed(badge));
  badge.addEventListener('blur',()=>{if(tipBadge===badge&&!tipPinned)hideSpeed();});
  const toggle=e=>{
   e.stopPropagation();e.preventDefault();
   if(tipBadge===badge&&tipPinned)hideSpeed();else showSpeed(badge,true);
  };
  badge.addEventListener('click',toggle);
  badge.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')toggle(e);});
 }
 function paintBadge(article,info){
  paintViews(article,info?.row);
  const [old,...duplicates]=[...article.querySelectorAll('['+BADGE+']')].filter(el=>el.closest('article')===article);
  for(const duplicate of duplicates)duplicate.remove();
  if(!info?.row){old?.remove();return;}
  const anchor=headerSlot(article);
  if(!anchor){old?.remove();return;}
  // The original footer analytics link is used only as a data source.
  const now=Date.now(),home=isHome(),post=info.post??info.row;
  const metrics=cardMetrics(info,now);
  const v=home?A.homeHeat(metrics,now):A.timelineVelocity(post,now),n=v?.perHour;
  const measured=home?A.exposureVelocity(post,now):null;
  const level=v?.level??A.heatLevel(n,settings.velocity);
  let text='—',title='暂无可用的曝光读数，无法计算流速';
  if(v&&home){
   text='均 '+A.homeSpeedText(n)+'/h';
   title=['','平稳','起量','爆发'][level]+' · 热度 '+v.score+'/100'+(v.partial?'（部分互动数据缺失）':'')+
    ' · 发布均速 '+A.speedCount(n)+'/h'+(v.floor?'（新帖按 6 分钟起算）':'')+
    (measured?'\n'+A.velocityTitle(measured):'');
  }else if(v){
   const prefix=v.basis==='average'?'均 ':n?'≈':'';
   text=prefix+(n>=1e6?A.fmtShort(n):n>=10000?(n/1000).toFixed(1).replace(/\.0$/,'')+'k':A.speedCount(n))+'/h';
   title=badgeLevelNames[level]+' · '+A.velocityTitle(v)+' · 已发布 '+v.ageHours.toFixed(1)+' 小时';
  }
  const badge=old||document.createElement('span');
  if(!old)bindSpeed(badge);
  if(tipBadge===badge&&badgeReadings.get(badge)?.id!==info.row.id)hideSpeed();
  if(!home){metrics.views=v?.views;metrics.source=v?.source;}
  badgeReadings.set(badge,{id:info.row.id,at:home?now:v?.end??now,metrics,v,measured,level,label:text});
  if(badge.dataset.basis!==(v?.basis??'missing'))badge.dataset.basis=v?.basis??'missing';
  if(badge.dataset.level!==String(level)||badge.textContent!==text){
   badge.dataset.level=String(level);
   const value=document.createElement('span');value.textContent=text;
   badge.replaceChildren(A.velocityIcon(level),value);
  }
  if(badge.getAttribute('aria-label')!==title)badge.setAttribute('aria-label',title);
  if(tipBadge!==badge&&badge.title!==title)badge.title=title;
  placeBadge(article,badge,anchor);
  if(tipBadge===badge){drawSpeed(badgeReadings.get(badge));positionSpeed();}
 }

 // ---------- 主循环 ----------
 let sweepRun=null,rescan=false;
 // 同一时刻只跑一轮；并发调用拿到同一个 Promise，扫描主页时不会因此漏掉最后一屏。
 function sweep(){
  if(sweepRun){rescan=true;return sweepRun;}
  sweepRun=doSweep().catch(e=>{if(RT.isInvalid(e))retire();}).finally(()=>{
   sweepRun=null;
   if(rescan){rescan=false;if(!retired&&!document.hidden)return sweep();}
  });
  return sweepRun;
 }
 async function doSweep(){
  if(!ready||retired||document.hidden)return;
  const me=selfHandle();
  if(me&&me!==knownMe){
   if(knownMe){netQueue.length=0;nextCheck=0;return retire();}
   if(!await bindAccount(me))return;
   knownMe=me;
  }
  if(!me||retired||document.hidden)return;
  drainNet(me);
  // Start the worker before walking a crowded feed. On a native data page
  // let its own records commit first so we don't request the same page twice.
  const native=/^\/i\/account_analytics(?:\/|$)/.test(location.pathname)||REWARDS_PATH.test(location.pathname);
  if(!native)requestSync(me);
  hotViewport?.disconnect();
  let seen=0,mine=0;
  for(const article of cards()){
   const info=handleCard(article,me);
   if(!info){paintBadge(article,null);continue;}
   seen++;if(info.mine)mine++;
   visibleHot(article,info.row,me);
   paintBadge(article,info);
  }
  if(tipBadge&&!tipBadge.isConnected)hideSpeed();
  const panel=document.getElementById('x-assistant-float');
  if(panel&&panel.dataset.postsRead!==String(seen))panel.dataset.postsRead=String(seen);
  if(seen)log('sweep',{seen,mine,me:!!me});
  await readPayPeriod();
  await readCreatorPage();
  await readRewardsPage();
  if(native)requestSync(me);
 }
 // Prefer a newly delivered count over noisy timeline mutations. Later
 // packets share the earliest scheduled sweep instead of postponing it.
 let scanDue=0;
 function queue(urgent=false){
  if(retired)return;
  const delay=urgent===true?60:knownMe?420:100,at=Date.now()+delay;
  if(scanTimer&&scanDue<=at)return;
  clearTimeout(scanTimer);scanDue=at;
  scanTimer=setTimeout(()=>{scanTimer=0;sweep();},delay);
 }

 // ---------- 创作者数据（认证曝光 / 认证粉丝） ----------
 // 我们看不到 X 创作者页的确切版面，所以只在“创作者/收益相关”页面上，按文字标签找数字。
 const CREATOR_PATH=/^\/(?:i\/(?:premium|creators?|monetization|revenue)|settings\/(?:monetization|creator)|[^/]+\/creator-?(?:studio|hub))/i;
 // 路径白名单之外，设置页和 /i/ 下的非时间线页面也试一次；带帖子卡的页面一律不读，避免把别人帖子里的字当成本人数据。
 const creatorLike=()=>CREATOR_PATH.test(location.pathname)||(/^\/(?:settings|i)\//.test(location.pathname)&&!document.querySelector('article'));
 async function readCreatorPage(){
  // 账号分析和原创内容奖励页已经有 X 的准确数据（见 handleAccount / readRewardsPage），不再按文字猜
  if(!creatorLike()||/^\/i\/(?:account_analytics|(?:jf\/)?creators\/original_content_rewards)/i.test(location.pathname))return;
  const text=document.body?.innerText||'';
  const found=A.extractCreatorStats(text);
  const keys=Object.keys(found);
  log('creator',{path:location.pathname.split('/').slice(0,3).join('/'),found:keys});
  if(!keys.length)return;
  const now=Date.now();
  await updateLedger(led=>{
   const hist=Array.isArray(led.history)?led.history:[];
   const last=hist[hist.length-1];
   const next={t:now,impr90:found.impr90??last?.impr90??null,followers:found.followers??last?.followers??null,src:'page'};
   const same=last&&last.impr90===next.impr90&&last.followers===next.followers&&now-last.t<6*A.HOUR;
   if(same)return false;
   led.history=[...hist,next].slice(-120);
  });
 }

 // ---------- 用户主动触发的整页滚动采集 ----------
 // 只在用户从分析页点“扫描我的主页”（消息）或在本页点悬浮条时运行；每步滚动一屏，读完即停。
 async function scanProfile(){
  if(scanning)return scanning;
  scanning=(async()=>{
   if(retired)return {ok:false,reason:'retired'};
   const me=selfHandle();
   if(!me)return {ok:false,reason:'no-self'};
   if(location.pathname.toLowerCase()!=='/'+me)return {ok:false,reason:'not-profile',me};
   const before=Object.keys(posts).length;
   let stuck=0,lastHeight=-1,screens=0,seenIds=new Set();
   while(screens<settings.scanMaxScreens&&!retired){
    await sweep();
    for(const a of cards()){const r=A.readCard(a);if(r)seenIds.add(r.id);}
    const h=document.documentElement.scrollHeight;
    stuck=h===lastHeight?stuck+1:0;lastHeight=h;
    if(stuck>=3)break;
    window.scrollBy({top:Math.round(window.innerHeight*0.85),behavior:'instant'});
    screens++;
    await new Promise(r=>setTimeout(r,SCAN_PAUSE));
   }
   window.scrollTo({top:0,behavior:'instant'});
   scheduleSave();
   log('scan',{screens,seen:seenIds.size,added:Object.keys(posts).length-before});
   return {ok:true,screens,seen:seenIds.size,added:Object.keys(posts).length-before};
  })().finally(()=>{scanning=null;});
  return scanning;
 }

 // A foreground, authenticated X document can request a read-only refresh.
 // Hidden documents remain idle unless the service worker explicitly polls its own tab.
 const limited=()=>/rate limit exceeded|too many requests|已达.*速率限制|请求过于频繁|请求次数过多|已超出.*限制/i.test(
  [...document.querySelectorAll('[role="alert"],[data-testid="error-detail"],[data-testid="emptyState"]')].map(n=>n.textContent).join(' ')||
  (!document.querySelector('article')?(document.querySelector('main')?.textContent||'').slice(0,1800):''));
 const sourceReady=me=>ready&&autoEnabled&&!retired&&!document.hidden&&document.hasFocus()&&me===knownMe&&me===selfHandle()&&
  !location.pathname.match(/^\/(messages|compose|settings|login|logout|i\/(flow|chat|grok))(?:\/|$)/)&&!limited();
 function requestSync(me){
  if(requested||Date.now()<nextCheck||!sourceReady(me))return;
  // A local due check, not a navigation. The worker enforces per-account
  // sampling/backoff even when many X tabs regain focus simultaneously.
  requested=true;nextCheck=Date.now()+15000;
  RT.call({kind:'DS_ANALYTICS_AUTO',me}).catch(e=>{if(RT.isInvalid(e))retire();}).finally(()=>{requested=false;});
 }
 // Worker deadlines are wake-up hints only. Never poll X from a hidden
 // document, or replace a real sample with a timer tick.
 let wakeTimer=0;
 function armWake(state){
  clearTimeout(wakeTimer);wakeTimer=0;
  if(!autoEnabled||!knownMe||retired||!state||state.status==='running')return;
  const now=Date.now();
  const deadlines=[state.overviewNextAt,state.nextAt,state.rewardNextAt,state.pairAt];
  const due=deadlines.filter(at=>Number.isSafeInteger(at)&&at>now);
  if(deadlines.some(at=>at>state.startedAt&&at<=now))due.push(now+100);
  if(state.pairAt>0&&state.pairAt<=now&&now-state.pairAt<25*A.MIN)due.push(now+100);
  if(!due.length)return;
  // Keep an overview and its warm follow-up in the same tab when the
  // first read took slightly longer than the account sample.
  const share=state.sampleAt>=state.overviewNextAt&&state.sampleAt-state.overviewNextAt<=20000;
  nextCheck=Math.min(...due.map(at=>share&&at===state.overviewNextAt?state.sampleAt:at),now+5*A.MIN+20000);
  if(!document.hidden)wakeTimer=setTimeout(()=>requestSync(knownMe),nextCheck-now);
 }
 // Each poll is authorized separately by the worker. Never run a background
 // scroll loop: a tab can be taken over, moved or disabled between batches.
 let reading=null,profileScan=null;
 function trackProfile(scan,id,createdAt,now){
  if(!Number.isSafeInteger(createdAt)||createdAt>now)return false;
  if(now-createdAt>A.EXPOSURE_POST_HOURS*A.HOUR){scan.old.add(id);return false;}
  scan.seen.add(id);return true;
 }
 function profileCards(scan,me){
  for(const card of cards()){
   if(!card.closest('main')||card.closest('aside,[role="dialog"],[data-testid="quoteTweet"],[data-testid="placementTracking"]')||
      card.querySelector('[data-testid="promotedIndicator"],[data-testid="promotedTweet"]'))continue;
   const row=A.readCard(card);
   if(!row||row.author!==me||row.isRepost||knownReplies.has(row.id)||isReplyCard(card)||scan.precise.has(row.id))continue;
   const at=Date.now();
   if(!trackProfile(scan,row.id,row.createdAt,at)||row.viewSource!=='page'||!Number.isSafeInteger(row.views))continue;
   // A matching author is not evidence of a new sample. The merge rejects
   // unchanged DOM counts, regressions and reads too close to a net sample.
   const before=posts[row.id],next=A.mergePost(before,row,at),last=next.snaps.at(-1);
   if(!last||last[0]!==at||last[1]!==row.views||last[2]!=='page'||before?.snaps?.at(-1)?.[0]>=at)continue;
   posts[row.id]=next;scan.precise.add(row.id);scheduleSave(row.id);
  }
 }
 function profileStep(scan){
  const root=document.scrollingElement||document.documentElement;
  const y=Math.max(0,window.scrollY||root.scrollTop||0),viewport=window.innerHeight||root.clientHeight;
  const bottom=root.scrollHeight-viewport,top=Math.min(bottom,y+3*viewport),retry=scan.reentry;
  const room=viewport>0&&top>y+1;
  // The feed recycles cards and may keep its height constant. Only count
  // motion observed on the next authorized poll, never an issued command.
  const moved=scan.from!=null&&y>scan.from+1;
  scan.from=null;
  if(moved)scan.steps++;
  const seen=scan.seen.size,saved=scan.precise.size,older=scan.old.size,prev=scan.last;
  const progress=!prev||moved||seen>prev.seen||saved>prev.saved||older>prev.older||
   (retry?bottom>retry.end+1:room&&!prev.room);
  scan.idle=progress?0:scan.idle+1;
  scan.last={seen,saved,older,room};
  const report={seen,saved,steps:scan.steps};
  const empty=!seen&&!older&&document.querySelector('main [data-testid="emptyState"]');
  scan.empty=empty?scan.empty+1:0;
  // A pinned post and isolated older recommendations are not a page tail.
  const past=older>=3&&(older-(prev?.older||0)>=3||prev&&older>prev.older&&seen===prev.seen);
  const reason=past?'age':scan.steps>=24||scan.attempts>=28?'budget':
   scan.empty>=2?'empty':scan.idle>=(seen||older?7:10)?'stalled':'';
  if(reason){
   log('profile',{...report,older,reason});
   return saved?{...report,reason,status:'ok',pairPending:A.needsPostRefresh(posts,knownMe)}:
    {...report,reason,status:'empty'};
  }
  // Re-enter a stalled tail one half-screen per authorized poll. No queued
  // animation can survive takeover; retracing does not count as progress.
  if(retry){
   if(room&&!empty&&bottom<=retry.end+1&&retry.targets.length){
    const target=Math.min(top,retry.targets.shift());
    if(target>y+1){scan.attempts++;window.scrollTo({top:target,behavior:'instant'});}
    return {...report,status:'waiting'};
   }
   scan.reentry=null;
  }
  if(!room&&!empty&&scan.idle===2&&scan.steps&&viewport>0&&y>=viewport/2&&
     scan.attempts<=25&&(scan.retries||0)<3&&y>(scan.lastRetry||0)+1){
   const back=Math.max(0,y-viewport);
   scan.reentry={end:y,targets:[(back+y)/2,y]};
   scan.lastRetry=y;scan.retries=(scan.retries||0)+1;scan.attempts++;
   window.scrollTo({top:back,behavior:'instant'});
  }else if(room&&!empty&&(!scan.idle||scan.idle===2)){
   scan.from=retry?Math.max(y,retry.end):y;scan.attempts++;
   window.scrollTo({top,behavior:'instant'});
  }
  return {...report,status:'waiting'};
 }
 // Search can only add an exact public counter to a known original.
 // Never run the normal timeline, watch-list or text collection on it.
 async function readSearch({path,me,ids,startedAt}){
  const at=Date.now();
  if(!Number.isSafeInteger(startedAt)||startedAt>at||at-startedAt>15000||
     !path||A.searchGapPath(me,ids,at)!==path)return {status:'error'};
  const packets=netQueue.splice(0).filter(m=>m.op==='SearchTimeline'&&Array.isArray(m.searchRows)&&
   Number.isSafeInteger(m.at)&&m.at>=startedAt&&m.at<=at);
  if(!packets.length)return {status:'waiting'};
  return locked(async()=>{
   const data=await RT.storage.get([AUTO,A.KEYS.me,A.KEYS.posts]);
   if(hiddenLimitAt>Date.now()-A.MIN||limited())return {status:'limited'};
   if(retired||!autoEnabled||data[AUTO]===false)return {status:'disabled'};
   if(data[A.KEYS.me]!==me||selfHandle()!==me||knownMe!==me||loadedMe!==me)return {status:'account'};
   if(!document.hidden||document.hasFocus()||window.top!==window||!A.matchesGap(location.href,path))return {status:'taken'};
   const map=data[A.KEYS.posts]||{},targets=new Set(ids),saved=new Set();
   for(const m of packets)for(const t of m.searchRows.slice(0,400)){
    if(!validTweet(t)||t.author!==me||!targets.has(t.id)||saved.has(t.id)||knownReplies.has(t.id)||
       t.isRepost||t.isReply||t.viewSource!=='public'||!Number.isSafeInteger(t.views))continue;
    const p=map[t.id];
    if(!A.gapPost(p,me,Date.now())||p.id!==t.id||p.createdAt>m.at||
       p.snaps?.at?.(-1)?.[0]>=m.at)continue;
    const snaps=A.addSnap(p.snaps,m.at,t.views,'public'),last=snaps.at(-1);
    if(!last||last[0]!==m.at||last[1]!==t.views||last[2]!=='public')continue;
    map[t.id]={...p,snaps,views:t.views,lastSeen:Math.max(p.lastSeen||0,m.at)};
    saved.add(t.id);
   }
   if(!saved.size)return {status:'empty'};
   await RT.storage.set({[A.KEYS.posts]:map});
   return {status:'ok',saved:saved.size,pairPending:A.needsPostRefresh(map,me)};
  });
 }
 async function readHidden(msg){
  const {type,path,me,discover,waitHistory,expandHistory}=msg;
  const here=()=>type==='search'?A.matchesGap(location.href,path):location.pathname.replace(/\/$/,'')===path;
  if(!ready)return {status:'waiting'};
  if(retired||!autoEnabled)return {status:'disabled'};
  if(!document.hidden)return {status:'taken'};
  if(!here())return {status:'waiting'};
  if(limited()||hiddenLimitAt>Date.now()-A.MIN)return {status:'limited'};
  if(!selfHandle())return {status:'waiting'};
  if(selfHandle()!==me||loadedMe!==me||knownMe&&knownMe!==me)return {status:'account'};
  const current=await RT.storage.get([AUTO,A.KEYS.me]);
  if(current[AUTO]===false||!autoEnabled)return {status:'disabled'};
  if(current[A.KEYS.me]!==me||selfHandle()!==me)return {status:'account'};
  if(!document.hidden||retired||!here())return {status:'taken'};
  if(type==='profile'&&path!=='/'+me)return {status:'account'};
  knownMe=me;storeError=false;
  if(type==='search')return readSearch(msg);
  const previous=lastOverviewAt;
  let count=0;
  if(type==='rewards')count=await readRewardsPage()?1:0;
  else if(type==='profile'){
   profileScan??={seen:new Set(),precise:new Set(),old:new Set(),steps:0,attempts:0,idle:0,empty:0};
   drainNet(me,type,profileScan);
   profileCards(profileScan,me);
  }else count=drainNet(me,type);
  await Promise.all([flush(),ledgerChain]);
  if(storeError)return {status:'error'};
  if(hiddenLimitAt>Date.now()-A.MIN||limited())return {status:'limited'};
  if(type==='profile'){
   if(!autoEnabled||retired)return {status:'disabled'};
   if(selfHandle()!==me)return {status:'account'};
   if(!document.hidden||location.pathname.replace(/\/$/,'')!==path)return {status:'taken'};
   const report=profileStep(profileScan);
   if(report.status==='ok')report.expected=A.exposureList({posts,me}).coverage.total;
   return report;
  }
  if(type==='content'&&count){
   const pairPending=A.needsPostRefresh(posts,me);
   return {status:'ok',needsProfile:!!discover||pairPending,pairPending};
  }
  if(type==='overview'){
   if(!autoEnabled||retired)return {status:'disabled'};
   if(selfHandle()!==me||loadedMe!==me||knownMe!==me)return {status:'account'};
   if(!document.hidden||location.pathname.replace(/\/$/,'')!==path)return {status:'taken'};
   const expand=waitHistory===true&&expandHistory===true&&path==='/i/account_analytics'&&onOverview();
   const step=expand?await rangeStep(me):null;
   if(step?.status)return step;
   const report=overviewReport(me,previous,waitHistory===true,step?.holding);
   if(overviewRange?.tried)report.rangeTried=true;
   return report;
  }
  if(type==='rewards'&&!count)return {status:'waiting'};
  if(count)return {status:'ok'};
  return {status:document.querySelector('[data-testid="emptyState"]')?'empty':'waiting'};
 }

 // 分析页通过 chrome.tabs.sendMessage 触发
 try{
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
   if(sender.id!==chrome.runtime.id)return false;
   if(msg?.kind==='DS_ANALYTICS_SOURCE'){
    reply({ready:sourceReady(msg.me)});return false;
   }
   if(msg?.kind==='DS_ANALYTICS_READ'){
    if(sender.tab||!HANDLE.test(msg.me)||!['overview','content','profile','rewards','search'].includes(msg.type))return false;
    if(!reading)reading=readHidden(msg).finally(()=>{reading=null;});
    reading.then(reply,()=>reply({status:'error'}));return true;
   }
   if(msg?.kind!=='DS_ANALYTICS_SCAN')return false;
   scanProfile().then(reply,e=>reply({ok:false,reason:String(e?.message||e)}));
   return true;
  });
 }catch{}

 function retire(){
  if(retired)return;retired=true;clearTimeout(scanTimer);clearTimeout(saveTimer);clearTimeout(wakeTimer);
  observer?.disconnect();hotViewport?.disconnect();hotInputs.clear();clearBadges();
 }

 // 其他页面（分析页）改了设置时，这里即时跟随
 try{
  chrome.storage.onChanged.addListener((changes,area)=>{
   if(area!=='local'||retired)return;
   if(changes[A.KEYS.me]&&knownMe&&changes[A.KEYS.me].newValue!==knownMe)return retire();
   if(knownMe&&!dirty&&!saving&&(changes[A.KEYS.posts]||changes[A.KEYS.watch])){
    if(changes[A.KEYS.posts])posts=changes[A.KEYS.posts].newValue||{};
    if(changes[A.KEYS.watch])watch=changes[A.KEYS.watch].newValue||{};
    if(!document.hidden)queue();
   }
   if(changes.dsAnalyticsSyncV1)armWake(changes.dsAnalyticsSyncV1.newValue);
   if(changes[AUTO]){autoEnabled=changes[AUTO].newValue!==false;armWake(null);nextCheck=0;queue(true);}
   if(changes[A.KEYS.settings]){settings=A.mergeSettings(changes[A.KEYS.settings].newValue);queue();}
  });
 }catch{}

 window.addEventListener('x-assistant-invalidate',retire,{once:true});
 window.addEventListener('pagehide',()=>{if(dirty&&!retired)flush();},{once:true});

 (async()=>{
  try{await load();}catch(e){if(RT.isInvalid(e))return retire();}
  ready=true;
  observer=new MutationObserver(changes=>{
   if(retired||!globalThis.document||document.hidden)return;
   for(const m of changes){
    if(m.target.closest?.('[data-ds-views],[data-ds-velocity],#dengshen-speed-detail'))continue;
    if(m.type==='attributes'){
     if(m.target.matches('[data-testid="AppTabBar_Profile_Link"],nav a[aria-label]')||
        m.target.closest('article')&&m.target.matches('[role="group"],a[href*="/status/"],a:has(time),[data-testid="views"],[data-testid="viewCount"]'))return queue(true);
    }else if([...m.addedNodes,...m.removedNodes].some(n=>!n.matches?.('[data-ds-views],[data-ds-velocity],#dengshen-speed-detail')))return queue();
   }
  });
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href','aria-label','hidden']});
  const resume=()=>{if(!retired&&!document.hidden)queue(true);};
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume();else{hideSpeed();if(dirty)flush();}});
  window.addEventListener('focus',resume);
  window.addEventListener('pageshow',resume);
  window.addEventListener('resize',queue,{passive:true});
  // No full DOM scans for due checks; the worker remains the sole scheduler.
  const poll=setInterval(()=>{
   if(retired){clearInterval(poll);return;}
   if(knownMe&&!document.hidden)requestSync(knownMe);
  },15000);
  const clock=setInterval(()=>{
   if(retired){clearInterval(clock);return;}
   if(!document.hidden)queue();
  },30000);
  // Yield one brief paint for the initial viewport and visibility flags.
  queue(true);
 })();
})();
