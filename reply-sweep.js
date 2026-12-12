// Discover own originals on the profile; compare counters and drain by original ID.
// Only an empty, fully verified original queue allows a Mentions pass.
(()=>{
 const T=globalThis.XAssistantTasks,D=globalThis.XAssistantDOM;
 const local=()=>globalThis.XAssistantRuntime?.storage||chrome.storage.local;
 const KEY='xAssistantReplySweepV2',DAY=86400000,ALL_COMMENTS_POLICY=2;
 const {OWN_POST_WINDOW,inOwnPostWindow:inWindow}=globalThis.XAssistantNotificationPolicy;
 const POLICY=Object.freeze({window:OWN_POST_WINDOW,pendingRetry:60000,profilePages:240,threadPasses:6,parkAfter:3,parkedRetry:30*60000});
 const parked=p=>!p.complete&&p.misses>=POLICY.parkAfter;
 const validId=id=>/^\d{1,20}$/.test(id);
 const intOrNull=n=>Number.isSafeInteger(n)&&n>=0?n:null;
 function normalizeState(raw){
  const s=raw?.version===2?raw:{},posts={};
  for(const [id,p] of Object.entries(s.posts||{})){
   if(!validId(id)||!Number.isFinite(p?.at))continue;
   posts[id]={at:p.at,count:intOrNull(p.count),visitedCount:intOrNull(p.visitedCount),
    lastVisitAt:Number.isFinite(p.lastVisitAt)?p.lastVisitAt:0,complete:p.complete===true,
    misses:Math.max(0,Number(p.misses)||0),retryAt:Number.isFinite(p.retryAt)?p.retryAt:0,followerRescan:p.followerRescan===true,deep:p.deep===true};
  }
  // 6.5: 原帖页数据已到但未显示的评论 ID，交给提及页补回；7 天后或回复确认后移除。
  const mentionWatch={};
  for(const [id,w] of Object.entries(s.mentionWatch||{}))if(validId(id)&&validId(String(w?.root))&&Number.isFinite(w?.at))mentionWatch[id]={root:String(w.root),at:w.at};
  const h=s.handoff;
  // Keep the stored field so profiles that already ran the follower migration can upgrade too.
  return {version:2,posts,mentionWatch,round:Math.max(0,Number(s.round)||0),followerRule:[1,ALL_COMMENTS_POLICY].includes(s.followerRule)?s.followerRule:0,
   ...(Number.isFinite(s.lastRoundAt)?{lastRoundAt:s.lastRoundAt}:{}),...(s.last&&typeof s.last==='object'?{last:s.last}:{}),
   ...(h&&validId(h.id)&&typeof h.token==='string'&&Number.isInteger(h.tab)&&Number.isFinite(h.at)?{handoff:h}:{})};
 }
 function migrateCommentPolicy(state,book,claims,now=Date.now()){
  if(state.followerRule===ALL_COMMENTS_POLICY)return;
  const quota=globalThis.XAssistantReplyQuota;
  if(!quota)return;
  for(const [id,p] of Object.entries(state.posts)){
   if(inWindow(p.at,now)&&p.complete&&quota.used(id,book?.records,claims,book?.quotaHistory?.[id]).size>=quota.LIMIT){
    p.complete=false;p.followerRescan=true;p.retryAt=0;
   }
  }
  state.followerRule=ALL_COMMENTS_POLICY;
 }
 function dueThreads(state,listed,now=Date.now()){
  const live=new Map(listed.filter(item=>inWindow(item.at,now)).map(item=>[item.id,item]));
  const due=[];
  for(const [id,p] of Object.entries(state.posts)){
   // 6.5: 待深读的帖子在页面真正可见时立即处理，不等重试时间。
   const visibleDeep=p.deep&&!p.complete&&globalThis.document?.hidden===false;
   if(!inWindow(p.at,now)||p.retryAt>now&&!visibleDeep)continue;
   const item=live.get(id),count=intOrNull(item?.count);
   // A count change triggers a visit; an incomplete visit is always retained, even
   // if the native profile omitted that post on this pass. An unchanged
   // verified count on a finished post does not reopen its thread.
   if(!p.complete||(p.count!==null&&p.count!==p.visitedCount)||
      (item&&count!==null&&count!==p.visitedCount))
    due.push(item||{id,at:p.at,count:p.count});
  }
  // New comments first (count changed since the last full visit), then retries,
  // and posts that keep failing last so they can never starve the rest.
  const rank=item=>{
   const p=state.posts[item.id],count=intOrNull(item.count);
   if(p.deep&&!p.complete&&globalThis.document?.hidden===false)return -1;
   if(parked(p))return 2;
   if(count!==null&&count!==p.visitedCount)return 0;
   return !p.complete&&(p.lastVisitAt>0||p.misses>0)?1:0;
  };
  return due.sort((a,b)=>rank(a)-rank(b)||b.at-a.at);
 }
 async function scan({signal,account,runId,show=()=>{}}){
  const owner=account.toLowerCase(),me=owner.slice(1),N=globalThis.XAssistantNotifications,W=globalThis.XAssistantWorkspace;
  const primary=()=>document.querySelector('[data-testid="primaryColumn"]');
  const rows=()=>{const p=primary();return p?D.rows(owner).filter(r=>p.contains(r.article)):[];};
  const y=()=>Number(window.scrollY)||0;
  const scrollTo=top=>window.scrollTo({top:Math.max(0,top),behavior:'instant'});
  const profileBound=()=>location.pathname.toLowerCase()===owner&&!!primary()?.querySelector('[data-testid="UserProfileHeader_Items"]');
  const guard=()=>{T.check(signal);W?.check(signal);if(D.account()!==owner)throw new T.TaskError('ACCOUNT_CHANGED','账号变化，回帖已停止');};
  const drafts=()=>D.dialogs().length||[...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim())||
   !!document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length);
  const state=normalizeState((await local().get(KEY))[KEY]?.[owner]);
  const save=async()=>{guard();const all=(await local().get(KEY))[KEY]||{};guard();await local().set({[KEY]:{...all,[owner]:state}});};
  const now=Date.now();
  if(state.followerRule!==ALL_COMMENTS_POLICY){
   const saved=await local().get(['xAssistantNotificationRepliesV1','xAssistantReplyClaimsV1']);
   migrateCommentPolicy(state,saved.xAssistantNotificationRepliesV1?.[owner],saved.xAssistantReplyClaimsV1?.[owner],now);
  }
  for(const [id,p] of Object.entries(state.posts))if(p.at<now-POLICY.window-DAY)delete state.posts[id];
  {const claims=(await local().get('xAssistantReplyClaimsV1')).xAssistantReplyClaimsV1?.[owner]||{};
   for(const [id,w] of Object.entries(state.mentionWatch))if(now-w.at>7*DAY||claims[id]?.status==='confirmed')delete state.mentionWatch[id];}
  const stats={eligible:0,confirmed:0,failed:0,aiFailed:0,pending:0,visited:0,posts:0};
  let discoveryComplete=false;
  const finish=async reason=>{
   const complete=reason==='profile_idle';
   state.lastRoundAt=Date.now();state.last={at:state.lastRoundAt,reason,stats:{...stats},discoveryComplete};
   await save();
   // 6.5: 未清空时 3–6 分钟随机再查；有新通知时驱动会提前唤醒。
   return {reason,complete,rest:!complete,scheduling:'watch',queuePending:!complete,stats,nextWakeAt:Date.now()+(complete?600000:POLICY.pendingRetry*3+Math.floor(Math.random()*POLICY.pendingRetry*3))};
  };
  const enterProfile=async()=>{
   if(profileBound()&&(rows().length||primary()?.querySelector('[data-testid="emptyState"]')))return true;
   if(drafts())throw new T.TaskError('RESIDUAL_DRAFT','工作页存在弹窗或草稿，本轮未继续');
   if(location.pathname.toLowerCase()!==owner){
    const link=await T.waitForPage(()=>{guard();const a=document.querySelector('[data-testid="AppTabBar_Profile_Link"]');return a?.getAttribute('href')?.toLowerCase()===owner?a:null;},{signal,timeout:7000});
    if(!link)return false;
    W.expectNavigation(link.getAttribute('href'));link.click();
   }
   return !!await T.waitForPage(()=>{guard();return profileBound()&&(rows().length||!!primary()?.querySelector('[data-testid="emptyState"]'));},{signal,timeout:15000});
  };
  const miss=p=>{p.complete=false;p.misses++;p.retryAt=Date.now()+(parked(p)?POLICY.parkedRetry:Math.min(300000,POLICY.pendingRetry*p.misses));};
  async function visit(item,trip){
   const p=state.posts[item.id];
   stats.visited++;
   let result;
   try{
    for(let i=0;i<POLICY.threadPasses;i++){
     if(!inWindow(p.at,Date.now()))break;
     result=await N.scan({account,runId,signal,show,threadPath:owner+'/status/'+item.id,rootId:item.id,
      rootPostedAt:p.at,retryOriginal:true,readToBottom:true,returnToHome:false,recheckTop:p.followerRescan||p.complete&&p.count!==p.visitedCount,allOwnComments:true,until:Date.now()});
     p.followerRescan=false;
     if(result?.reason==='page_changed'||result?.sample)return result;
     for(const k of ['eligible','confirmed','failed','aiFailed'])stats[k]+=Number(result?.stats?.[k])||0;
     if(!result?.evidence?.retainView)break;
    }
   }finally{if(trip)await trip.returnToSource();}
   p.lastVisitAt=Date.now();
   const done=result?.complete===true&&!result?.stats?.failed&&!result?.stats?.aiFailed;
   const ev=result?.evidence;
   for(const id of ev?.unrenderedIds||[])if(validId(id))state.mentionWatch[id]??={root:item.id,at:Date.now()};
   // 6.5: 后台页面没显示出评论不算失败，不累计挂起次数；标记为待深读，5–10 分钟后或页面可见时再读。
   const coverage=['THREAD_COMMENTS_PENDING','THREAD_COMMENTS_FOLDED','THREAD_ROOT_NOT_READY'].includes(result?.reason);
   if(done){p.complete=true;p.deep=false;p.misses=0;p.retryAt=0;p.count=intOrNull(result?.finalCommentCount)??p.count;p.visitedCount=p.count;}
   else if(coverage&&(ev?.hidden||ev?.renderGap)){p.complete=false;p.deep=true;p.retryAt=Date.now()+300000+Math.floor(Math.random()*300000);}
   else miss(p);
   await save();
   return null;
  }

  guard();
  if(drafts())throw new T.TaskError('RESIDUAL_DRAFT','工作页存在弹窗或草稿，本轮未继续');
  const job=state.handoff,assignment=W?.state?.()?.assignment;
  if(job&&Date.now()-job.at<=300000&&job.token===assignment?.token&&job.tab===W.tabId?.()&&location.pathname.toLowerCase()===owner+'/status/'+job.id&&state.posts[job.id]&&inWindow(state.posts[job.id].at,now)){
   delete state.handoff;await save();
   show('按 ID 核对原帖 '+job.id);
   const result=await visit({id:job.id},null);
   if(result)return result;
  }else if(job){delete state.handoff;await save();}
  state.round++;
  // 6.5: 每轮先浅查提及第一屏（点击进出、不下拉），新评论优先；再核对本人原帖。
  show('浅查提及第一屏 · 新评论优先');
  const firstMentions=await N.scan({account,runId,signal,show,mentionsOnly:true,shallow:true,until:Date.now()});
  if(firstMentions?.reason==='page_changed'||firstMentions?.sample)return firstMentions;
  for(const k of ['eligible','confirmed','failed','aiFailed'])stats[k]+=Number(firstMentions?.stats?.[k])||0;
  const mentionsOk=firstMentions?.complete===true&&!firstMentions?.stats?.failed&&!firstMentions?.stats?.aiFailed;
  guard();
  if(!await enterProfile())return finish('PAGE_NOT_READY');

  // A temporarily unchanged virtual list is not proof of pagination exhaustion.
  // Finish discovery only at an explicit empty/end state or a verified old edge.
  const listed=new Map(),older=new Set();
  const signature=()=>rows().map(r=>r.id).join(',');
  const loading=()=>[...(primary()?.querySelectorAll('[role="progressbar"],[aria-busy="true"]')||[])].some(e=>!e.closest?.('article'));
  const bottom=()=>{const s=document.scrollingElement||document.documentElement;return Number.isFinite(s?.scrollHeight)&&y()+innerHeight>=s.scrollHeight-8;};
  const empty=()=>!!primary()?.querySelector('[data-testid="emptyState"]');
  let stagnant=0,endReads=0;
  scrollTo(0);await T.sleep(450,signal);
  for(let page=0;page<POLICY.profilePages;page++){
   guard();if(!profileBound())return finish('PAGE_NOT_READY');
   show('对比原帖 ID 和评论数 · 第 '+(page+1)+' 屏，已记录 '+listed.size+' 条');
   let added=false;
   for(const r of rows()){
    if(r.author.toLowerCase()!==me||!Number.isFinite(r.at)||!D.originalPost(r.id,owner))continue;
    const box=r.article.getBoundingClientRect?.(),pos=y()+(box?.top||0);
    if(r.at<now-POLICY.window){
     if(!r.article.querySelector?.('[data-testid="socialContext"]'))older.add(r.id);
     continue;
    }
    if(!inWindow(r.at,now))continue;
    const count=intOrNull(r.replyCount),known=listed.get(r.id);
    if(!known){listed.set(r.id,{id:r.id,at:r.at,count,y:pos});added=true;}
    else if(count!==null)known.count=count;
    const p=state.posts[r.id]??={at:r.at,count:null,visitedCount:count===0?0:null,lastVisitAt:0,complete:count===0,misses:0,retryAt:0};
    // A new comment gives a parked post one normal-priority try; failing again parks it again.
    if(count!==null&&p.count!==count){p.count=count;p.retryAt=0;if(parked(p))p.misses=POLICY.parkAfter-1;}
    else if(known===undefined&&p.count!==null)listed.get(r.id).count=p.count;
   }
   if(added&&page%5===0)await save();
   if(empty()||older.size>=2){discoveryComplete=true;break;}
   endReads=bottom()&&!loading()&&!added?endReads+1:0;
   if(endReads>=3){discoveryComplete=true;break;}
   stagnant=added?0:stagnant+1;
   if(stagnant>=5&&!bottom())break;
   if(stagnant>=8)break;
   const before=signature(),prevY=y();
   window.scrollBy(0,Math.max(400,innerHeight*.8));
   await T.waitForPage(()=>{guard();return signature()!==before;},{signal,timeout:bottom()||y()===prevY||loading()?2200:850});
   await T.sleep(300,signal);
  }
  stats.posts=listed.size;await save();
  const locate=async item=>{
   const find=()=>rows().find(r=>r.id===item.id&&r.author.toLowerCase()===me&&D.originalPost(r.id,owner)&&r.article.isConnected);
   if(find())return find();
   if(!Number.isFinite(item.y))return null;
   scrollTo(item.y-innerHeight*.25);
   return await T.waitForPage(()=>{guard();return find()||null;},{signal,timeout:2200})||null;
  };
  for(const item of dueThreads(state,[...listed.values()],Date.now())){
   guard();if(!await enterProfile())return finish('PAGE_NOT_READY');
   show('核对原帖 '+item.id+' · 评论数 '+(item.count??'未显示'));
   const p=state.posts[item.id],live=await locate(item);
   if(!inWindow(p.at,Date.now()))continue;
   if(!live){
    const a=W?.state?.()?.assignment,tab=W?.tabId?.();
    if(W?.openQueuedOriginal&&a?.token&&Number.isInteger(tab)&&!a.singleRound){
     state.handoff={id:item.id,token:a.token,tab,at:Date.now()};
     p.complete=false;await save();
     await W.openQueuedOriginal({id:item.id,postedAt:p.at,signal,runId});
     // Real document navigation aborts this run; no following send is allowed.
     return {reason:'page_changed'};
    }
    miss(p);await save();continue;
   }
   let trip;
   try{trip=await W.openOwnOriginal(live,{signal});}
   catch(e){if(!['TARGET_UPDATED','TARGET_MISMATCH','TARGET_NOT_READY'].includes(e.code)||e.submitted)throw e;miss(p);await save();continue;}
   const result=await visit(item,trip);
   if(result)return result;
  }
  // Parked posts are retried on their own timer; they no longer hold back the mentions pass.
  stats.parked=Object.values(state.posts).filter(p=>inWindow(p.at,now)&&parked(p)).length;
  stats.pending=Number(!discoveryComplete)+Object.values(state.posts).filter(p=>inWindow(p.at,now)&&!parked(p)&&(!p.complete||p.count!==null&&p.count!==p.visitedCount)).length;
  stats.deep=Object.values(state.posts).filter(p=>inWindow(p.at,now)&&p.deep&&!p.complete).length;
  stats.watch=Object.keys(state.mentionWatch).length;
  if(stats.deep)show('有 '+stats.deep+' 帖评论待深读 · 切到回帖工作页时自动补完');
  if(stats.pending)return finish('profile_pending');
  return finish(mentionsOk?'profile_idle':'mentions_pending');
 }
 globalThis.XAssistantReplySweep={scan,dueThreads,normalizeState,migrateCommentPolicy,parked,POLICY,KEY};
})();
