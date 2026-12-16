// A fresh session per work window: no persisted "seen" flags can strand unsent replies.
(() => {
 const local=()=>globalThis.XAssistantRuntime?.storage||chrome.storage.local;
  const api=globalThis.XAssistantRuntime, T=globalThis.XAssistantTasks;
  const D=globalThis.XAssistantDOM, P=globalThis.XAssistantNotificationPolicy;
  const waitPage=(probe,{signal,deadline,timeout})=>(T.waitForPage||T.waitFor)(probe,{signal,deadline,timeout});
  // 6.5: 随机冷却，给网络和页面留时间，节奏更像真人。
  const jitter=(a,b)=>a+Math.floor(Math.random()*(b-a+1));
  const KEY='xAssistantNotificationRepliesV1';
  const RECHECK_MS=5*60*1000;
  let activeScan=null;
  const read=async()=>(await local().get(KEY))[KEY]||{};

  async function scanWindow(options) {
    const {account,runId,signal}=options, owner=account.toLowerCase();
    const workPath=options.threadPath||'/notifications/mentions';
    const mentionsOnly=!options.threadPath&&options.mentionsOnly===true;
    const blueOnly=mentionsOnly&&options.blueVOnly===true;
    const allOwnComments=!!options.threadPath&&options.allOwnComments===true;
    const rememberModelSkip=allOwnComments||mentionsOnly&&!blueOnly;
    const anchor=options.branchAnchor,viewId=anchor?.id||options.rootId;
    const flow=options.traversalSession||{};
    const primary=()=>document.querySelector('[data-testid="primaryColumn"]');
    const stale=new Set();
    const primaryRows=(column=primary())=>column?D.rows(owner).filter(r=>{
      if(!column.contains(r.article))return false;
      if(!stale.has(r.article))return true;
      // X reuses the same article nodes when it switches into the Mentions tab.
      // Once the selected native tab is verified as Mentions, a reused node is a
      // current mention, not leftover content from the previous page.
      if(!options.threadPath&&mentionsBound())return true;
      const region=r.article.closest?.('[role="region"][aria-label]')?.getAttribute('aria-label')||'';
      return (options.threadPath?/conversation|thread|对话|對話|会話|スレッド/i:/mention|提及|提到|メンション/i).test(region);
    }):[];
    const scanRows=()=>primaryRows().filter(r=>!options.rootId||D.inThread(r.id,options.rootId)&&(!anchor||D.inBranch?.(r.id,viewId,options.rootId)));
    const unboundReplies=()=>options.rootId?primaryRows().filter(r=>
      r.id!==options.rootId&&r.isComment&&r.addressed&&!D.inThread(r.id,options.rootId)):[];
    const unresolved=new Set();
    const trackUnbound=()=>{
      for(const row of unboundReplies())unresolved.add(row.id);
      for(const id of unresolved)if(D.inThread(id,options.rootId))unresolved.delete(id);
      return unresolved.size;
    };
    const rootRow=()=>{
      if(anchor){
        const normalize=D.normalize||((text)=>String(text||'').trim());
        const matches=primaryRows().filter(r=>r.id===viewId&&r.author.toLowerCase()===anchor.author.toLowerCase()&&r.time===anchor.time&&
          (normalize(r.text)===normalize(anchor.text)||anchor.clipped&&normalize(r.text).startsWith(normalize(anchor.text))));
        return matches.length===1&&matches[0].article.isConnected&&D.inThread(viewId,options.rootId)?matches[0]:null;
      }
      const matches=primaryRows().filter(r=>r.id===options.rootId&&r.author.toLowerCase()===owner.slice(1));
      if(!options.retryOriginal)return matches[0];
      return matches.length===1&&matches[0].article.isConnected&&D.originalPost(options.rootId,owner)?matches[0]:null;
    };
    const timelineBusy=()=>[...(primary()?.querySelectorAll('[role="progressbar"]')||[])].some(n=>
      !n.closest('[data-testid="inline_reply_offscreen"],form,article,[contenteditable="true"],[role="dialog"],[inert],[hidden],[aria-hidden="true"]'));
    // Expand native spam folds like other reply branches; the label is never a reply target.
    const spamFold=/^(显示可能的垃圾信息|顯示可能的垃圾訊息|show probable spam)$/i;
    // 6.5: X 判定为垃圾/冒犯而折叠的回复直接忽略，不展开，也不阻止原帖记为完成。
    const hasFoldControl=()=>false;
    const mentionsBound=()=>{
      const c=primary();if(!c)return false;
      const tab=c.querySelector('a[role="tab"][aria-selected="true"]');
      if(tab)return tab.getAttribute('href')?.split(/[?#]/)[0].replace(/\/$/,'')==='/notifications/mentions';
      return [...c.querySelectorAll('[role="region"][aria-label]')].some(n=>/mention|提及|提到|メンション/i.test(n.getAttribute('aria-label')||''));
    };
    const empty=()=>!!primary()?.querySelector('[data-testid="emptyState"]');
    const one=globalThis.XAssistantWorkspace?.state?.()?.assignment?.singleRound===true;
    const directSeen=new Set(),seenHere=new Set(),branchIds=new Set();
    let rootCount=null;
    let expanding=null;const expanded=new WeakSet(),unresolvedFolds=new Set();
    const atBottom=()=>{const el=document.scrollingElement||document.documentElement;return !!el&&Number.isFinite(el.scrollHeight)&&Number.isFinite(window.scrollY)&&window.scrollY+innerHeight>=el.scrollHeight-8;};
    const moreReplies=/^(显示(更多|其他|其餘|其余)?(回复|回覆|回应|回應)|顯示(更多|其他)?(回覆|回應)|Show (more |additional )?replies)/i;
    const foldNotice=/(更多|其他|其余|其餘|额外|額外|additional|more)[^。.!?]{0,16}(回复|回覆|回应|回應|repl)|冒犯|offensive/i;
    // 6.5: 只展开普通的“显示回复/显示更多回复”。带“冒犯/垃圾”提示的折叠区是 X 过滤掉的低质量回复，忽略。
    const lowQualityFold=/冒犯|offensive|垃圾|spam/i;
    const foldCellText=b=>{const cell=b.closest('[data-testid="cellInnerDiv"]');if(!cell)return '';
      let text=cell.innerText||'';for(const a of cell.querySelectorAll('article'))text=text.replace(a.innerText||'','');return text;};
    const foldButton=b=>{
      const label=(b.innerText||'').trim();
      if(spamFold.test(label)||lowQualityFold.test(label)||lowQualityFold.test(foldCellText(b)))return false;
      return moreReplies.test(label);
    };
    const expansion=(includeAttempted=false)=>[...(primary()?.querySelectorAll('button,[role="button"]')||[])].find(b=>
      b.isConnected&&b.getClientRects().length&&!b.disabled&&b.getAttribute?.('aria-disabled')!=='true'&&(includeAttempted||!expanded.has(b))&&
      !b.closest('article,form,[role="dialog"],[hidden],[inert],[aria-hidden="true"]')&&foldButton(b));
    const deadline=options.yieldAt??Infinity, startedAt=Date.now(), until=Number.isFinite(options.until)?options.until:startedAt;
    const show=options.show||(()=>{}), attempted=flow.attempted??=new Set(), observed=flow.observed??=new Set(), probed=flow.probed??=new Set();
    const visitedBranches=flow.visitedBranches??=new Set(),pendingBranches=flow.pendingBranches??=new Set();
    const stats=flow.stats??={seen:0,eligible:0,confirmed:0,libraryFallback:0,aiSkipped:0,aiFailed:0,failed:0,excluded:{}};
    const all=flow.db?{}:await read();
    const db=flow.db??={records:{},cycles:0,...all[owner]};
    db.records=db.records||{};
    const viewKey=Number.isFinite(options.catchupSince)?'catchup72Threads':options.countWindow48?'window48Threads':'threads';
    const view=options.rootId?((db[viewKey]??={})[options.rootId]??={views:{}}).views:null;
    const previous=view?.[viewId],cursor=previous?.path===workPath&&previous.rootId===options.rootId?previous:null;
    const retries={...cursor?.retries};
    for(const id of cursor?.unboundIds||[])unresolved.add(id);
    let boundView=false,cursorAdvanced=false,lastTopCheckAt=cursor?.lastTopCheckAt||Date.now(),frontierId=cursor?.anchor?.id;
    let resumeAfterDetour=null,seeking=null,seekPosition=null,seekAdvanced=false,retainView=false,topPass=false,topChecked=false,seekPending=false,replacementFrontier=null;
    // Migration: these legacy fields encoded "attempted before generating" across windows.
    delete db.batchSeen;delete db.batchUntil;
    db.since=until-P.MENTION_WINDOW;
    const processed=flow.processed??=(await local().get('xAssistantProcessedV1')).xAssistantProcessedV1?.posts||{};
    // Account-local safety snapshot. The authoritative atomic claim is checked
    // again by the send transaction; this avoids even generating a repeat.
    const shared=flow.claims??=(await local().get('xAssistantReplyClaimsV1')).xAssistantReplyClaimsV1?.[owner]||{};
    for(const [id,rec] of Object.entries(db.records)){
      const r=shared[id]?.receipt;
      if(rec?.status==='unknown'&&rec.reasonCode==='PENDING_TARGET_READBACK'&&shared[id]?.status==='confirmed'&&r?.evidence==='target_readback'&&r.parentId===id)
        db.records[id]={...rec,status:'confirmed',receipt:r,reasonCode:null,reason:null,at:Date.now()};
    }
    const quota=options.postQuota?globalThis.XAssistantReplyQuota:null;
    const followerCandidate=row=>!!quota&&D.ownFollowerComment?.(row,owner,options.rootId)===true;
    const ordinaryLimitExcluded=new Set();
    let regularQuotaFull=false;
    const quotaReason=row=>{
      const excluded=regularQuotaFull&&!followerCandidate(row);
      if(excluded)ordinaryLimitExcluded.add(row.id);else ordinaryLimitExcluded.delete(row.id);
      return excluded?'post_reply_limit':null;
    };
    const ownPostWindow=allOwnComments||!!quota;
    const rootExpired=()=>ownPostWindow&&!P.inOwnPostWindow(options.rootPostedAt);
    const assertRootFresh=()=>{if(rootExpired())throw new T.TaskError('ROOT_REPLY_WINDOW_EXPIRED','原帖已超过 48 小时，未发送');};
    const historical=()=>{
      const roots=db.quotaHistory??={};
      const oldIds=(D.replyIndex?.(options.rootId,owner)||[]).filter(({id})=>
        P.confirmed(db.records[id],processed[id])||shared[id]?.status==='confirmed'||
        P.uncertain(db.records[id],processed[id])||['unknown','in_flight'].includes(shared[id]?.status)).map(({id})=>id);
      return roots[options.rootId]=[...new Set([...(roots[options.rootId]||[]),...(D.ownReplyTargets?.(options.rootId,owner)||[]),...oldIds])]
        .filter(id=>!(shared[id]?.rootId===options.rootId&&shared[id]?.followerExempt===true)).slice(0,quota.LIMIT);
    };
    const atQuota=()=>quota&&quota.used(options.rootId,db.records,shared,historical()).size>=quota.LIMIT;
    const quarantined=id=>P.uncertain(db.records[id],processed[id])||['unknown','in_flight'].includes(shared[id]?.status);
    // Reply ordering context: who we have already answered (across every post) and how recently.
    // Built from this account's own confirmed-reply ledger; refreshed as replies are confirmed.
    const people=flow.people??=(()=>{
      const book=new Map(),since=Date.now()-86400000;
      for(const rec of Object.values(db.records)){
        if(rec?.status!=='confirmed'||typeof rec.author!=='string')continue;
        const key=rec.author.toLowerCase(),entry=book.get(key)||{n:0,recent:0};
        entry.n++;if(rec.at>=since)entry.recent++;book.set(key,entry);
      }
      return book;
    })();
    const priority=()=>({now:Date.now(),owner:owner.slice(1),known:handle=>people.get(handle),
      // Only a reply to one of our own replies counts; a comment on the original post is already the top tier.
      parentAuthor:row=>{const parent=D.threadIdentity?.(row.id)?.parent,info=parent&&D.threadIdentity?.(parent);return info&&info.id!==info.root?info.author||null:null;}});
    const strict=options.countWindow48===true;
    const turns=()=>D.branchTurns(options.rootId,owner);
    const catchup=strict&&Number.isFinite(options.catchupSince);
    const times=flow.commentTimes??=new Map();
    const outside=id=>catchup&&times.has(id)&&times.get(id)<options.catchupSince;
    const turnReason=row=>{
      if(!strict)return null;
      if(catchup){
        if(!D.originalPost(options.rootId,owner)||!Number.isFinite(row.at)||row.at<options.catchupSince||row.at>Date.now())return 'outside_window';
      }else if(!Number.isFinite(options.rootPostedAt)||options.rootPostedAt<Date.now()-48*3600000||options.rootPostedAt>Date.now())return 'outside_window';
      const g=turns().byId.get(row.id);
      if(!g?.complete)return 'branch_unverified';
      if(g.latestAuthor===owner.slice(1))return 'own_latest';
      return g.latestId===row.id&&g.latestAuthor===row.author.toLowerCase()?null:'superseded';
    };
    const currentTurn=row=>{guard();assertRootFresh();if(turnReason(row))throw new T.TaskError('BRANCH_CHANGED','分支最新发言已变化，未发送');};
    const duplicateSkipped=id=>db.records[id]?.status==='duplicate_skipped'||shared[id]?.status==='duplicate_skipped';
    const bodyMention=row=>mentionsOnly&&D.nativeMention?.(row.article,owner)===true;
    const mentionReason=row=>mentionsOnly&&(!P.inMentionWindow(row.at,Date.now())?'outside_window':
      blueOnly&&!D.blueVAuthor?.(row.article,row.author)?'not_blue_v':null);
    const modelSkipped=id=>{
      const rec=db.records[id];
      return rec?.status==='skipped'&&(rememberModelSkip&&rec.modelDecision===true||
        (allOwnComments||quota)&&rec.followerModelDecision===true);
    };
    const reasonFor=row=>mentionReason(row)||turnReason(row)||(duplicateSkipped(row.id)?'platform_duplicate':null)||(catchup&&db.records[row.id]?.status==='skipped'&&db.records[row.id].reasonCode!=='context_unavailable'?'needs_review':null)||((strict||allOwnComments||mentionsOnly)&&shared[row.id]?.status==='confirmed'?'already_replied':null)||(quarantined(row.id)?'unknown_send':options.rootId&&retries[row.id]?.nextAt>Date.now()?'retry_later':P.reason(!row.addressed&&bodyMention(row)?{...row,addressed:true}:row,{account:owner,now:options.threadPath?Date.now():until,until:options.threadPath?Date.now():until,record:db.records[row.id],prior:processed[row.id],attempted}))||
      (D.hasOwnReply?.(row.id,owner)?'already_replied':null)||(D.replyVideoOnly?.(row)?'video_post':null)||
      (modelSkipped(row.id)?'model_skip':null)||
      quotaReason(row);
    const hasBranch=row=>strict&&!Number.isInteger(row.replyCount)||row.replyCount>0||!!view?.[row.id]&&(view[row.id].pending||!Number.isInteger(row.replyCount)||row.replyCount!==view[row.id].observedBranchCount)||
      !Number.isInteger(row.replyCount)&&!!D.loadedBranchIds?.(row.id,options.rootId)?.length;
    const observe=row=>{
      const reason=reasonFor(row);
      const held=db.records[row.id];
      if(reason==='retry_later'&&held?.status==='deferred'&&held.retryAt>Date.now())
        stats.recheckAt=Math.min(stats.recheckAt??Infinity,held.retryAt);
      if(catchup&&Number.isFinite(row.at))times.set(row.id,row.at);
      seenHere.add(row.id);
      if(options.threadPath){if(D.directChildOf(row.id,viewId))directSeen.add(row.id);if(hasBranch(row))branchIds.add(row.id);}
      if(!observed.has(row.id)){
        observed.add(row.id);stats.seen++;
        if(reason)stats.excluded[reason]=(stats.excluded[reason]||0)+1;
      }
      return reason;
    };
    // Terminal branch fingerprints contain IDs, ownership and child counts only.
    // A sparse repaint may omit old descendants: never delete them or send from this cache.
    const branchBook=strict&&options.rootId?((db.branchIndex??={})[options.rootId]??={}):null;
    let cachedTurns=null,cachedIndex=null;
    const indexedBranches=()=>{const live=turns();if(cachedTurns===live)return cachedIndex;
      cachedTurns=live;cachedIndex=new Map();
      for(const r of D.replyIndex?.(options.rootId,owner)||[]){const b=live.byId.get(r.id)?.branchId;
        if(!b)continue;if(!cachedIndex.has(b))cachedIndex.set(b,[]);
        cachedIndex.get(b).push(r);
      }return cachedIndex;};
    const sealed=id=>{
      const g=turns().byId.get(id),old=branchBook?.[g?.branchId];if(!old||turns().orphans.length)return false;
      const rows=indexedBranches().get(g.branchId);
      return rows?.length>0&&rows.every(r=>old.ids[r.id]?.parent===r.parent&&old.ids[r.id].author===r.author&&
        Number.isSafeInteger(r.count)&&old.ids[r.id].count===r.count);
    };
    const saveSeals=()=>{
      if(!branchBook||!D.replyIndex)return;
      for(const g of turns().groups){
        if(!g.complete||!(g.latestAuthor===owner.slice(1)||duplicateSkipped(g.latestId)||
          shared[g.latestId]?.status==='confirmed'||P.confirmed(db.records[g.latestId],processed[g.latestId])))continue;
        const entries=indexedBranches().get(g.branchId);
        if(entries?.length&&entries.every(r=>Number.isSafeInteger(r.count)&&r.count>=0))
          branchBook[g.branchId]={latest:g.latestId,ids:Object.fromEntries(entries.map(r=>[r.id,{parent:r.parent,author:r.author,count:r.count}]))};
      }
    };
    const unreadBranch=row=>{
      if(!hasBranch(row)||visitedBranches.has(row.id))return false;
      if(strict){
        const g=turns().byId.get(row.id);
        if(!g?.complete)return !sealed(row.id);
        if(g.latestAuthor===owner.slice(1)||settled(g.latestId)||attempted.has(g.latestId))return false;
        return !!D.inBranch?.(g.latestId,row.id,options.rootId);
      }
      const cached=view?.[row.id];
      if(cached?.pending===false&&cached.rootId===options.rootId&&Number.isInteger(row.replyCount)&&
        Number.isInteger(cached.observedBranchCount)&&row.replyCount===cached.observedBranchCount)return false;
      const descendants=D.loadedBranchIds?.(row.id,options.rootId);
      return !(descendants?.length&&descendants.filter(id=>D.directChildOf(id,row.id)).length>=row.replyCount&&descendants.every(id=>observed.has(id)));
    };
    const probeCandidate=()=>globalThis.XAssistantWorkspace?.openStatusTarget&&unboundReplies().find(r=>{
      if(probed.has(r.id)||r.author.toLowerCase()===owner.slice(1)||r.article.isConnected===false||r.article.closest?.('[hidden],[inert],[aria-hidden="true"]'))return false;
      const box=r.article.getBoundingClientRect?.();return box?.height>0&&box.bottom>0&&box.top<innerHeight;
    });
    const save=async()=>{
      const latest=await read();latest[owner]=db;await local().set({[KEY]:latest});
    };
    const patch=value=>api.runtime('notifications','patch',{runId,patch:value});
    const issue=(code,message,row)=>({code,message,targetId:row.id});
    const progress=(step,options)=>globalThis.XAssistantWorkspace?.progress?.(step,options);
    const guard=()=>{
      T.check(signal,deadline);
      globalThis.XAssistantWorkspace?.check(signal);
      if(D.account()!==owner)throw new T.TaskError('ACCOUNT_CHANGED','账号变化，停止通知回复');
    };
    const guardPage=()=>{
      guard();
      if(location.pathname.toLowerCase()===workPath.toLowerCase())return;
      // A navigation is a batch boundary, not permission to reply on another page.
      // Do not hand off to a driver that might dismiss a newly opened user draft.
      if(D.dialogs().length)throw Object.assign(new T.TaskError('CLEANUP_FAILED','页面已切换且存在弹窗，请先处理'),{preserveDrafts:true});
      if([...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim()))throw Object.assign(new T.TaskError('RESIDUAL_DRAFT','页面已切换且存在未发送草稿，请先处理'),{preserveDrafts:true});
      throw new T.TaskError('PAGE_CHANGED','通知页面已变化');
    };
    const returnedUnsent=error=>{
      if(!options.rootId||error.code!=='TARGET_SKIPPED_UNSENT'||error.returnedToSource!==true||
        error.submitted!==false||error.confirmed!==false||error.stopTargetVisit||error.preserveDrafts||
        error.cause?.preserveDrafts||error.cause?.cause?.preserveDrafts)return false;
      guardPage();return true;
    };
    // Carry the send deadline across originals and full document navigation,
    // without holding an exhausted thread open just to consume its cooldown.
    flow.nextReplyAt=Math.max(flow.nextReplyAt||0,db.nextReplyAt||0);
    const waitReplyGap=async(ahead=0)=>{
      const resumeAt=flow.nextReplyAt-ahead;
      while(Date.now()<resumeAt){
        guardPage();report('下一条 · '+((flow.nextReplyAt-Date.now())/1000).toFixed(1)+' 秒');
        await T.sleep(Math.min(document.hidden?15000:200,resumeAt-Date.now()),signal,deadline);
      }
      guardPage();
    };
    // Scoped to read-only observation of this exact original. Always release before
    // any candidate generation, action permit, click, editor or receipt handling.
    const readDetail=async work=>{
      guardPage();
      const release=D.beginDetailRead({id:viewId,path:workPath,runId,signal});
      try{return await work();}finally{release();}
    };
    // After the usual wait, allow two short paint windows on a visible page.
    // A late card still goes through the normal scan and all eligibility checks.
    let cardWaits=0;
    const waitForCards=()=>readDetail(async()=>{
      if(!cardWaits&&!atBottom())window.scrollBy(0,Math.max(400,innerHeight*.6));
      while(cardWaits<3){
        const extra=cardWaits++>0;
        const timeout=Math.min(extra?jitter(2000,3000):jitter(4000,6000),
          deadline-Date.now(),strict?flow.sliceStartedAt+90000-Date.now():Infinity);
        if(timeout<=0){guardPage();break;}
        const event=await waitPage(()=>{
          guardPage();
          if(extra){
            if(document.hidden!==false||rootExpired()||empty()||rootRow()?.replyCount===0)return 'defer';
            if(D.dialogs().length||document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||
               [...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim())||
               [...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length))
              throw Object.assign(new T.TaskError('RESIDUAL_DRAFT','页面出现弹窗或草稿，停止等待并保留现场'),{preserveDrafts:true});
          }
          return scanRows().some(r=>r.id!==options.rootId)||(!extra&&expansion())?'ready':null;
        },{signal,deadline,timeout});
        if(event)return event==='ready';
        if(document.hidden!==false)break;
      }
      return false;
    });
    // A pixel is only a positioning hint. Resume requires the same native
    // comment identity in the verified view; never persist DOM nodes or "seen".
    const normalize=D.normalize||((text)=>String(text||'').trim());
    const visible=row=>{const box=row.article?.getBoundingClientRect?.();return row.article?.isConnected&&box?.height>0&&box.bottom>0&&box.top<innerHeight;};
    const snapshot=row=>{
      const native=D.threadIdentity?.(row.id);
      return native?.id===row.id&&native.root===options.rootId&&native.author===row.author.toLowerCase()?
        {id:row.id,author:native.author,parent:native.parent||null,time:row.time,text:row.text,clipped:!!row.clipped,imageUrls:row.imageUrls||[]}:null;
    };
    const nativeView=()=>{
      const native=D.threadIdentity?.(viewId);
      return native?.root===options.rootId&&D.originalPost?.(options.rootId,owner)&&
        workPath.toLowerCase()==='/'+native.author+'/status/'+viewId;
    };
    const matchCursor=saved=>{
      if(!saved?.anchor||!nativeView())return null;
      const a=saved.anchor,matches=scanRows().filter(r=>{
        const n=D.threadIdentity?.(r.id);
        return visible(r)&&r.id===a.id&&r.author.toLowerCase()===a.author&&r.time===a.time&&n?.root===options.rootId&&n.author===a.author&&n.parent===a.parent&&
          (normalize(r.text)===normalize(a.text)||a.clipped&&normalize(r.text).startsWith(normalize(a.text)))&&
          JSON.stringify(r.imageUrls||[])===JSON.stringify(a.imageUrls||[]);
      });
      return matches.length===1?matches[0]:null;
    };
    const position=row=>{const value=snapshot(row);return value?{anchor:value,scrollY:window.scrollY}:null;};
    const restoreCursor=async saved=>{
      if(!saved?.anchor||!nativeView())return false;
      if(matchCursor(saved))return true;
      if(!Number.isFinite(saved.scrollY)||saved.scrollY<0)return false;
      return !!await readDetail(async()=>{
        window.scrollTo({top:saved.scrollY,behavior:'instant'});
        return waitPage(()=>{guardPage();return matchCursor(saved);},{signal,deadline,timeout:jitter(2500,4000)});
      });
    };
    const seekCursor=async saved=>{
      if(await restoreCursor(saved))return true;
      if(!nativeView())return false;
      seeking={anchor:saved.anchor,scrollY:saved.scrollY};boundView=true;seekPending=true;
      const prior=cursor?.seek?.target?.anchor?.id===saved.anchor.id?cursor.seek.position:null;
      if(prior&&!matchCursor(prior))await restoreCursor(prior);
      // Reopening a detail may discard its pagination cache. Keep the old
      // frontier and load native pages, never relabel a shallower pixel as it.
      let stalled=false;
      for(let page=0;page<6;page++){
        guardPage();if(matchCursor(saved)){seeking=null;seekPending=false;return true;}
        const before=new Set(scanRows().filter(visible).map(r=>r.id)),more=expansion();
        const fresh=await readDetail(async()=>{
          if(more){expanded.add(more);more.click();}else window.scrollBy(0,Math.max(600,innerHeight*.8));
          await waitPage(()=>{guardPage();return scanRows().some(r=>visible(r)&&!before.has(r.id));},{signal,deadline,timeout:jitter(2500,4000)});
          return scanRows().filter(r=>visible(r)&&!before.has(r.id)&&snapshot(r));
        });
        trackUnbound();
        for(const row of fresh)if(!reasonFor(row)){
          const queued=position(row);if(queued)retries[row.id]={...queued,nextAt:Date.now()};
        }
        if(matchCursor(saved)){seeking=null;seekPending=false;return true;}
        if(!fresh.length){stalled=true;break;}
        seekAdvanced=true;seekPosition=position(fresh.at(-1));
      }
      retainView=seekAdvanced&&!stalled;
      if(stalled&&atBottom()&&!timelineBusy()&&!expansion(true)){
        const edge=scanRows().filter(visible).at(-1);
        replacementFrontier=edge&&position(edge);
        if(replacementFrontier){
          const retry=retries[saved.anchor.id];
          if(retry&&retry.anchor.text===saved.anchor.text)retry.nextAt=Date.now()+1800000;
          seeking=null;lastTopCheckAt=Date.now();
        }
      }
      return false;
    };
    const obsolete=id=>{if(!strict)return false;const g=turns().byId.get(id);
      return !!g?.complete&&(g.latestAuthor===owner.slice(1)||g.latestId!==id);};
    const settled=id=>duplicateSkipped(id)||outside(id)||obsolete(id)||(strict||allOwnComments)&&shared[id]?.status==='confirmed'||P.confirmed(db.records[id],processed[id])||quarantined(id)||D.hasOwnReply?.(id,owner)||
      modelSkipped(id)||quota&&regularQuotaFull&&ordinaryLimitExcluded.has(id)||
      P.skipBlocks(db.records[id])||
      [owner.slice(1),'grok'].includes(D.threadIdentity?.(id)?.author);
    const remainingBranches=()=>[...new Set([...(cursor?.pendingBranches||[]),...branchIds,
      ...[...pendingBranches].filter(id=>!anchor||D.inBranch?.(id,viewId,options.rootId))])]
      .filter(id=>!visitedBranches.has(id)||pendingBranches.has(id));
    const checkpoint=complete=>{
      if(!view)return {cursorAdvanced:false,resumePending:false};
      saveSeals();
      for(const id of Object.keys(retries))if(settled(id))delete retries[id];
      if(boundView&&location.pathname.toLowerCase()===workPath.toLowerCase()){
        const row=scanRows().filter(visible).at(-1),live=row&&position(row);
        const next=replacementFrontier||(seeking?cursor:resumeAfterDetour||live||cursor);
        const actualCount=rootRow()?.replyCount;
        if(next?.anchor)view[viewId]={...next,path:workPath,rootId:options.rootId,pending:!complete||!Number.isInteger(actualCount),
          lastTopCheckAt,at:Date.now(),retries,pendingBranches:remainingBranches(),
          unboundIds:[...unresolved],
          observedBranchCount:complete&&anchor&&Number.isInteger(actualCount)?actualCount:null,
          seek:seeking?{target:seeking,position:seekPosition||cursor?.seek?.position||null}:null};
      }
      return {cursorAdvanced:!seekPending&&cursorAdvanced,resumePending:!!view[viewId]?.pending||!complete&&!!(Object.keys(retries).length||remainingBranches().length),
        retainView,seekAdvanced,topChecked};
    };
    const sought=new Set();let restoreIndexY=null;
    const readyIds=()=>strict&&!anchor?turns().groups.filter(g=>g.complete&&g.latestAuthor!==owner.slice(1)&&g.latestAuthor!=='grok'&&
      !settled(g.latestId)&&!attempted.has(g.latestId)&&!flow.turnExclusions?.has(g.latestId)&&db.records[g.latestId]?.status!=='skipped'&&
      !(retries[g.latestId]?.nextAt>Date.now())).map(g=>g.latestId):[];
    // The first viewport is often only already-answered or folded branches.
    // Prefer mounting known unanswered leaves before descending into those branches.
    // ID evidence only authorizes scrolling. A send still needs the matching live
    // card, current latest turn, same account and a new atomic claim.
    const seekReady=async rows=>{
      if(!strict||anchor||!nativeView())return false;
      const mounted=new Set(rows.map(r=>r.id)),ids=new Set(readyIds().filter(id=>!mounted.has(id)&&!sought.has(id)));
      if(!ids.size)return false;
      const first=restoreIndexY===null;restoreIndexY??=window.scrollY;
      const qualifies=()=>scanRows().some(r=>ids.has(r.id)&&!reasonFor(r));
      const found=await readDetail(async()=>{
        guardPage();if(first)window.scrollTo({top:0,behavior:'instant'});
        for(let i=0;i<12;i++){
          guardPage();if(qualifies())return true;if(atBottom())break;
          const y=window.scrollY,old=scanRows().filter(visible).map(r=>r.id).join(',');
          window.scrollBy(0,Math.max(600,innerHeight*.8));
          await waitPage(()=>{guardPage();return qualifies()||scanRows().filter(visible).map(r=>r.id).join(',')!==old;},{signal,deadline,timeout:650});
          if(qualifies())return true;if(window.scrollY===y)break;
        }return false;
      });
      for(const id of found?scanRows().filter(r=>ids.has(r.id)).map(r=>r.id):ids)sought.add(id);
      return found;
    };
    const record=async(row,status,extra={})=>{
      db.records[row.id]={...db.records[row.id],...(options.rootId?{rootId:options.rootId}:{}),status,at:Date.now(),commentAt:row.at,author:row.author,...extra};
      await save();
    };
    const report=message=>show(`${message} · 已回复 ${stats.confirmed}，失败 ${stats.failed+stats.aiFailed}`);
    const navigate=async(path,allowExpired=false)=>{
      const timeLimit=allowExpired?Infinity:deadline;
      if(D.dialogs().length)throw new T.TaskError('CLEANUP_FAILED','仍有未处理的回复弹窗');
      if(location.pathname===path)return;
      if([...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim()))throw new T.TaskError('RESIDUAL_DRAFT','页面存在未发送的内联草稿，请先处理');
      if(!['/home','/notifications','/notifications/mentions',owner,workPath].includes(path))throw new T.TaskError('NAVIGATION','不支持的通知导航路径');
      const before=location.pathname;
      // The sidebar can point straight at the last selected notifications
      // tab. Never take that shortcut from a post body, recommendation or URL guess.
      const directMentions=()=>path==='/notifications'&&!options.threadPath&&
        document.querySelector('a[data-testid="AppTabBar_Notifications_Link"][href="/notifications/mentions"]');
      const findLink=()=>{
        if(path===options.threadPath){
          const candidate=primaryRows().find(r=>r.id===options.rootId&&r.author.toLowerCase()===owner.slice(1));
          const stamp=candidate&&D.statusStamp(candidate.article);
          if(!stamp?.link||stamp.id!==options.rootId||stamp.author.toLowerCase()!==owner.slice(1))return null;
          try{const u=new URL(stamp.link.getAttribute('href'),'https://x.com');return u.href.toLowerCase()==='https://x.com'+path.toLowerCase()?stamp.link:null;}catch{return null;}
        }
        const direct=directMentions();
        if(direct&&direct.getAttribute?.('href')==='/notifications/mentions'&&direct.getAttribute('aria-disabled')!=='true'&&
          direct.isConnected!==false&&direct.getClientRects?.().length>0&&(!direct.target||direct.target==='_self')&&
          !direct.closest?.('article,[role="dialog"],[hidden],[inert],[aria-hidden="true"]'))return direct;
        return [...document.querySelectorAll('a[href]')].find(a=>{
          try{const url=new URL(a.getAttribute('href'),'https://x.com');return url.origin==='https://x.com'&&url.pathname.replace(/\/$/,'')===path;}catch{return false;}
        });
      };
      const link=path===options.threadPath?findLink():await waitPage(findLink,{signal,deadline:timeLimit,timeout:3500});
      if(!link)throw new T.TaskError('NAV_LINK_UNAVAILABLE','未找到 X 页面原生链接：'+path+'（来源：'+before+'）');
      const chosen=new URL(link.getAttribute('href'),'https://x.com'),dest=chosen.pathname.replace(/\/$/,'');
      if(dest!==path&&!(path==='/notifications'&&link===directMentions()&&dest==='/notifications/mentions'))throw new T.TaskError('NAV_LINK_UNAVAILABLE','通知入口与请求页不一致');
      await T.sleep(500,signal,timeLimit);
      T.check(signal,timeLimit);if(D.account()!==owner)throw new T.TaskError('ACCOUNT_CHANGED','账号变化');
      globalThis.XAssistantWorkspace?.check(signal);
      if(location.pathname!==before)throw new T.TaskError('PAGE_CHANGED','选择导航时页面已切换');
      if(D.dialogs().length)throw new T.TaskError('CLEANUP_FAILED','导航前出现弹窗，保留原页');
      if([...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim()))throw new T.TaskError('RESIDUAL_DRAFT','页面存在未发送的内联草稿，请先处理');
      if(link.isConnected===false||link!==findLink()||new URL(link.getAttribute('href'),'https://x.com').href!==chosen.href)throw new T.TaskError('NAV_LINK_UNAVAILABLE','X 页面原生链接已更换：'+path);
      progress('进入'+path);
      for(const row of primaryRows())stale.add(row.article);
      globalThis.XAssistantWorkspace?.expectNavigation(chosen.pathname+chosen.search);
      link.click();
      if(!await waitPage(()=>location.pathname.replace(/\/$/,'').toLowerCase()===dest.toLowerCase(),{signal,deadline:timeLimit,timeout:12000}))throw new T.TaskError('NAVIGATION','X 页面未切换到 '+path);
    };
    const finish=async(reason,complete=false,evidence=null)=>{
      if(options.rootId)evidence={...evidence,...checkpoint(complete)};
      db.lastChecked=Date.now();db.nextAt=0;db.cycles++;
      db.lastScan={startedAt,finishedAt:Date.now(),reason,stats,...(evidence?{evidence}:{}),page:location.pathname+(location.search||'')};
      await save();
      report(reason==='THREAD_COMMENTS_FOLDED'?'X 有折叠回复，未展开；保留待补查':reason==='THREAD_COMMENTS_PENDING'?'评论未全部核对，保留待补查':reason==='yield'?'本轮时间已到，未完成评论留待下轮':['exhausted','visible_exhausted'].includes(reason)?'当前可见评论已扫描，下轮继续补查':reason==='scan_limit'?'本轮扫描已达上限，稍后继续':'本轮暂歇：'+reason);
      // Keep the displayed total as a change hint, not proof of complete coverage.
      const actualCount=boundView&&location.pathname.toLowerCase()===workPath.toLowerCase()?rootRow()?.replyCount:null;
      const finalCommentCount=Number.isInteger(actualCount)?actualCount:null;
      return {complete,rest:!complete&&reason!=='yield',reason,stats,finalCommentCount,...(flow.sentTargets?.size?{sentTargets:[...flow.sentTargets]}:{}),...(strict&&!anchor?{waitingTurnIds:readyIds()}:{}),...(evidence?{evidence}:{})};
    };
    const pending=async(code,detail)=>{
      const target=options.rootId||'/notifications/mentions';
      let evidence=null;
      const coverage=['THREAD_COMMENTS_PENDING','THREAD_COMMENTS_FOLDED'].includes(code);
      if(options.rootId&&(coverage||code==='THREAD_ROOT_NOT_READY')){
        const main=primary(),thread=scanRows();
        evidence={rootId:options.rootId,primaryArticles:[...(main?.querySelectorAll('article[data-testid="tweet"]')||[])].filter(a=>!a.closest?.('[role="dialog"]')).length,
          ...(anchor?{branchId:viewId}:{}),threadRows:new Set(thread.map(r=>r.id)).size,seenDirect:directSeen.size,metadataDirect:D.loadedDirectChildren(viewId),
          unboundReplyCards:trackUnbound(),expectedDirect:null,displayedReplies:rootCount};
        // A missing card and missing metadata do not identify a network failure.
        const self=owner.slice(1),loadedIds=D.loadedThreadIds?.(options.rootId)||[];
        evidence.unrenderedIds=loadedIds.filter(id=>!observed.has(id)&&!settled(id)&&D.threadIdentity?.(id)?.author!==self).slice(0,50);
        evidence.renderGap=evidence.threadRows===0;
        evidence.dataState=evidence.unrenderedIds.length?(evidence.threadRows===0?'data_not_rendered':'partially_rendered'):
          (evidence.metadataDirect===0&&evidence.threadRows===0?'no_data':'rendered');
        evidence.hidden=document.hidden===true;
      }
      const label=evidence?.dataState==='data_not_rendered'?'；数据已到、页面未显示，'+evidence.unrenderedIds.length+' 条转提及页补回':
        evidence?.dataState==='partially_rendered'?'；部分评论数据已到未显示，'+evidence.unrenderedIds.length+' 条转提及页补回':
        evidence?.dataState==='no_data'?'；暂未读取到同串评论卡及直接子评论元数据':'';
      const message=target+'：'+detail+(evidence?'（主栏卡 '+evidence.primaryArticles+'，已核对同串评论卡 '+evidence.threadRows+'，已加载直接子评论元数据 '+evidence.metadataDirect+'，待绑定评论卡 '+evidence.unboundReplyCards+'）':'')+label+'；未记为完成';
      // Keep a real item error (especially an unknown send) visible.
      if(!coverage||!(stats.failed||stats.aiFailed))await patch({lastIssue:{code,message,targetId:target}});
      const result=await finish(code,false,evidence);return {...result,detail:message};
    };
    const sample=async(reason)=>({...await finish(reason),sample:true});
    const drainHeldBranch=async branch=>{
      const nested={...options,threadPath:new URL(branch.url).pathname,branchAnchor:branch,
        retryOriginal:true,expectedCommentCount:branch.replyCount,traversalSession:flow};
      for(;;){
        const result=await scanWindow(nested);
        if(result.reason==='page_changed')throw new T.TaskError('PAGE_CHANGED','遍历分支时页面已变化');
        if(result.reason==='trial_sample_unknown')throw Object.assign(new T.TaskError('SEND_UNKNOWN','分支发送结果未知，保留当前页面'),{submitted:true,preserveDrafts:true});
        if(!result.evidence?.retainView||strict)return result;
        if(result.evidence.topChecked)nested.recheckTop=false;
        guard();if(location.pathname.toLowerCase()!==nested.threadPath.toLowerCase())throw new T.TaskError('PAGE_CHANGED','分支阅读位置已变化');
        progress('保留评论分支 · 等待下一批原生分页',{until:Date.now()+30000});
        await T.sleep(30000,signal,deadline);
      }
    };
    guard();if(!options.indexMentions)await save();
    let currentTarget=null;
    try {
      guard();
      await patch({phase:'notification_scan',nextAt:Number.isFinite(deadline)?deadline:null});
      show(mentionsOnly?'检查提及页中尚未回复的消息':'优先检查我的帖子评论 · 逐条判断 · 已成功回复自动略过');
      if(rootExpired())return await finish('post_window_expired',true);
      if(options.threadPath){if(options.retryOriginal)guardPage();else await navigate(workPath);}
      else if(location.pathname!=='/notifications/mentions'){
        if(!(location.pathname.startsWith('/notifications')||location.pathname===workPath))await navigate('/notifications');
        await navigate('/notifications/mentions');
      }
      const shallow=mentionsOnly&&options.shallow===true;
      if(!shallow)await T.sleep(jitter(3000,6000),signal,deadline);
      guard();
      if(options.threadPath){
        const resume=cursor?.pending&&cursor.anchor?cursor:null;
        const topDue=!!resume&&(options.recheckTop||Date.now()-lastTopCheckAt>=1800000);
        const retry=resume&&!topDue&&Object.values(retries).find(r=>r.nextAt<=Date.now());
        let restored=false;
        if(resume&&!topDue){
          const target=cursor.seek?.target||retry||resume;
          if(target.anchor.id!==resume.anchor.id)resumeAfterDetour=resume;
          restored=await seekCursor(target);
          if(seekPending)return await pending('THREAD_COMMENTS_PENDING','正在原生列表定位旧阅读位置，未把浅层页面记为进展');
        }
        if(!restored){
          window.scrollTo({top:0,behavior:'instant'});lastTopCheckAt=Date.now();
          if(topDue)resumeAfterDetour=resume;
          topPass=true;
        }
        await T.sleep(500,signal,deadline);
        progress((anchor?'等待评论分支 ':'等待原创详情 ')+viewId);
        const root=restored?rootRow()||{replyCount:null}:await readDetail(()=>waitPage(()=>{guardPage();return rootRow();},{signal,deadline,timeout:15500}));
        if(!root)return await pending('THREAD_ROOT_NOT_READY','等待 15 秒仍未核对主栏原创帖 ID 与作者');
        if(rootExpired())return await finish('post_window_expired',true);
        const mountedRoot=ownPostWindow&&!anchor?rootRow():null;
        if(mountedRoot&&mountedRoot.at!==options.rootPostedAt)
          return await pending('THREAD_ROOT_NOT_READY','原帖详情时间与原帖索引不一致，未回复');
        boundView=true;
        frontierId=scanRows().filter(visible).at(-1)?.id||frontierId;
        rootCount=Number.isInteger(root.replyCount)?root.replyCount:null;
      }else{
        if(!shallow){
          window.scrollTo({top:0,behavior:'instant'});
          await T.sleep(jitter(3000,6000),signal,deadline);
        }
        progress('等待提及时间线');
        // Only accept a settled first screen on the selected native Mentions
        // tab. Never infer an empty list merely because cards aren't mounted.
        let atTop=false,ready=false;
        const started=Date.now(),limit=started+21500;
        let end=started+16500;
        const readScreen=()=>{
          guardPage();
          if(!mentionsBound()){atTop=false;return false;}
          if(!shallow)return scanRows().length||empty();
          if(!atTop){window.scrollTo({top:0,behavior:'instant'});atTop=true;}
          if(timelineBusy())return false;
          return scanRows().map(r=>r.id).join(',')||(empty()?'empty':'');
        };
        for(let pass=0;pass<2;pass++){
          while(Date.now()<end){
            const paint=await waitPage(readScreen,{signal,deadline,timeout:end-Date.now()});
            if(!paint)break;
            if(!shallow){ready=true;break;}
            // Use the managed wake timer even in a throttled background tab.
            if(end-Date.now()<400)break;
            await T.sleep(400,signal,deadline);
            if(readScreen()===paint&&Date.now()<=end){ready=true;break;}
          }
          if(ready||pass||!shallow||!mentionsBound()||!timelineBusy()||Date.now()>=limit)break;
          guardPage();end=limit;
          progress('提及页仍在加载，等待首屏稳定');
        }
        if(!ready)return await pending('MENTIONS_NOT_READY','提及页尚未显示稳定的列表或明确的空状态');
      }
      if(options.indexMentions&&!options.threadPath){
        // Only sample the native mentions list. No claim, detail visit, AI or send.
        const ids=()=>scanRows().map(r=>r.id).join(',');
        const first=ids();if(first){window.scrollBy(0,Math.max(600,innerHeight*.8));
        await waitPage(()=>{guardPage();return mentionsBound()&&ids()!==first;},{signal,deadline,timeout:1200});}
        guardPage();return {complete:mentionsBound(),reason:'mention_index'};
      }
      if(Number.isFinite(options.collectRootsSince)&&!options.threadPath){
        const hints=new Set();let oldest=Infinity;
        const capture=()=>{
          guardPage();if(!mentionsBound())throw new T.TaskError('PAGE_CHANGED','提及页已变化');
          for(const r of scanRows()){
            if(!Number.isFinite(r.at))continue;
            oldest=Math.min(oldest,r.at);
            if(r.at<options.collectRootsSince||r.at>until||r.author.toLowerCase()===owner.slice(1))continue;
            const n=D.threadIdentity(r.id);
            if(n&&n.id!==n.root&&/^\d{1,20}$/.test(n.root)&&D.ownsOriginal(r.id,owner)===true)hints.add(n.root);
          }
        };
        // Resume by native timestamp and ID, never by a saved pixel alone.
        const checkpoint=options.mentionsCursor;
        if(checkpoint){
          window.scrollTo({top:checkpoint.y,behavior:'instant'});
          if(!await waitPage(()=>{guardPage();return scanRows().some(r=>r.id===checkpoint.id&&r.at===checkpoint.at);},{signal,deadline,timeout:2500}))
            window.scrollTo({top:0,behavior:'instant'});
        }
        const snap=()=>{const list=scanRows().filter(visible),r=list.at(-1);return r?{id:r.id,at:r.at,y:window.scrollY}:null;};
        for(let page=0;page<32;page++){
          capture();const before=snap(),sig=scanRows().map(r=>r.id).join(',');
          if(oldest<options.collectRootsSince&&!timelineBusy()||empty()&&!scanRows().length)return {complete:true,hints:[...hints]};
          const y=window.scrollY;window.scrollBy(0,Math.max(600,innerHeight*.8));
          const changed=await waitPage(()=>{guardPage();return mentionsBound()&&scanRows().map(r=>r.id).join(',')!==sig;},{signal,deadline,timeout:1600});
          if(!changed&&atBottom()&&!timelineBusy()&&window.scrollY===y){capture();return {complete:true,hints:[...hints]};}
          if(!changed&&window.scrollY===y)return {complete:false,hints:[...hints],cursor:before};
        }
        capture();return {complete:false,hints:[...hints],cursor:snap()};
      }
      // Traverse the whole list for direct comments first, then return to the
      // top for remaining addressed replies.
      let directOnly=!options.mentionsOnly&&!options.threadPath,stable=0,last='',emptyReads=0,driftReads=0;
      // An own thread can have more than 100 screens. Capping every pass and
      // restarting at its top strands all later comments forever. Keep reading
      // while fresh work arrives; one empty read yields to the next original.
      if(strict)flow.sliceStartedAt??=Date.now();
      for(let screen=0;options.threadPath||screen<100;screen++){
        guardPage();
        // Refresh nodes after every attempt. X can replace articles after opening a composer.
        for(;;){
          guardPage();
          if(rootExpired())return await finish('post_window_expired',true);
          regularQuotaFull=!!atQuota();
          if(strict&&(stats.confirmed>=3||Date.now()-flow.sliceStartedAt>=90000))
            return await finish('thread_slice',false);
          trackUnbound();
          const rows=P.priorityFirst(scanRows(),priority());
          if(!options.threadPath&&!mentionsBound())return await pending('MENTIONS_NOT_READY','提及页选中状态已变化');
          if(options.threadPath)for(const r of rows){
            if(D.directChildOf(r.id,viewId))directSeen.add(r.id);
            if(hasBranch(r))branchIds.add(r.id);
          }
          let target=null;
          // Only reuse eligibility inside this synchronous snapshot. The next
          // iteration, navigation and pre-submit checks always read live state.
          const reasons=new Map();
          for(const row of rows){
            const reason=observe(row);reasons.set(row,reason);
            if(strict&&['empty','video_post'].includes(reason))(flow.turnExclusions??=new Set()).add(row.id);
            if(!reason&&(!directOnly||row.directComment)){target=row;break;}
          }
          // Persist verified visible siblings before opening the first composer:
          // X can recycle every other card during the round trip. A discovery
          // anchor is not a send claim; all normal checks still run on return.
          if(target&&view&&boundView&&nativeView()){
            let dirty=false;
            if(retries[target.id]?.discoveryOnly){delete retries[target.id];dirty=true;}
            for(const row of rows){
              if(row.id===target.id||!visible(row)||retries[row.id]||(reasons.has(row)?reasons.get(row):reasonFor(row)))continue;
              const pos=position(row);
              if(pos){retries[row.id]={...pos,nextAt:Date.now(),discoveryOnly:true};dirty=true;}
            }
            if(dirty){checkpoint(false);await save();guardPage();}
          }
          if(!target){
            if(await seekReady(rows))continue;
            if(restoreIndexY!==null){
              const y=restoreIndexY;restoreIndexY=null;
              await readDetail(async()=>{guardPage();window.scrollTo({top:y,behavior:'instant'});});
              continue;
            }
            // Addressed cards can arrive before their conversation metadata.
            // Read the exact native detail once to collect proof; never send
            // from this probe or infer membership from "Replying to me".
            const unbound=probeCandidate();
            if(unbound){
              probed.add(unbound.id);progress('只读核对评论归属 '+unbound.id);
              try{
                guardPage();
                const trip=await globalThis.XAssistantWorkspace.openStatusTarget(unbound,{signal,deadline,requireAddressed:true,readOnly:true,threadRootId:options.rootId});
                await waitPage(()=>{guard();return D.inThread(unbound.id,options.rootId);},{signal,deadline,timeout:5000});
                await trip.returnToSource();guardPage();
              }catch(error){
                if(!returnedUnsent(error)){error.stopTargetVisit=true;throw error;}
              }
              continue;
            }
            // A branch whose native children are already fully read needs no
            // second permalink visit. Its own child branches remain queued.
            if(options.threadPath)for(const row of rows){
              if(!branchIds.has(row.id)||visitedBranches.has(row.id))continue;
              if(!unreadBranch(row))visitedBranches.add(row.id);
            }
            const branch=options.threadPath&&rows.find(r=>branchIds.has(r.id)&&!visitedBranches.has(r.id));
            if(branch&&globalThis.XAssistantWorkspace?.openStatusTarget&&D.inBranch){
              visitedBranches.add(branch.id);progress('遍历评论分支 '+branch.id);
              try{
                guardPage();
                const trip=await globalThis.XAssistantWorkspace.openStatusTarget(branch,{signal,deadline,requireAddressed:false,readOnly:true,threadRootId:options.rootId});
                const result=await drainHeldBranch(branch);
                if(!result.complete)pendingBranches.add(branch.id);
                await trip.returnToSource();guardPage();
                if(result.sample)return result;
              }catch(error){
                if(!returnedUnsent(error)){error.stopTargetVisit=true;throw error;}
                pendingBranches.add(branch.id);
              }
              continue;
            }
            // Cooldown gates the next send, not leaving an exhausted thread.
            break;
          }
          const photoTarget=D.replyHasImages?.(target)||target.imageUrls?.length||target.rootPost?.imageUrls?.length;
          const retryPosition=options.rootId&&position(target);
          if(!photoTarget)await waitReplyGap(globalThis.XAssistantReplyPreparation?.PREPARE_AHEAD_MS||0);
          if(rootExpired())return await finish('post_window_expired',true);
          stats.eligible++;currentTarget=target;progress('处理回复 '+target.id);
          report('阿妍正在读取原帖和对话 @'+target.author);
          let generated,trip,needsBodyMention=false;
          const identifiedFollower=followerCandidate(target);
          const validateMention=()=>{
            if(!mentionsOnly)return;
            const article=(blueOnly||needsBodyMention)?D.detailReply?.(target)?.article:null;
            if(!P.inMentionWindow(target.at,Date.now())||blueOnly&&!D.blueVAuthor?.(article,target.author)||
               needsBodyMention&&!D.nativeMention?.(article,owner))throw new T.TaskError('MENTION_CHANGED','提及已变化，未发送');
          };
          try {
              const result=await globalThis.XAssistantReplyEngine.send({
                row:target,account:owner,signal,deadline,requireAddressed:false,detailInline:true,patch,module:'notifications',runId,rootId:options.rootId,postQuota:!!quota,followerCandidate:identifiedFollower,
                ...(mentionsOnly?{scope:'mention'}:{}),
                onHold:async(reason,receipt,text)=>{
                  const unseen=reason==='pending_readback';
                  if(unseen)db.nextReplyAt=flow.nextReplyAt=Math.max(flow.nextReplyAt,Date.now()+globalThis.XAssistantTime.ms('replyGap'));
                  await record(target,unseen?'unknown':'skipped_issue',{rootId:options.rootId,text,receipt:receipt||null,
                    reasonCode:unseen?'PENDING_TARGET_READBACK':reason==='rate_limit'?'RATE_LIMIT':'TEMPORARY_REJECTION',
                    reason:unseen?'已保存原文等待平台回读，不再发送':'平台明确拒绝；本次结束',attempts:(db.records[target.id]?.attempts||0)+1});
                },
                prepareTarget:async()=>{
                  guardPage();
                  currentTurn(target);
                  const live=scanRows().find(r=>r.id===target.id&&r.author.toLowerCase()===target.author.toLowerCase()&&
                    (r.addressed||bodyMention(r))&&!mentionReason(r));
                  if(!live)throw new T.TaskError(mentionsOnly?'MENTION_CHANGED':'TARGET_UPDATED','来源评论或提及已更新');
                  needsBodyMention=mentionsOnly&&!live.addressed;
                  trip=await globalThis.XAssistantWorkspace.openStatusTarget(target,{signal,deadline,requireAddressed:!needsBodyMention,threadRootId:options.rootId});
                },
                prepareReply:async()=>{
                  assertRootFresh();validateMention();
                  generated=await globalThis.XAssistantReplyPreparation.generate({row:target,account:owner,module:'notifications',runId,signal,deadline,notBefore:flow.nextReplyAt,validate:()=>{currentTurn(target);validateMention();}});
                  guard();
                  return generated;
                },
                validate:row=>{currentTurn(row);validateMention();if(row.id!==target.id||!P.inReplyScope(target))throw new T.TaskError('EXPIRED','评论已超出回复范围');},
                onBeforeSubmit:()=>record(target,'in_flight',{text:generated.text,reasonCode:null,reason:null}),
                onDuplicate:receipt=>{
                  db.nextReplyAt=flow.nextReplyAt=Math.max(flow.nextReplyAt,Date.now()+globalThis.XAssistantTime.ms('replyGap'));
                  return record(target,'duplicate_skipped',{receipt,reasonCode:'PLATFORM_DUPLICATE',reason:receipt.message});
                },
                onConfirmed:receipt=>{
                  db.nextReplyAt=flow.nextReplyAt=Math.max(flow.nextReplyAt,Date.now()+globalThis.XAssistantTime.ms('replyGap'));
                  if(strict)(flow.sentTargets??=new Set()).add(target.id);
                  // Count a recovery only when X confirms this exact reply.
                  const recovered=generated?.repaintRecovered===true;
                  if(recovered)stats.repaintConfirmed=(stats.repaintConfirmed||0)+1;
                  return record(target,'confirmed',{receipt,reasonCode:null,reason:null,...(recovered?{repaintConfirmed:true}:{}),...(strict?{rootId:options.rootId,childCountBefore:Number.isSafeInteger(target.replyCount)?target.replyCount:null,childCountAfter:null}: {})});
                }
              });
              if(quota){
                const claim=(await local().get('xAssistantReplyClaimsV1')).xAssistantReplyClaimsV1?.[owner]?.[target.id];
                if(claim)shared[target.id]=claim;
              }
              if(['pending_readback','temporary_rejection'].includes(result?.skipReason)){
                attempted.add(target.id);delete retries[target.id];
                stats.deferred=(stats.deferred||0)+1;currentTarget=null;
                try{if(trip)await trip.returnToSource();guardPage();}catch(error){error.heldReply=true;throw error;}
                report('该条已单独记录，继续下一条');continue;
              }
              if(result?.skipReason==='platform_duplicate'){
                attempted.add(target.id);delete retries[target.id];stats.duplicateSkipped=(stats.duplicateSkipped||0)+1;
                if(trip)await trip.returnToSource();
                guardPage();currentTarget=null;report('X 提示已发过，跳过当前评论');continue;
              }
              if(result?.action==='skip'){
                attempted.add(target.id);
                const skipLabel=result.skippedGenerationError?'AI 生成失败':result.skipReason==='conversation_ended'?'对话已自然结束':result.skipReason==='identity_question'?'身份追问，留给你本人回复':result.skipReason==='needs_owner'?'对方骂得出格，留给你本人处理':result.skipReason==='video_post'?'视频帖已跳过':result.skipReason==='context_unavailable'?'原帖或交流记录未读全':'本条未生成回复';
                if(result.skippedGenerationError){
                  stats.aiFailed++;
                  await record(target,'ai_error',{reasonCode:result.reasonCode||'AI_GENERATION',reason:result.reason||'AI 生成失败'});
                  await patch({lastIssue:issue(result.reasonCode||'AI_GENERATION',result.reason||'AI 生成失败',target)});
                }else{
                  stats.aiSkipped++;
                  if(result.skipReason==='context_unavailable')stats.failed++;
                  const modelDecision=!['context_unavailable','video_post'].includes(result.skipReason);
                  await record(target,'skipped',{reasonCode:result.skipReason||'model_choice',reason:skipLabel,
                    ...(modelDecision&&identifiedFollower?{followerModelDecision:true}:{}),
                    ...(modelDecision&&rememberModelSkip?{modelDecision:true}:{})});
                  // The model never answers whether the account is an AI; surface it for the owner.
                  if(result.skipReason==='identity_question')await patch({lastIssue:issue('IDENTITY_QUESTION','有人问账号是不是 AI，已跳过，请你本人回复 @'+target.author,target)});
                  if(result.skipReason==='needs_owner')await patch({lastIssue:issue('NEEDS_OWNER','@'+target.author+' 骂得出格（家人、咒人或涉性、威胁、仇恨），已跳过，这条请你本人处理',target)});
                }
                if(trip)await trip.returnToSource();
                guardPage();currentTarget=null;
                if(options.rootId){
                  if(result.skippedGenerationError||result.skipReason==='context_unavailable'){
                    if(retryPosition)retries[target.id]={...retryPosition,nextAt:Date.now()+300000};
                  }else delete retries[target.id];
                }
                report(skipLabel+'，未发送');
                continue;
              }
              stats.confirmed++;attempted.add(target.id);
              {const key=String(target.author||'').toLowerCase(),entry=people.get(key)||{n:0,recent:0};entry.n++;entry.recent++;people.set(key,entry);}
              delete retries[target.id];
              await patch({phase:'notification_scan'});
              report('回复已确认');
              if(trip)await trip.returnToSource();
              guardPage();
              if(strict){const seen=scanRows().find(r=>r.id===target.id),rec=db.records[target.id];
               if(rec?.status==='confirmed'&&Number.isSafeInteger(seen?.replyCount)){
                rec.childCountAfter=seen.replyCount;rec.countReadAt=Date.now();await save();
               }
              }
              if(one)return await sample('trial_sample_confirmed');
            } catch(error){
              if(error.heldReply){currentTarget=null;throw error;}
              if(error.duplicateSkipped||db.records[target.id]?.status==='duplicate_skipped'){
                currentTarget=null;await patch({lastIssue:issue(error.code||'RETURN_FAILED',error.message,target)});throw error;
              }
              if(['BRANCH_CHANGED','MENTION_CHANGED'].includes(error.code)&&!error.submitted&&!error.preserveDrafts&&!error.stopTargetVisit){
                if(db.records[target.id]?.status==='in_flight')await record(target,'failed',{reasonCode:error.code,reason:'确认未提交'});
                if(trip){await trip.returnToSource();guardPage();}
                currentTarget=null;attempted.add(target.id);continue;
              }
              if(error.code==='ROOT_REPLY_WINDOW_EXPIRED'&&!error.submitted&&!error.preserveDrafts){
                if(db.records[target.id]?.status==='in_flight')
                  await record(target,'failed',{reasonCode:error.code,reason:'原帖超过 48 小时，确认未发送'});
                if(trip)await trip.returnToSource();
                guardPage();
                await patch({phase:'notification_scan',submittedAt:null});
                return await finish('post_window_expired',true);
              }
              if(error.code==='REPLY_ROOT_LIMIT'){attempted.add(target.id);currentTarget=null;report('原帖非关注者名额已满，继续检查关注者评论');continue;}
              if(error.code==='REPLY_ALREADY_CLAIMED'){
                attempted.add(target.id);currentTarget=null;
                report('该评论已由其他模块处理，跳过重复回复');
                continue;
              }
              if(error.confirmed||P.confirmed(db.records[target.id])){
                error.confirmed=true;error.submitted=true;await patch({lastIssue:issue(error.code||'RETURN_FAILED',error.message,target)});throw error;
              } // confirmed ledger retained even if runtime persistence failed
              if(error.submitted){
                stats.failed++;attempted.add(target.id);
                await record(target,'unknown',{reasonCode:'SEND_UNKNOWN',reason:error.message});
                await patch({phase:'notification_scan',lastIssue:issue('SEND_UNKNOWN',error.message,target)});
                // Do not continue scanning or navigate away from a possibly
                // submitted composer. The row and cross-module claim stay unknown.
                if(/^\/compose\/(?:post|tweet)\/?$/.test(location.pathname)){
                  currentTarget=null;
                  throw Object.assign(new T.TaskError('SEND_UNKNOWN','回复结果未确认，保留编辑页且不会重发：'+error.message),{submitted:true,preserveDrafts:true});
                }
                if(one)return await sample('trial_sample_unknown');
                if(trip||location.pathname!==workPath)throw Object.assign(new T.TaskError('SEND_UNKNOWN','子评论发送结果未知；保留现场，不重发：'+error.message),{submitted:true,preserveDrafts:true});
                report('发送结果不明，跳过当前评论');
              } else if(error.name==='AbortError'||error.code==='YIELD'||error.code==='PAGE_CHANGED'){
                // Reservation may exist, but engine proves no click occurred.
                if(db.records[target.id]?.status==='in_flight')await record(target,'failed',{reasonCode:'INTERRUPTED_BEFORE_SEND',reason:'未提交，留待下轮'});
                throw error;
              } else {
                // Only the engine can prove the unsent claim was released. A
                // generic TARGET_UPDATED can also mean lost thread ownership.
                const snapshotLost=trip&&error.code==='TARGET_UPDATED'&&
                  ['context_changed','context_unavailable','editor_unavailable'].includes(error.snapshotIssue);
                const editorMissing=!trip&&error.code==='TARGET_SKIPPED_UNSENT'&&error.failureKind==='editor_unavailable'&&
                  error.returnedToSource===true&&error.submitted===false&&error.confirmed===false;
                if(editorMissing&&!error.claimReleased)throw error;
                if((snapshotLost||editorMissing)&&error.claimReleased===true&&!error.stopTargetVisit&&
                   !error.preserveDrafts&&!error.cause?.preserveDrafts&&!error.cause?.cause?.preserveDrafts&&
                   !quarantined(target.id)&&!P.confirmed(db.records[target.id],processed[target.id])){
                  const checkClean=()=>{
                    guard();
                    if(D.dialogs().length||document.querySelector('[role="alertdialog"],[data-testid="attachments"],[data-testid="pollCreator"]')||
                       [...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length)||
                       [...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim()))
                      throw Object.assign(new T.TaskError('RESIDUAL_DRAFT','存在草稿或弹窗，保留现场'),{preserveDrafts:true});
                  };
                  checkClean();
                  if(trip)await trip.returnToSource();
                  guardPage();checkClean();
                  if(mentionsOnly&&!mentionsBound())throw new T.TaskError('RETURN_UNVERIFIED','未能核实回到提及页，停止本轮');
                  const reasonCode=editorMissing?'editor_unavailable':error.snapshotIssue;
                  const reason=editorMissing?'回复控件未就绪，未发送':error.message;
                  const retryAt=Date.now()+RECHECK_MS;
                  attempted.add(target.id);
                  if(retryPosition)retries[target.id]={...retryPosition,nextAt:retryAt};
                  stats.deferred=(stats.deferred||0)+1;
                  stats.recheckAt=Math.min(stats.recheckAt??Infinity,retryAt);
                  await record(target,'deferred',{reasonCode,reason,retryAt});
                  await patch({phase:'notification_scan',submittedAt:null,lastIssue:issue('TARGET_SKIPPED_UNSENT',reason+'；该条至少 5 分钟后重新核对',target)});
                  currentTarget=null;report('本条待复查，继续下一条');continue;
                }
                if(error.code==='TARGET_SKIPPED_UNSENT'){
                  if(trip||!returnedUnsent(error))throw error;
                  if(retryPosition)retries[target.id]={...retryPosition,nextAt:Date.now()+300000};
                }
                stats.failed++;attempted.add(target.id);
                if(error.cause?.preserveDrafts||error.cause?.cause?.preserveDrafts)error.preserveDrafts=true;
                const terminal=!!error.preserveDrafts||['ACCOUNT_CHANGED','CLEANUP_FAILED','AUTHOR_BLOCKED'].includes(error.code);
                await record(target,terminal?'skipped_issue':'failed',{reasonCode:error.code||'REPLY_FAILURE',reason:error.message,...(terminal?{attempts:(Number(db.records[target.id]?.attempts)||0)+1}:{})});
                await patch({phase:'notification_scan',lastIssue:issue(error.code||'REPLY_FAILURE',error.message,target)});
                // A generation/pre-click error is not a reason to strand the
                // worker on somebody else's detail. Return only through the
                // already-proven visit, before the supervisor stops this run.
                if(trip&&!terminal&&!error.stopTargetVisit&&!['RESIDUAL_DRAFT','RESIDUAL_POPUP'].includes(error.code)){
                  try{
                    guard();
                    if(document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length))throw new T.TaskError('RESIDUAL_DRAFT','详情存在媒体草稿，保留现场');
                    await trip.returnToSource();guardPage();
                  }catch(back){
                    const failure=new T.TaskError('RETURN_UNVERIFIED',error.message+'；未能安全返回来源页：'+back.message);
                    failure.cause=back;failure.preserveDrafts=true;failure.stopTargetVisit=true;currentTarget=null;throw failure;
                  }
                  currentTarget=null;throw error; // preserve the API error and its recovery policy
                }
                if(error.preserveDrafts||error.stopTargetVisit||trip||['ACCOUNT_CHANGED','CLEANUP_FAILED'].includes(error.code)){currentTarget=null;throw error;}
                report('未发送：'+error.message+'；跳过当前评论');
              }
          }
          currentTarget=null;
        }
        if(options.threadPath){
          if(topPass){topChecked=true;topPass=false;}
          if(resumeAfterDetour){
            const saved=resumeAfterDetour;resumeAfterDetour=null;
            if(await seekCursor(saved)){frontierId=saved.anchor.id;continue;}
            return await pending('THREAD_COMMENTS_PENDING','顶部或待补查评论已处理，正在恢复深层阅读位置');
          }
          if(expanding){
            if(observed.size>expanding.seen)expanded.delete(expanding.node); // X may reuse the same pagination button.
            else if(expanding.node.isConnected&&expanding.node.getClientRects().length)unresolvedFolds.add(expanding.node);
            expanding=null;
          }
          const root=rootRow();if(Number.isInteger(root?.replyCount))rootCount=root.replyCount;
          const beforeReadY=window.scrollY;
          const fresh=await readDetail(async()=>{
            await T.sleep(jitter(600,1500),signal,deadline);
            guardPage();const more=expansion(),scroll=!more&&!atBottom();
            if(more){expanded.add(more);expanding={node:more,seen:observed.size};more.click();}
            else if(scroll)window.scrollBy(0,Math.max(600,innerHeight*.8));
            progress('读取评论与楼中楼 '+options.rootId);
            if(more||scroll)await waitPage(()=>{guardPage();return scanRows().some(r=>!observed.has(r.id))||probeCandidate();},{signal,deadline,timeout:jitter(2500,4000)});
            guardPage();return scanRows().filter(r=>!observed.has(r.id));
          });
          const edge=scanRows().filter(visible).at(-1);
          if(edge&&snapshot(edge)&&edge.id!==frontierId){cursorAdvanced=true;frontierId=edge.id;}
          if(fresh.some(r=>!reasonFor(r)||unreadBranch(r))||probeCandidate())continue;
          fresh.forEach(observe);
          // A loading detail may need more time to paint. Never refresh or rewind.
          const unseen=[...directSeen].filter(id=>!observed.has(id)).length;
          const loaded=anchor?(D.loadedBranchIds?.(viewId,options.rootId)||[]):(D.loadedThreadIds?.(options.rootId)||[]);
          const unread=loaded.filter(id=>!observed.has(id)&&!settled(id)).length;
          const coveredDirect=new Set([...directSeen,...loaded.filter(id=>D.directChildOf(id,viewId)&&settled(id))]).size;
          const unbound=trackUnbound();
          if(catchup&&!atBottom()&&window.scrollY>beforeReadY+4)continue;
          // 灯神 2: one visit reads the whole thread. A screen of already-answered
          // comments is not the end of the thread: keep loading until X shows the
          // real bottom. Only a reader that cannot move at all yields.
          if(options.readToBottom&&(!atBottom()||timelineBusy()||expansion(true))){
            const moved=window.scrollY>beforeReadY+4;
            if(fresh.length){emptyReads=0;driftReads=0;continue;}
            // Scrolling through cards already read this visit (after returning from a reply).
            // 6.5: 后台标签下拉不会触发 X 加载，少试几次就交还；页面真正可见时才深读到底。
            if(moved&&++driftReads<(document.hidden?3:15))continue;
            if(!moved&&++emptyReads<(document.hidden?2:4)){await T.sleep(jitter(1500,3000),signal,deadline);continue;}
          }
          emptyReads=0;driftReads=0;
          // A cursor from a previous visit is not itself unfinished work. When every
          // reported direct branch is accounted for and has a verified terminal turn,
          // stale cursor bookkeeping must not prevent the post-reply recount.
          const proof=catchup&&!anchor&&atBottom()&&!unbound&&!timelineBusy()&&!expansion(true)&&!hasFoldControl()&&!unresolvedFolds.size&&
            Number.isSafeInteger(rootCount)&&turns().orphans.length===0&&turns().groups.length>=Math.max(rootCount,options.expectedCommentCount||0)&&
            turns().groups.every(t=>t.complete&&(t.latestAuthor===owner.slice(1)||outside(t.latestId)||
              !quarantined(t.latestId)&&(duplicateSkipped(t.latestId)||P.confirmed(db.records[t.latestId],processed[t.latestId])||shared[t.latestId]?.status==='confirmed')));
          if(!seenHere.size&&!unbound&&Math.max(rootCount||0,options.expectedCommentCount||0)>0){
            if(cardWaits<3&&await waitForCards())continue;
            return await pending('THREAD_COMMENTS_PENDING','帖上有回复但评论卡仍未加载');
          }
          if(!proof&&(unseen||unread||D.loadedDirectChildren(viewId)>coveredDirect||unbound||[...branchIds].some(id=>!visitedBranches.has(id)))){
            return await pending('THREAD_COMMENTS_PENDING','下拉未发现新的待回复目标，未核对卡片留待下轮，立即检查下一帖');
          }
          if(unresolvedFolds.size||hasFoldControl()||expansion(true))return await pending('THREAD_COMMENTS_FOLDED','仍有折叠回复未展开，留待下轮');
          if(!proof&&!anchor&&pendingBranches.size)return await pending('THREAD_COMMENTS_PENDING','仍有 '+pendingBranches.size+' 个评论分支未读完，保留待补查');
          if(!proof&&(remainingBranches().length||Object.keys(retries).some(id=>!settled(id))))
            return await pending('THREAD_COMMENTS_PENDING','仍有已记录的评论或分支待复查，保留阅读位置');
          if(!atBottom()||timelineBusy())return await pending('THREAD_COMMENTS_PENDING','下拉未发现新的待回复目标，立即检查下一帖');
          // X's displayed count includes our replies and deeper branches. It is
          // informational only, never a direct-child completion target.
          if(strict){
            const g=turns(),groups=anchor?[g.byId.get(viewId)]:g.groups;
            const maxCount=Math.max(rootCount||0,options.expectedCommentCount||0);
            if((!anchor&&g.orphans.length)||catchup&&!anchor&&g.groups.length<maxCount||loaded.length<maxCount||groups.some(t=>!t?.complete))
              return await pending('THREAD_COMMENTS_PENDING','评论计数与已加载分支尚未核齐，不能确定每条评论下最后是谁发言');
            // Never close a root merely because metadata exists. A live candidate must
            // have an outcome, or be an intentional pre-existing policy exclusion.
            if(!anchor&&groups.some(t=>!outside(t.latestId)&&quarantined(t.latestId)&&t.latestAuthor!==owner.slice(1)))
              return await pending('THREAD_COMMENTS_PENDING','最新回复有未核对的发送记录，不重发');
            if(catchup&&!anchor&&groups.some(t=>!outside(t.latestId)&&![owner.slice(1),'grok'].includes(t.latestAuthor)&&
              !duplicateSkipped(t.latestId)&&!P.confirmed(db.records[t.latestId],processed[t.latestId])&&shared[t.latestId]?.status!=='confirmed'))
              return await pending('THREAD_COMMENTS_PENDING','仍有未确认回复的分支，未记入完成基线');
            if(!anchor&&groups.some(t=>!settled(t.latestId)&&!flow.turnExclusions?.has(t.latestId)&&
              !(db.records[t.latestId]?.status==='skipped'&&!['context_unavailable'].includes(db.records[t.latestId].reasonCode))))
              return await pending('THREAD_COMMENTS_PENDING','分支最新外部回复尚未处理');
          }
          if(catchup&&!anchor){
            // The original may have been unmounted at the end of a long thread.
            // Baselines require a post-processing read of the uniquely bound root.
            const count=await readDetail(async()=>{
              if(!rootRow())window.scrollTo({top:0,behavior:'instant'});
              return waitPage(()=>{guardPage();const n=rootRow()?.replyCount;
                return Number.isSafeInteger(n)&&n>=0?{value:n}:null;},{signal,deadline,timeout:4000});
            });
            if(!count)return await pending('THREAD_COMMENTS_PENDING','补回后未读到原帖的准确计数');
            const done=await finish('visible_exhausted',true,{rootId:options.rootId,seenDirect:directSeen.size,seenThread:observed.size,displayedReplies:count.value});
            return {...done,finalCommentCount:count.value};
          }
          return await finish('visible_exhausted',true,{rootId:options.rootId,seenDirect:directSeen.size,seenThread:observed.size,displayedReplies:rootCount});
        }
        const loading=timelineBusy();
        // 浅查只看提及第一屏，不下拉；第一屏没有待回目标就结束本次。
        if(options.shallow&&!options.threadPath){
          if(loading||!mentionsBound()||!scanRows().length&&!empty())return await pending('MENTIONS_NOT_READY','提及第一屏未加载完成');
          return await finish('shallow_exhausted',true);
        }
        const signature=P.priorityFirst(scanRows(),priority()).map(r=>r.id).join(',');
        stable=signature===last?stable+1:0;last=signature;
        if(stable>=(loading?15:3)){
          if(directOnly&&!loading){
            directOnly=false;stable=0;last='';
            show('我的帖子评论已扫描，继续处理其他回复');
            guardPage();window.scrollTo({top:0,behavior:'instant'});
            await T.sleep(500,signal,deadline);continue;
          }
          if(loading||!mentionsBound()||!scanRows().length&&!empty())return await pending('MENTIONS_NOT_READY','主栏仍在加载或缺少提及空状态');
          return await finish('exhausted',true);
        }
        await T.sleep(500,signal,deadline);guardPage();
        window.scrollBy(0,Math.max(600,innerHeight*.8));await T.sleep(1200,signal,deadline);
      }
      return await finish('scan_limit');
    } catch(error){
      if(currentTarget&&['ACCOUNT_CHANGED','CLEANUP_FAILED','RESIDUAL_DRAFT'].includes(error.code)&&!P.confirmed(db.records[currentTarget.id])&&!P.uncertain(db.records[currentTarget.id])){
        stats.failed++;attempted.add(currentTarget.id);
        await record(currentTarget,'skipped_issue',{reasonCode:error.code,reason:error.message,attempts:(Number(db.records[currentTarget.id]?.attempts)||0)+1});
        currentTarget=null;
      }
      // No send is in flight here: the engine propagates unknown sends separately.
      // A user navigation ends only this scan; the independent driver decides when to retry.
      if(!error.stopTargetVisit&&!error.submitted&&!error.confirmed&&['NAV_LINK_UNAVAILABLE','NAVIGATION'].includes(error.code)&&!currentTarget)return await pending(error.code,error.message);
      if(error.code==='PAGE_CHANGED'&&!error.stopTargetVisit&&!error.preserveDrafts&&!error.submitted&&!error.confirmed)return await finish('page_changed');
      if(error.code==='YIELD'||error.name==='YieldError')return await finish('yield');
      db.lastScan={startedAt,finishedAt:Date.now(),reason:error.name==='AbortError'?'stopped':'error',error:error.message,stats,page:location.pathname+(location.search||'')};
      await save();throw error;
    }
  }
  async function scan(options){
    if(activeScan)throw new Error('回帖正在执行，请等待当前窗口结束');
    activeScan=scanWindow(options);
    try{return await activeScan;}finally{activeScan=null;}
  }
  globalThis.XAssistantNotifications={
    scan,alreadyReplied:P.confirmed,isRecent:P.recent,shouldIgnore:author=>author?.toLowerCase()==='grok',
    discardResidual:async()=>{const runtime=await api.runtime('notifications','get');return !['submitting','unknown'].includes(runtime.phase)&&D.dialogs().length===0;},
    async nextAt(account){return(await read())[account.toLowerCase()]?.nextAt||0;}
  };
})();
