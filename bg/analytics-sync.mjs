// Read-only hydration: drive exactly one inactive, owned tab, never a user tab.
// Only the owned, hidden profile may page through its loaded posts.
// No private endpoints, stored credentials, clicks or scrolling in user tabs.
import * as core from '../analytics/core.js';
// core.js is shared by classic content scripts, the module worker and Node.
const A=globalThis.DengshenAnalytics??core.default;
const AUTO='dsAnalyticsAutoEnabledV1', STATUS='dsAnalyticsSyncV1', CACHE='dsAnalyticsSyncCacheV1';
export const ANALYTICS_ALARM='ds-analytics-wake';
const known=me=>typeof me==='string'&&/^[a-z0-9_]{1,15}$/.test(me);
const normal=w=>w?.type==='normal'&&!w.incognito&&Number.isInteger(w.id)&&w.id>=0;
const ME='dsAnalyticsMeV1', LEDGER='dsAnalyticsLedgerV1', POSTS='dsAnalyticsPostsV1';
const MINUTE=60000, SAMPLE=5*MINUTE, COOL=30*MINUTE, REWARDS=6*60*MINUTE;
// 尽快出流速：还没有可用流速时，账号读数每 2 分钟取一次（首测），有了以后回到 5 分钟。
// 账号概览读失败只短暂退避（1、2、4、5 分钟），不再一次退避 20–160 分钟。
const EARLY=2*MINUTE, OVERVIEW_RETRY_MAX=5*MINUTE;
const overviewGap=(ledger,at)=>A.accountRate(ledger,at)?SAMPLE:EARLY;
const hard=new Set(['limited','taken','account','disabled','auth']);
const overdue=(stamp,at)=>!Number.isFinite(stamp)||stamp<=at;
const pairDue=(row,at)=>row.pairAt>0&&row.pairAt<=at&&!row.failures&&at-row.contentAt<=COOL;
const ORIGIN='https://x.com';
const paths={overview:'/i/account_analytics',content:'/i/account_analytics/content',rewards:'/i/jf/creators/original_content_rewards'};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const digest=async account=>{
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(account));
 return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
};
const reason={
 limited:'X 暂时限流',account:'账号状态已变化',disabled:'自动同步已关闭',taken:'后台页面已被接管',
 missing:'部分页面暂无数据',timeout:'读取超时',source:'前台页面已离开',error:'暂时无法同步',auth:'授权状态已变化'
};
const fail=code=>{throw Object.assign(new Error(code),{syncCode:code});};
function normalized(url){
 try{const u=new URL(url);return u.origin===ORIGIN?u.pathname.replace(/\/$/,''):null;}catch{return null;}
}
const sameRoute=(url,path)=>path?.startsWith('/search?')?A.matchesGap(url,path):normalized(url)===path;
// Bounded newest-first slices. Neither search strings nor post IDs are
// saved in the scheduler. Stale samples never become new timer readings.
function gapPlan(posts,me,at){
 const known=Object.values(posts||{}).filter(p=>A.gapPost(p,me,at)&&posts[p.id]===p);
 const missing=known.filter(p=>!(Array.isArray(p.snaps)&&p.snaps.some(s=>s?.[0]>at-SAMPLE&&s[0]<=at&&
   Number.isSafeInteger(s[1])&&s[1]>=0&&['public','page'].includes(s[2]))))
  .sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id)).map(p=>p.id);
 return {missing,fresh:known.length-missing.length};
}
function plan(raw,now,account,cache){
 const ledger=raw[LEDGER]||{},list=[],gap=overviewGap(ledger,now);
 const fresh=(t,interval)=>Number.isFinite(t)&&t<=now&&t>now-interval;
 const last=Array.isArray(ledger.accountSnaps)&&ledger.accountSnaps.at(-1);
 const recent=Array.isArray(last)&&Number.isSafeInteger(last[1])&&last[1]>=0&&
  fresh(last[0],gap)&&Math.floor(last[0]/A.DAY)===Math.floor(now/A.DAY);
 if(overdue(cache.overviewNextAt,now)&&!recent)list.push('overview');
 // Warm-up: one independent return for the first real pair, not a new
 // recurring job. After that keep sharing the scheduled overview tab.
 if(cache.nextAt>now){
  if(pairDue(cache,now)||list.includes('overview')&&!cache.failures&&cache.contentAt>0&&
     now-cache.contentAt>=SAMPLE&&now-cache.contentAt<=COOL)list.push('content');
 }else{
  const own=Object.values(raw[POSTS]||{}).filter(p=>p?.account===account);
  if(cache.failures||cache.contentAt||own.some(p=>Number.isSafeInteger(p.createdAt))||
     !own.some(p=>p.src==='net'&&Number.isFinite(p.views)&&fresh(p.snaps?.at?.(-1)?.[0]??p.lastSeen,COOL)))list.push('content');
 }
 const lastReward=Math.max(cache.rewardAt||0,ledger.rewards?.t||0);
 if(overdue(cache.rewardNextAt??cache.nextAt,now)&&!fresh(lastReward,REWARDS))list.push('rewards');
 return list;
}
// Each page has its own clock. Only a real block suspends independent reads.
function settle(cache,tasks,success,failure,now){
 if(hard.has(failure)){
  const stop=now+(failure==='limited'?REWARDS:2*COOL);
  cache.overviewNextAt=failure==='taken'?now+OVERVIEW_RETRY_MAX:stop;
  cache.nextAt=Math.max(cache.nextAt,stop);
  cache.rewardNextAt=Math.max(cache.rewardNextAt||0,stop);
  cache.pairAt=0;
  cache.blockedUntil=cache.overviewNextAt;
  cache.failures=Math.min(4,(cache.failures||0)+1);
  return;
 }
 for(const [type,deadline,count] of [
  ['overview','overviewNextAt','overviewFailures'],['content','nextAt','failures'],['rewards','rewardNextAt','rewardFailures']
 ]){
  if(!tasks.includes(type))continue;
  if(success.has(type)){cache[count]=0;continue;}
  if(type==='content')cache.pairAt=0;
  if(failure==='source'){cache[deadline]=now+MINUTE;continue;}
  const n=cache[count]=Math.min(8,(cache[count]||0)+1);
  // An empty/slow first read is not an hour-long hard stop. Give the
  // missing page a bounded retry, then progressively back off.
  const backoff=type==='overview'?Math.min(OVERVIEW_RETRY_MAX,MINUTE*2**(n-1)):
   type==='rewards'?Math.min(REWARDS,EARLY*2**(n-1)):Math.min(16*COOL,SAMPLE*2**(n-1));
  cache[deadline]=now+backoff;
 }
}
export function createAnalyticsSync({chrome,requireActive,now=Date.now,sleep=delay}){
 const {tabs,windows,storage,alarms}=chrome,db=storage.local;
 let busy=false,run=null,changed=false;
 // One durable deadline per browser profile. Expiry is a hint, never
 // evidence for an observation. Re-check the current account before work.
 async function arm(r){
  if(!alarms?.create)return;
  const data=await db.get([AUTO,ME,CACHE]),me=data[ME];
  if(data[AUTO]===false||!known(me)||chrome.extension?.inIncognitoContext)
   return alarms.clear(ANALYTICS_ALARM);
  const saved=data[CACHE]||{},key=await digest(me),at=now();
  const row=saved.byOwner?.[key]||(saved.owner===key?saved:{});
  const block=Math.max(row.blockedUntil||0,saved.limitedUntil||0);
  let due;
  if(block>at)due=block;
  else if(me!==r.me||r.noWindow||r.stop)due=at+MINUTE;
  else{
   let overview=row.overviewNextAt??row.nextAt??0;
   // If the last profile walk finished just after the overview, share
   // that wake with the earliest usable second post reading.
   const sample=row.contentAt&&!row.failures?row.contentAt+SAMPLE:0;
   if(sample>=overview&&sample-overview<=20000)overview=sample;
   const pair=row.pairAt>0&&!row.failures&&at-row.contentAt<=COOL?row.pairAt:Infinity;
   due=Math.min(overview,row.nextAt||0,row.rewardNextAt??row.nextAt??0,pair);
   if(due<=at&&r.freshUntil>at)due=r.freshUntil;
  }
  const when=Math.max(at+30000,due||0);
  const scheduled=await alarms.get?.(ANALYTICS_ALARM);
  if(scheduled?.scheduledTime>at&&scheduled.scheduledTime>=due&&scheduled.scheduledTime<=when)return;
  await alarms.create(ANALYTICS_ALARM,{when});
 }
 // The guard is latched: switching back, repinning, or returning to the same URL
 // cannot give us ownership again once a person takes the temporary tab.
 const taken=id=>{if(run&&id===run.id)run.taken=true;};
 tabs.onActivated.addListener(({tabId})=>taken(tabId));
 tabs.onRemoved.addListener(taken);
 tabs.onDetached?.addListener(taken);
 tabs.onMoved?.addListener(taken);
 tabs.onReplaced?.addListener((added,removed)=>taken(removed));
 tabs.onUpdated.addListener((id,c)=>{
  if(run&&id===run.id&&(c.pinned||c.discarded||c.audible||c.url&&!sameRoute(c.url,run.path)))taken(id);
 });
 storage.onChanged.addListener((changes,area)=>{
  if(area!=='local'||!changes[AUTO]&&!changes[ME])return;
  if(run&&changes[AUTO]?.newValue===false)run.stop='disabled';
  if(run&&changes[ME]&&changes[ME].newValue!==run.me)run.stop='account';
  if(!alarms?.create)return;
  if(busy)changed=true;
  else kick().catch(()=>{});
 });
 async function owned(r){
  if(!Number.isInteger(r.id)||r.taken)return false;
  const t=await tabs.get(r.id).catch(()=>null);
  const url=t?.pendingUrl||t?.url;
  if(!t||t.active||t.pinned||t.audible||t.discarded||t.windowId!==r.win||!sameRoute(url,r.path))r.taken=true;
  return !r.taken;
 }
 async function valid(r){
  if(r.stop)fail(r.stop);
  if(r.taken)fail('taken');
  if(r.auto){
   const [prefs,win]=await Promise.all([db.get([AUTO,ME]),windows.get(r.win).catch(()=>null)]);
   if(prefs[AUTO]===false)fail('disabled');
   if(prefs[ME]!==r.me)fail('account');
   if(!normal(win)||win.id!==r.win)fail('source');
   if(r.stop||r.taken)fail(r.stop||'taken');
   return;
  }
  const src=await tabs.get(r.src).catch(()=>null);
  if(!src?.active||src.windowId!==r.win||!normalized(src.url))fail('source');
  if(!(await windows.get(r.win).catch(()=>null))?.focused)fail('source');
  let timer;
  const ok=await Promise.race([
   tabs.sendMessage(r.src,{kind:'DS_ANALYTICS_SOURCE',me:r.me},r.doc?{documentId:r.doc}:{frameId:0}).catch(()=>null),
   new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000);})
  ]).finally(()=>clearTimeout(timer));
  if(!ok?.ready)fail('source');
  if(r.stop||r.taken)fail(r.stop||'taken');
 }
 async function read(r,type,discover=false,ids){
  const path=type==='profile'?'/'+r.me:type==='search'?A.searchGapPath(r.me,ids,now()):paths[type];
  if(!path||type==='search'&&(!r.auto||!Number.isInteger(r.id)))return false;
  await valid(r);
  const requestedAt=now();
  if(Number.isInteger(r.id)){
   if(!await owned(r))fail('taken');
   if(r.stop)fail(r.stop);
   r.path=path;
   await tabs.update(r.id,{url:ORIGIN+path,active:false});
  }else{
   r.path=path;
   const created=await tabs.create({active:false,windowId:r.win,url:ORIGIN+path});
   r.id=created.id;
   if(created.active)r.taken=true;
  }
  const startedAt=now(),expandHistory=type==='overview'&&r.expandHistory;
  let deadline=startedAt+(type==='search'?9000:17000),seen=0,steps=0,first=true;
  do{
   await sleep(first?400:900);first=false;
   await valid(r);
   if(!await owned(r))fail('taken');
   if(r.stop)fail(r.stop);
   let timeout;
   const report=await Promise.race([
    tabs.sendMessage(r.id,{kind:'DS_ANALYTICS_READ',path,me:r.me,type,discover,waitHistory:type==='overview',expandHistory,
     ...(type==='search'?{ids,startedAt:requestedAt}:{})},{frameId:0}).catch(()=>null),
    new Promise(resolve=>{timeout=setTimeout(()=>resolve({status:'timeout'}),5000);})
   ]).finally(()=>clearTimeout(timeout));
   const state=report?.status;
   // Retain the global pause even if the foreground account changed
   // while the last response from our owned page was in flight.
   if(state==='limited')fail('limited');
   if(r.taken||r.stop)fail(r.stop||'taken');
   if(expandHistory&&report?.rangeTried)r.rangeAt=now();
   if(type==='profile'&&Number.isSafeInteger(report?.seen)){
    const moved=Number.isSafeInteger(report.steps)&&report.steps>steps;
    if(moved||report.seen>seen)deadline=Math.min(startedAt+35000,Math.max(deadline,now()+9000));
    if(moved)steps=report.steps;
    seen=Math.max(seen,report.seen);
    r.profile={at:now(),seen,steps,saved:Number.isSafeInteger(report.saved)?report.saved:0,
     expected:Number.isSafeInteger(report.expected)?report.expected:0,
     reason:['age','budget','stalled','empty'].includes(report.reason)?report.reason:'pending'};
   }
   if(state==='ok')return report;
   if(type==='overview'&&report?.historyPending)deadline=Math.min(startedAt+19000,deadline+900);
   if(state==='empty')return false;
   if(state==='taken'){r.taken=true;fail('taken');}
   if(state in reason)fail(state);
  }while(now()<deadline);
  return false;
 }
 async function request(msg,sender){
  if(busy||!sender.tab?.active||sender.tab.incognito||!Number.isInteger(sender.tab.windowId)||!Number.isInteger(sender.tab.id)||
     sender.frameId!==0||!normalized(sender.url)||!known(msg.me))return;
  // A visibility/focus ping just before the scheduled pair must not start
  // a separate foreground-dependent read or consume the worker wake.
  const pending=await alarms?.get?.(ANALYTICS_ALARM);
  const at=now();
  if(busy||pending?.scheduledTime>=at&&pending.scheduledTime<=at+30000)return;
  return execute({src:sender.tab.id,doc:sender.documentId,win:sender.tab.windowId,me:msg.me});
 }
 // Private worker entry point. Never accept an account, URL, window ID,
 // or a request for autonomous mode from a content-script message.
 async function kick(){
  if(busy||chrome.extension?.inIncognitoContext)return;
  return execute({auto:true});
 }
 async function execute(r){
  busy=true;run=r;
  const success=new Set();
  let started=false,cache,byOwner,limitedUntil=0,tasks=[],failure='',supplemental=false,contentStarted=false,profileOnly=false;
  const status=async(state,why='')=>{
   const changes={[CACHE]:{byOwner,limitedUntil}};
   if(r.stop!=='account'&&(await db.get(ME))[ME]===r.me){
    const at=now(),contentRetryAt=Math.max(limitedUntil||0,cache.failures?cache.nextAt:0);
    const pending=contentRetryAt>at?'单帖采样等待重试':
     cache.rewardFailures?'收益数据等待重试':cache.overviewFailures?'账号数据等待重试':
     cache.historyPending?'历史日线待补齐':cache.profilePending?'单帖数据待补齐':'';
    changes[STATUS]={status:state==='done'&&pending?'partial':state,at,startedAt:cache.startedAt,autonomous:!!r.auto,
     nextAt:cache.nextAt,overviewNextAt:cache.overviewNextAt,rewardNextAt:cache.rewardNextAt,pairAt:cache.pairAt||0,
     sampleAt:cache.contentAt&&!cache.failures?cache.contentAt+SAMPLE:0,
     contentRetryAt,contentPending:state==='running'&&tasks.includes('content')&&!success.has('content'),
     completed:success.size,total:tasks.length,reason:why||(state==='done'?pending:'')};
   }
   await db.set(changes);
  };
  try{
   const start=await db.get([AUTO,ME,CACHE,STATUS]);
   if(r.auto)r.me=start[ME];
   if(start[AUTO]===false||!known(r.me)||start[ME]!==r.me)return;
   const owner=await digest(r.me),saved=start[CACHE]||{};
   // A 429 is global. Other cooldowns belong to the account, including across
   // switches. Retain the previous single-account cache until it expires.
   limitedUntil=saved.limitedUntil||0;
   byOwner=saved.byOwner||{};
   if(saved.owner)byOwner[saved.owner]={nextAt:saved.nextAt,overviewNextAt:saved.nextAt,rewardAt:saved.rewardAt,failures:saved.failures};
   const prev=byOwner[owner]||{};
   // 6.3 tied every overview to the bulk deadline. Release only that coupling;
   // do not shorten explicit account/permission/ownership or throttle pauses.
   if(prev.overviewNextAt==null&&prev.failures&&start[STATUS]?.reason!==reason.source)prev.overviewNextAt=prev.nextAt;
   const scanAt=now();
   if(limitedUntil>scanAt||prev.blockedUntil>scanAt)return;
   // One migration for stale, explicitly soft v1 post failures. A prior
   // throttle, account mismatch or takeover cannot be cleared this way.
   if(r.auto&&!prev.autoAt&&!prev.blockedUntil&&prev.failures&&prev.nextAt>scanAt&&
      (!prev.contentAt||prev.contentAt<=scanAt-COOL)&&
      [reason.missing,reason.timeout,reason.source,'单帖采样等待重试','账号已更新，单帖采样等待重试'].includes(start[STATUS]?.reason)){
    prev.nextAt=scanAt;
   }
   const legacyEmpty=prev.contentAt===0&&prev.postSource&&
    start[STATUS]?.reason==='账号已更新，单帖采样等待重试';
   if(!prev.retryVersion&&prev.failures&&prev.nextAt>scanAt+SAMPLE&&
      (legacyEmpty||[reason.missing,reason.timeout,reason.error].includes(start[STATUS]?.reason))){
    if(prev.overviewNextAt===prev.nextAt&&!legacyEmpty)prev.overviewNextAt=scanAt+SAMPLE;
    prev.nextAt=scanAt+SAMPLE;
    prev.retryVersion=1;
    await db.set({[CACHE]:{byOwner,limitedUntil}});
   }
   // Migrate only explicitly soft, old backoffs. A moving now+5min
   // computed but not saved on an early return would never become due.
   if(prev.overviewNextAt>scanAt+OVERVIEW_RETRY_MAX&&prev.overviewFailures&&
      [reason.missing,reason.timeout,reason.source,reason.error].includes(start[STATUS]?.reason)){
    prev.overviewNextAt=scanAt+OVERVIEW_RETRY_MAX;
    await db.set({[CACHE]:{byOwner,limitedUntil}});
   }
   if(prev.nextAt>scanAt&&prev.overviewNextAt>scanAt&&
      (prev.rewardNextAt??prev.nextAt)>scanAt&&!pairDue(prev,scanAt))return;
   for(const [id,row] of Object.entries(byOwner))
    if(id!==owner&&Math.max(row.nextAt||0,row.overviewNextAt||0,row.rewardNextAt||0)<=scanAt&&(row.rewardAt||0)<=scanAt-REWARDS)delete byOwner[id];
   const raw=await db.get(prev.nextAt>scanAt?[LEDGER,ME]:[LEDGER,POSTS,ME]);
   if(raw[ME]!==r.me)return;
   // The previous implementation stamped a reward visit before parsing.
   // Recover a partial legacy visit only when no completed ledger exists.
   if(prev.rewardNextAt==null&&prev.rewardAt&&!raw[LEDGER]?.rewards?.t&&
      start[STATUS]?.status==='partial'&&start[STATUS]?.reason===reason.missing){
    prev.rewardAt=0;prev.rewardNextAt=0;
   }
   tasks=plan(raw,scanAt,r.me,prev);
   // Taking a page away ends that run permanently. After the ownership
   // pause expires, a new overview may also read the public profile in
   // its own new tab. Leave the original analytics-content and payout
   // deadlines alone; don't go back to the adopted tab.
   profileOnly=r.auto&&tasks.includes('overview')&&!tasks.includes('content')&&
    prev.failures>0&&prev.blockedUntil>0&&prev.nextAt>scanAt&&
    start[STATUS]?.reason===reason.taken&&(!prev.contentAt||prev.contentAt<=scanAt-SAMPLE);
   if(profileOnly)tasks.push('content');
   if(!tasks.length){
    const last=raw[LEDGER]?.accountSnaps?.at?.(-1)?.[0];
    const next=(t,fallback)=>t>scanAt?t:fallback;
    r.freshUntil=Math.min(next(prev.overviewNextAt,last+overviewGap(raw[LEDGER],scanAt)),
     next(prev.nextAt,scanAt+SAMPLE),next(prev.rewardNextAt,raw[LEDGER]?.rewards?.t+REWARDS),
     prev.pairAt>scanAt?prev.pairAt:Infinity);
    return;
   }
   supplemental=tasks.includes('content')&&prev.nextAt>scanAt;
   if(r.auto){
    const candidates=(await windows.getAll({windowTypes:['normal']})).filter(normal);
    const win=candidates.find(w=>w.focused)||candidates[0];
    if(!win){r.noWindow=true;return;}
    r.win=win.id;
   }
   await valid(r);
   // Account, tab ownership, hidden collection and opt-in remain mandatory. A paid
   // subscription is not required for this read-only analytics sync.
   if(requireActive)await requireActive();
   if(r.stop||r.taken)return;
   cache=byOwner[owner]={nextAt:0,overviewNextAt:0,rewardAt:0,failures:0,overviewFailures:0,...prev,retryVersion:1};
   if(r.auto)cache.autoAt=scanAt;
   r.expandHistory=!(cache.rangeAt>scanAt-REWARDS);
   const accountGap=overviewGap(raw[LEDGER],scanAt);
   if(tasks.includes('overview'))cache.overviewNextAt=scanAt+accountGap;
   else if(!cache.overviewNextAt||cache.overviewNextAt<=scanAt){
    const last=raw[LEDGER]?.accountSnaps?.at?.(-1);
    if(last&&Number.isSafeInteger(last[0]))cache.overviewNextAt=last[0]+accountGap;
   }
   if(!tasks.includes('rewards')&&raw[LEDGER]?.rewards?.t>scanAt-REWARDS)
    cache.rewardNextAt=Math.max(cache.rewardNextAt||0,raw[LEDGER].rewards.t+REWARDS);
   cache.startedAt=scanAt;
   // Should the service worker be interrupted mid-batch it can recover
   // without a foreground X page or another extension click.
   if(alarms?.create)await alarms.create(ANALYTICS_ALARM,{when:scanAt+EARLY});
   if(!supplemental&&tasks.includes('content'))cache.nextAt=scanAt+COOL;
   if(tasks.includes('rewards'))cache.rewardNextAt=scanAt+EARLY;
   await status('running');started=true;
   // Only recover from soft read errors. Ownership, foreground, account,
   // opt-out and throttling must abort the whole run immediately.
   const probe=async(type,discover=false)=>{
    try{return await read(r,type,discover);}
    catch(e){
     if(!['timeout','error','missing'].includes(e.syncCode))throw e;
     failure||=e.syncCode;return null;
    }
   };
   let fillProfile=false,fallback=false;
   const sampled=(source,report)=>{
    cache.contentAt=now();cache.postSource=source;
    cache.pairAt=(profileOnly||!supplemental)&&report.pairPending?cache.contentAt+SAMPLE:0;
    success.add('content');
   };
   for(const type of tasks){
    if(type==='overview'){
     const report=await probe(type);
     if(report){
      const at=now(),fresh=await db.get([LEDGER,ME]);
      if(fresh[ME]!==r.me)fail('account');
      cache.overviewNextAt=at+overviewGap(fresh[LEDGER],at);
      cache.historyPending=!!report.historyPending;
      success.add(type);
     }
    }else if(type==='content'){
     if(supplemental&&!success.has('overview')&&!pairDue(prev,scanAt))continue;
     contentStarted=true;
     const viaProfile=profileOnly||supplemental&&cache.postSource==='profile';
     const source=viaProfile?'profile':'content';
     const report=await probe(source,!supplemental);
     if(report){
      sampled(source,report);
      fillProfile=!viaProfile&&report.needsProfile===true;
     }else if(!viaProfile&&(r.auto||report===false&&(!supplemental||!cache.postSource)))fallback=true;
    }else{
     if(await probe(type)){
      cache.rewardAt=now();cache.rewardNextAt=cache.rewardAt+REWARDS;
      success.add(type);
     }
    }
    await status('running');
   }
   // The slowest walk goes last, even for profile-only accounts. Never
   // throw away an already confirmed content sample if this is interrupted.
   if(fallback||fillProfile){
    const report=await probe('profile');
    if(report)sampled(fallback?'profile':'content',report);
   }
   // No new tab, no custom X requests. Never broaden a foreground
   // request, interrupt a takeover pause or use search on an empty profile.
   const walk=r.profile;
   if(r.auto&&!profileOnly&&!failure&&success.has('content')&&walk?.saved>0&&
      walk.expected>walk.saved&&['stalled','budget'].includes(walk.reason)&&
      overdue(cache.searchNextAt,now())){
    const latest=await db.get([AUTO,ME,POSTS]);
    if(latest[AUTO]===false)fail('disabled');
    if(latest[ME]!==r.me)fail('account');
    const {missing,fresh}=gapPlan(latest[POSTS],r.me,now());
    walk.remaining=Math.max(0,walk.expected-fresh);
    if(missing.length){
     const stats=cache.search={at:now(),needed:missing.length,batches:0,saved:0};
     cache.searchNextAt=stats.at+SAMPLE;
     await status('running');
     for(let i=0;i<missing.length&&stats.batches<4&&now()-stats.at<35000;i+=A.SEARCH_SLICE){
      const ids=missing.slice(i,i+A.SEARCH_SLICE);
      stats.batches++;
      const report=await read(r,'search',false,ids);
      if(!report||!Number.isSafeInteger(report.saved)||report.saved<1||report.saved>ids.length)break;
      stats.saved+=report.saved;
      cache.contentAt=now();
      if(report.pairPending||cache.pairAt)cache.pairAt=cache.contentAt+SAMPLE;
     }
     cache.searchFailures=stats.saved?0:Math.min((cache.searchFailures||0)+1,4);
     cache.searchNextAt=now()+SAMPLE*2**cache.searchFailures;
     // A missing map, deleted row or optimistic reply is not a full pass.
     const stored=await db.get([AUTO,ME,POSTS]);
     if(stored[AUTO]===false)fail('disabled');
     if(stored[ME]!==r.me)fail('account');
     walk.remaining=Math.max(0,walk.expected-gapPlan(stored[POSTS],r.me,now()).fresh);
    }
   }
   if(success.size<tasks.length)failure||='missing';
  }catch(err){
   failure=err.syncCode||'error';
  }finally{
   try{
    if(await owned(r))await tabs.remove(r.id).catch(()=>{});
    if(started){
     if(r.rangeAt)cache.rangeAt=r.rangeAt;
     if(r.profile){
      cache.profile={...r.profile,autonomous:!!r.auto};
      cache.profilePending=r.profile.reason==='pending'||(r.profile.remaining??(r.profile.expected-r.profile.saved))>0&&
       ['stalled','budget'].includes(r.profile.reason);
     }else if(success.has('content'))cache.profilePending=false;
     // If the overview failed before an optional read, leave the regular
     // content deadline untouched. Global/account blocks still stop both.
     const attempted=supplemental&&!contentStarted?tasks.filter(t=>t!=='content'):tasks;
     const priorDeadline=cache.nextAt;
     settle(cache,attempted,success,failure,now());
     if(profileOnly)cache.nextAt=Math.max(cache.nextAt,priorDeadline);
     if(failure==='limited')limitedUntil=Math.max(cache.nextAt,cache.overviewNextAt);
     await status(failure?success.size?'partial':'error':'done',reason[failure]||'');
    }
   }finally{
    try{await arm(r);}
    finally{
     run=null;busy=false;
     if(changed){changed=false;kick().catch(()=>{});}
    }
   }
  }
 }
 return {request,kick};
}
