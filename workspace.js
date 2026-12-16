// Only background-owned work tabs execute drivers. Ordinary X pages are controls only.
(() => {
 const local=()=>globalThis.XAssistantRuntime?.storage||chrome.storage.local;
 const api=globalThis.XAssistantRuntime,policy=globalThis.XAssistantWorkspacePolicy;
 const P=globalThis.XAssistantServicePolicy,T=globalThis.XAssistantTasks;
 const SERVICE_KEY=P.KEY||'xAssistantManagedServiceV1';
 const SEARCH_KEY='xAssistantFriendSearchV1';
 const drivers=()=>({posting:globalThis.XAssistantPostingDriver,interaction:globalThis.XAssistantInteractionDriver,notifications:globalThis.XAssistantNotificationDriver,followback:globalThis.XAssistantFollowbackDriver});
 const self=()=>globalThis.DengshenXRead?.profile()?.getAttribute('href')?.toLowerCase()||null;
 const error=(code,message)=>Object.assign(Error(message),{code});
 const uncertain=state=>['submitting','unknown','deleting'].includes(state?.phase);
 let tabId=null,assignment=null,service=null,current=null,closed=false,unavailable='',localStatus='idle',lastError=null,searchEnabled=true;
 let epoch=0,dirty=false,refreshTask=null,pollTimer=null,guardTimer=null,blocked=null,reviewFlight=null;
 const workerLabels={posting:'发帖',interaction:'互动',notifications:'回帖',followback:'回关'};
 let titleObserver=null,titleLabel='',nativeTitle='';
 function updateWorkerTitle(){
  const label=!closed&&workerLabels[assignment?.module]||'';
  if(!label){
   titleObserver?.disconnect();titleObserver=null;
   if(titleLabel&&document.title===titleLabel)document.title=nativeTitle;
   titleLabel='';return;
  }
  if(!titleLabel)nativeTitle=document.title;
  titleLabel=label;
  if(!titleObserver&&document.head&&typeof MutationObserver==='function'){
   titleObserver=new MutationObserver(()=>{
    if(!titleLabel||document.title===titleLabel)return;
    nativeTitle=document.title;document.title=titleLabel;
   });
   titleObserver.observe(document.head,{subtree:true,childList:true,characterData:true});
  }
  if(document.title!==titleLabel)document.title=titleLabel;
 }
 const state=()=>({tabId,assignment:assignment?{...assignment}:null,status:localStatus,error:lastError,active:current?.module||null});
 // Heartbeats from another worker must not trigger a poll fan-out on every tab.
 const controlState=s=>{
  const module=assignment?.module||Object.keys(s?.workers||{}).find(m=>s.workers[m].tabId===tabId),w=s?.workers?.[module];
  return JSON.stringify([s?.enabled,s?.account,s?.selected?.[module],w?.tabId,w?.token,w?.status,w?.code,w?.retryAt,s?.trial]);
 };
 function announce(status=localStatus,failure=lastError){
  localStatus=status;lastError=failure;
  window.dispatchEvent(new CustomEvent('x-assistant-workspace-state',{detail:state()}));
 }
 const ownerEntry=()=>assignment&&service?.workers?.[assignment.module];
 function authorized(a=assignment){
  if(!a||!service?.enabled||service.account?.toLowerCase()!==a.account?.toLowerCase())return false;
  if(a.module!=='posting'&&service.selected?.[a.module]!==true)return false;
  const entry=service.workers?.[a.module];
  return entry?.tabId===tabId&&entry.token===a.token;
 }
 function permissionFailure(){
  if(closed||unavailable)return error('WORKSPACE_UNAVAILABLE',unavailable||'工作页面已关闭');
  if(!assignment||!authorized())return error('SERVICE_PAUSED','灯神已暂停或当前工作页归属已变化');
  if(assignment.module==='interaction'){
   const wanted=searchEnabled?'search':'home';
   if(assignment.sourceMode!==wanted||current?.module==='interaction'&&current.assignment.sourceMode!==wanted||assignment.reason==='SOURCE_CHANGED'){
    // Do not treat a coincident manual page/account change as a source switch.
    if(current?.accountReady){try{current.guard.check(location.href,self());}catch(failure){return failure;}}
    return error('SOURCE_CHANGED','互动来源已切换，上一轮收尾后继续');
   }
  }
  const trial=service?.trial;
  if(trial&&(!['interaction','notifications'].includes(assignment.module)||!Number.isFinite(trial.expiresAt)||Date.now()>=trial.expiresAt||trial.pending?.[assignment.module]!==true))return error('SERVICE_PAUSED','单轮诊断已结束或不包含此模块');
  if(!P.isModuleWorking(assignment.module,Date.now()))return error('REST_WINDOW','工作时钟无效，当前模块已暂停');
  if(!assignment.shouldRun)return error('SERVICE_PAUSED',assignment.reason||'当前模块已暂停');
  return null;
 }
 function check(signal){
  if(signal?.aborted)throw new DOMException('任务已停止','AbortError');
  api.assertContext?.();
  const failure=permissionFailure();if(failure)throw failure;
  if(!current)throw error('NO_WORKER_SESSION','当前页面没有受托执行任务');
  if(current.controller.signal.aborted)throw new DOMException('任务已停止','AbortError');
  if(current.token!==assignment.token||current.module!==assignment.module)throw error('WORKER_REPLACED','工作页任务已替换');
  // The sidebar account can arrive after the content script on a fresh worker page.
  // Before it appears, only bounded readiness probes are allowed, never a driver.
  current.guard.check(location.href,current.accountReady?self():(self()||current.account));
  const search=current.nativeSearch;
  if(search&&current.guard.expected()===search.path&&policy.normalize(location.href)===search.path){
   current.nativeSearch=null;
   globalThis.XAssistantEntry.acceptNativeSearch(search);
  }
 }
 function expectNavigation(path){check();current.guard.expectNavigation(path,location.href,self());}
 function beforeNativeSearch(event){
  const session=current,destination=event.destination;
  if(!event.isTrusted||!destination?.sameDocument||!['push','replace','traverse'].includes(event.navigationType)||session?.starting||session?.stopping||
     session?.module!=='interaction'||session.assignment.sourceMode!=='search'||!policy.searchList(location.href))return;
  const target=policy.searchList(destination.url);
  if(!target||target.href===location.href)return;
  try{
   check();
   if(document.querySelector('[role="dialog"],[role="alertdialog"],[data-testid="attachments"],[data-testid="pollCreator"]')||
      [...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim())||
      [...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length))return;
   const entry=globalThis.XAssistantEntry,path=policy.normalize(target.href);
   if(!entry?.snapshotSearchList)return;
   const previous=entry.snapshotSearchList();
   if(session.guard.expectNativeSearch(path,location.href,self()))session.nativeSearch={path,keyword:target.searchParams.get('q'),previous};
  }catch{} // An unrecognized navigation remains subject to the ordinary guard.
 }
 globalThis.navigation?.addEventListener?.('navigate',beforeNativeSearch);
 // A status visit is minted only from the exact, live timestamp link of the
 // selected source card. No synthetic pushState and no broad status allowlist.
 async function openStatusTarget(row,{signal,deadline=Infinity,requireAddressed=false,readOnly=false,threadRootId,ownOriginal=false}={}){
  const D=globalThis.XAssistantDOM,core=globalThis.XAssistantCore;
  check(signal);
  if(!['interaction','notifications'].includes(current.module))throw error('TARGET_MISMATCH','此工作页不处理回复');
  const owner=self(),session=current,sourceHref=location.href,source=policy.normalize(sourceHref),here=()=>policy.normalize(location.href);
  if(row?.homeTimeline)globalThis.XAssistantHomeTimeline?.check(row.homeTimeline);
  const homeTimeline=session.module==='interaction'&&source==='/home'?globalThis.XAssistantHomeTimeline?.capture():null;
  const safe=()=>{T.check(signal,deadline);check(signal);if(current!==session||self()!==owner)throw error('WORKER_REPLACED','工作页归属变化');};
  const clean=()=>{if(D.dialogs().length||[...document.querySelectorAll('[contenteditable="true"]')].some(e=>core.editorText(e).trim())||document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length))throw Object.assign(error('RESIDUAL_DRAFT','当前页有未提交草稿或弹窗，保留现场并停止导航'),{preserveDrafts:true});};
  if(!/^[A-Za-z0-9_]{1,15}$/.test(row?.author)||!/^\d+$/.test(row?.id)||!row?.url)throw error('TARGET_MISMATCH','缺少可核对的目标帖链接');
  const u=new URL(row.url),target=u.pathname;
  if(u.origin!=='https://x.com'||u.search||u.hash||target.toLowerCase()!=='/'+row.author.toLowerCase()+'/status/'+row.id)throw error('TARGET_MISMATCH','目标链接与已选作者或帖子不一致');
  const live=D.relocate(row,owner,requireAddressed);
  if(!live)throw error('TARGET_UPDATED','来源页无法唯一定位原作者、时间和正文都相符的帖子');
  const originalVisit=ownOriginal&&session.module==='notifications'&&source===owner&&
   row.author.toLowerCase()===owner.slice(1)&&D.originalPost?.(row.id,owner);
  if(ownOriginal&&!originalVisit)throw error('TARGET_MISMATCH','原创帖只能从本人资料页的已核验原生卡片进入');
  const sourceRoot=source.match(/^\/([a-z0-9_]+)\/status\/(\d+)$/i);
  const ownThread=session.module==='notifications'&&sourceRoot&&'/'+sourceRoot[1].toLowerCase()===owner;
  const sourceInThread=()=>{
   if(session.module!=='notifications'||!sourceRoot||!/^\d+$/.test(threadRootId||'')||!D.originalPost?.(threadRootId,owner))return false;
   const identity=D.threadIdentity?.(sourceRoot[2]);
   return identity?.id===sourceRoot[2]&&identity.root===threadRootId&&identity.author===sourceRoot[1].toLowerCase()&&
    (identity.id===threadRootId||D.descendantOf?.(identity.id,threadRootId,threadRootId));
  };
  const nestedThread=threadRootId!==undefined&&sourceInThread();
  if(threadRootId!==undefined&&!nestedThread||readOnly&&!ownThread&&!nestedThread&&!originalVisit)
   throw error('TARGET_MISMATCH','只读评论核对必须从本账号原帖或已验证的同串分支进入');
  const sourceScroll=(ownThread||nestedThread||originalVisit)&&Number.isFinite(globalThis.window?.scrollY)?window.scrollY:null;
  clean();
  const wait=(probe,timeout=15000)=>T.waitForPage(()=>{safe();return probe();},{signal,deadline,timeout});
  const detail=()=>{
   if(!readOnly)return D.detailReply(row);
   if(here()!==target||D.dialogs().length)return null;
   const main=document.querySelector('[data-testid="primaryColumn"]');
   const found=main?D.rows(owner).filter(r=>r.article.isConnected&&main.contains(r.article)&&
    r.id===row.id&&r.author.toLowerCase()===row.author.toLowerCase()&&r.time===row.time&&
    (D.detailTextMatches?D.detailTextMatches(row,r.text):D.normalize(r.text)===D.normalize(row.text)||row.clipped===true&&D.normalize(row.text).length>=20&&D.normalize(r.text).startsWith(D.normalize(row.text)))):[];
   // This is a metadata discovery visit, not a reply target/editor permit.
   return found.length===1?{article:found[0].article,dialog:D.detailReply(row)?.dialog||null}:null;
  };
  if(here()===target){
   if(!await wait(detail))throw error(readOnly?'TARGET_NOT_READY':'INLINE_EDITOR_NOT_READY',readOnly?'只读目标帖未核对到相符卡片':'当前目标详情不可核验：'+JSON.stringify(D.detailReply(row,true)));
   return {returnToSource:async()=>{safe();}};
  }
  const links=[...live.article.querySelectorAll('a[href]')].filter(a=>{
   if(!a.isConnected||a.closest('article')!==live.article||a.target&&a.target!=='_self'||!a.querySelector('time'))return false;
   try{const h=new URL(a.href);return h.href===u.href;}catch{return false;}
  });
  if(links.length!==1)throw error('TARGET_UPDATED','来源帖没有唯一可核验的原生时间链接');
  const nav=globalThis.navigation,fromKey=nav?.currentEntry?.key,beforeLength=history.length;
  // Chromium may evict old history entries asynchronously and reindex the
  // retained ones. Keys survive; prove adjacency from one fresh entries read.
  const immediateSource=to=>{
   const entries=nav.entries(),index=entries.findIndex(e=>e.key===to?.key),previous=entries[index-1],targetEntry=entries[index];
   return index>0&&previous.key===fromKey&&Number.isInteger(previous.index)&&previous.index>=0&&
    targetEntry.index===previous.index+1&&to.index===targetEntry.index&&to.url===u.href&&
    targetEntry.url===u.href&&policy.normalize(previous.url)===source;
  };
  const link=links[0];
  // Only undo the untouched, adjacent native visit we witnessed. Notifications
  // additionally need platform metadata for both the owned source and target;
  // addressed text or a foreign status URL alone never authorizes a return.
  const targetInThread=()=>{
   const identity=D.threadIdentity?.(row.id);
   return nestedThread&&sourceInThread()&&identity?.id===row.id&&identity.root===threadRootId&&
    identity.author===row.author.toLowerCase()&&D.inThread?.(row.id,threadRootId);
  };
  const recoverSearch=session.module==='interaction'&&new URL(location.href).pathname==='/search';
  const recoverThread=session.module==='notifications'&&targetInThread();
  // Only an addressed card on the selected Mentions tab can prove this route.
  // Re-check both continuity of the native parent chain and the source on Back.
  const hiddenSource='[hidden],[inert],[aria-hidden="true"],[role="dialog"]';
  const mentionSource=card=>{
   const main=document.querySelector('[data-testid="primaryColumn"]');
   const tab=main?.querySelector('a[role="tab"][aria-selected="true"]');
   return tab?.getAttribute('href')==='/notifications/mentions'&&!tab.closest?.(hiddenSource)&&
    card?.article?.isConnected&&main.contains(card.article)&&!card.article.closest(hiddenSource);
  };
  const mentionIdentity=session.module==='notifications'&&source==='/notifications/mentions'&&requireAddressed&&
   !readOnly&&!threadRootId&&mentionSource(live)&&D.threadIdentity?.(row.id);
  const sameMention=()=>{
   const n=D.threadIdentity?.(row.id);
   return !!n&&n.id===row.id&&n.author===row.author.toLowerCase()&&/^\d+$/.test(n.root)&&
    n.root===mentionIdentity.root&&n.parent===mentionIdentity.parent;
  };
  const recoverMention=!!mentionIdentity&&sameMention();
  const sourceRows=recoverThread?D.rows(owner).filter(r=>r.id===sourceRoot[2]&&r.author.toLowerCase()===sourceRoot[1].toLowerCase()):[];
  const sourceDetailRow=sourceRows.length===1&&D.detailReply(sourceRows[0])?sourceRows[0]:null;
  const canRecover=(recoverSearch||recoverThread||recoverMention)&&fromKey&&
   typeof nav.addEventListener==='function'&&typeof document.addEventListener==='function';
  let firstTargetKey=null,navigationChanged=false,userTouched=false,returning=false,skippedUnsent=false;
  const onEntry=event=>{
   const to=nav.currentEntry;
   if(returning&&event.from?.key===firstTargetKey&&to?.key===fromKey)return;
   if(firstTargetKey||event.from?.key!==fromKey||!to?.key||!immediateSource(to))navigationChanged=true;
   else firstTargetKey=to.key;
  };
  const onTouch=e=>{if(e.isTrusted)userTouched=true;},inputs=['pointerdown','click','keydown','beforeinput','input','change','paste','drop','submit'];
  if(canRecover){nav.addEventListener('currententrychange',onEntry);for(const k of inputs)document.addEventListener(k,onTouch,true);}
  const untouched=()=>{
   safe();clean();
   const hasMedia=[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length)||
    document.querySelector('[data-testid="inline_reply_offscreen"] [data-testid="attachments"],[data-testid="inline_reply_offscreen"] [data-testid="pollCreator"]');
   if(userTouched||navigationChanged||hasMedia)throw Object.assign(error('RETURN_UNVERIFIED','工作页出现手动操作、导航或媒体草稿；保留现场'),{preserveDrafts:true});
   if(recoverThread&&!targetInThread())throw error('TARGET_UPDATED','原生评论或来源分支的原帖归属已变化，保留现场');
   if(recoverMention&&(!sameMention()||document.querySelector('[role="alertdialog"]')))
    throw Object.assign(error('RETURN_UNVERIFIED','提及归属变化或出现弹窗，保留现场'),{preserveDrafts:true});
  };
  const checkedMention=recoverMention&&canRecover;
  const verifyMentionVisit=()=>{
   untouched();
   if(location.href!==u.href||!firstTargetKey||nav.currentEntry?.key!==firstTargetKey||!immediateSource(nav.currentEntry))
    throw Object.assign(error('RETURN_UNVERIFIED','提及详情导航记录已变化，保留现场'),{preserveDrafts:true});
  };
  const emptyControls=d=>d?.target===1&&d.reason==='controls'&&d.editors===0&&d.buttons===0&&d.dialogs===0;
  const loadingDetail=()=>{
   const main=document.querySelector('[data-testid="primaryColumn"]');
   return main?.getAttribute?.('aria-busy')==='true'||
    [...main?.querySelectorAll('[role="progressbar"],[aria-busy="true"]')||[]].some(n=>
     !n.closest(hiddenSource+',[role="alertdialog"],article,form,[contenteditable="true"],[data-testid="inline_reply_offscreen"]'));
  };
  try{
   progress('从已核对时间链接打开目标帖 '+row.id);
   safe();clean();expectNavigation(target);
   const detailLimit=Date.now()+20000;
   link.click();
   let rendered,endTargetRead=null;
   try{
    rendered=await wait(()=>{
     if(here()!==target)return null;
     if(readOnly&&!endTargetRead&&(originalVisit&&D.originalPost?.(row.id,owner)||threadRootId&&D.originalPost?.(threadRootId,owner)&&D.inThread(row.id,threadRootId)))
      endTargetRead=D.beginDetailRead?.({id:row.id,path:target,runId:session.runId,signal});
     return detail();
    });
   }finally{endTargetRead?.();}
   let diagnosis=rendered?null:D.detailReply(row,true)||{reason:readOnly?'readonly_target':'target'};
   // One passive grace only for an exact, still-loading mention. Never click
   // again, renew the navigation permit or extend the original task deadline.
   if(checkedMention&&!rendered&&emptyControls(diagnosis)&&loadingDetail()){
    verifyMentionVisit();
    const grace=Math.min(5000,detailLimit-Date.now());
    if(grace>0){
     const changed=await wait(()=>{
      verifyMentionVisit();
      const d=D.detailReply(row,true);
      return emptyControls(d)?null:d;
     },grace);
     verifyMentionVisit();
     if(changed?.reason==='ready'&&Date.now()<=detailLimit)rendered=detail();
     diagnosis=rendered?null:changed||D.detailReply(row,true);
    }
   }
   if(checkedMention&&rendered)verifyMentionVisit();
   // No sendOnce()/editor operation has run at this point: prepareTarget has
   // not returned. A missing editor by itself never authorizes navigation: the
   // notification source/target proof and untouched native history are required.
   const targetMismatch=diagnosis?.reason==='target'&&diagnosis.cards>0&&diagnosis.target===0;
   const editorMissing=diagnosis?.target===1&&['controls','reply_wrapper','not_adjacent','unbound','not_reply'].includes(diagnosis.reason);
   const failureKind=readOnly||targetMismatch?'target_identity':editorMissing?'editor_unavailable':'detail_unavailable';
   const missingMentionEditor=recoverMention&&emptyControls(diagnosis);
   const recover=!rendered&&canRecover&&firstTargetKey&&nav.currentEntry?.key===firstTargetKey&&
    (recoverMention?missingMentionEditor:targetMismatch||recoverThread&&(editorMissing||readOnly&&diagnosis?.reason==='readonly_target'));
   if(!rendered&&!recover)throw error(readOnly||targetMismatch?'TARGET_NOT_READY':'INLINE_EDITOR_NOT_READY',
    (readOnly||targetMismatch?'真实链接点击后未核对到作者、时间和正文相符的目标卡片':'目标详情回复编辑器未核对通过')+'：'+JSON.stringify(diagnosis));
   const toKey=nav?.currentEntry?.key;
   const cards=recover?[...document.querySelectorAll('[data-testid="primaryColumn"] article[data-testid="tweet"]')]:[];
   let returned=false;
   const sourceMismatch=()=>location.href!==sourceHref?'原来源页地址未恢复':
    !fromKey||nav.currentEntry?.key!==fromKey||nav.currentEntry?.url!==sourceHref?'原来源页历史项未核实':'';
   const notRestored=()=>Object.assign(error('NAVIGATION',sourceMismatch()||'原来源页内容未恢复'),{stopTargetVisit:true});
   const returnToSource=async()=>{
    if(returned)return;
    if(returning)throw notRestored();
    if(recover)untouched();else{safe();clean();}
    if(here()!==target)throw error('PAGE_CHANGED','目标详情已切换，不自动返回');
    // A real Back is safe only if this very click produced the immediate history entry.
    const proven=fromKey?toKey&&nav.currentEntry?.key===toKey&&immediateSource(nav.currentEntry):history.length===beforeLength+1;
    if(!proven)throw error('RETURN_UNVERIFIED','无法证明上一页正是本次来源页，未执行返回');
    progress('返回已核对来源页 '+row.id);
    expectNavigation(source);returning=true;history.back();
    let endRead=null,profileAnchor=null;
    // Back to an owned profile can remount a different window of its virtual
    // list. This proves LIST readiness only; locate() must still verify each
    // subsequent post from scratch. Never apply it to a thread or a mention.
    const remountedProfile=()=>{
     if(!originalVisit||sourceMismatch())return false;
     const before=profileAnchor;profileAnchor=null;
     const columns=[...document.querySelectorAll('[data-testid="primaryColumn"]')].filter(e=>e.isConnected&&!e.closest(hiddenSource));
     if(columns.length!==1)return false;
     const main=columns[0],header=main.querySelector('[data-testid="UserProfileHeader_Items"]');
     const tabs=[...main.querySelectorAll('a[role="tab"][aria-selected="true"]')].filter(a=>!a.closest(hiddenSource));
     if(!header||header.closest(hiddenSource)||tabs.length!==1||tabs[0].getAttribute('href')?.toLowerCase()!==owner||
        main.getAttribute('aria-busy')==='true'||main.querySelector('[data-testid="inline_reply_offscreen"]'))return false;
     const rows=D.rows(owner).filter(r=>r.article.isConnected&&main.contains(r.article)&&!r.article.closest(hiddenSource));
     // A conflicting copy of the original is not a virtualization gap.
     if(rows.some(r=>r.id===row.id))return false;
     const anchor=rows.find(r=>{
      if(r.author.toLowerCase()!==owner.slice(1)||!D.originalPost(r.id,owner))return false;
      const box=r.article.getBoundingClientRect();
      return box.height>0&&box.bottom>0&&box.top<globalThis.innerHeight;
     });
     if(!anchor)return false;
     profileAnchor=before?.id===anchor.id&&before.main===main?before:{id:anchor.id,main,at:Date.now()};
     return Date.now()-profileAnchor.at>=300;
    };
    const sourceReady=(observeOnly=false)=>{
     if(here()!==source||fromKey&&nav.currentEntry?.key!==fromKey)return false;
     if(originalVisit){
      clean();
      if(userTouched||document.querySelector('[role="alertdialog"]'))
       throw Object.assign(error('RETURN_UNVERIFIED','返回主页时出现手动操作或弹窗，保留现场'),{preserveDrafts:true});
      if(sourceMismatch()||!D.originalPost(row.id,owner)||!document.querySelector('[data-testid="primaryColumn"] [data-testid="UserProfileHeader_Items"]'))return false;
     }
     if(nestedThread&&!sourceInThread())throw error('TARGET_UPDATED','返回分支的原帖归属或作者已变化');
     // Back may commit its URL before a hidden React timeline repaints. Let
     // the existing read-only clock render the exact owned source again.
     if(!observeOnly&&(ownThread||nestedThread)&&!endRead)endRead=D.beginDetailRead?.({id:sourceRoot[2],path:source,runId:session.runId,signal});
     if(homeTimeline){
      let restored;try{restored=globalThis.XAssistantHomeTimeline.capture();}catch(e){if(e.code==='TIMELINE_NOT_READY')return false;throw e;}
      if(!restored)return false;
      if(restored.key!==homeTimeline.key)throw Object.assign(error('RETURN_UNVERIFIED','首页已切换到其他时间线，保留已确认结果，不重复回复'),{preserveDrafts:true});
     }
     // History commits before React repaints. A still-mounted reply surface
     // bound to this exact target proves the old detail is still on screen.
     if(recover&&recoverMention){
      untouched();
      return !sourceMismatch()&&cards.length>0&&!cards.some(a=>a.isConnected&&!a.closest(hiddenSource))&&
       mentionSource(D.relocate(row,owner,true));
     }
     if(recover&&recoverSearch){
      untouched();
      // A restored URL and stale detail cards are not evidence of a list repaint.
      const tablist=document.querySelector('[data-testid="primaryColumn"] [role="tablist"]');
      const hidden='[hidden],[inert],[aria-hidden="true"]';
      return cards.length>0&&!cards.some(a=>a.isConnected&&!a.closest(hidden))&&
       !!tablist&&!tablist.closest(hidden)&&!!D.relocate(row,owner,requireAddressed);
     }
     if(recover){
      untouched();
      // React may reuse ancestor cards on Back. The exact native source reply
      // surface we saw before this visit can independently prove the repaint;
      // a route commit or a same-thread descendant card alone cannot.
      const sourceRebound=sourceDetailRow&&D.detailReply(sourceDetailRow);
      if(!sourceRebound&&(!cards.length||cards.some(a=>a.isConnected&&!a.closest('[hidden],[inert],[aria-hidden="true"]'))))return false;
     }
     const old=rendered?.dialog;
     if(old?.isConnected&&!old.closest('[hidden],[inert],[aria-hidden="true"]')){
      const cell=old.closest('[data-testid="cellInnerDiv"]');
      if([...cell?.querySelectorAll('article[data-testid="tweet"]')||[]].some(a=>{
       // React may recycle the target node for a different, verified source card.
       const current=D.post(a,owner);return current?current.id===row.id:a===rendered.article;
      }))return false;
     }
     // X can restore the original at its top instead of the selected comment.
     // Restore our pre-visit position before certifying return; otherwise each
     // child reply restarts traversal and consumes the scan budget again.
     if(sourceScroll!==null&&Math.abs(window.scrollY-sourceScroll)>1){
      if(!observeOnly)window.scrollTo({top:sourceScroll,behavior:'instant'});
      if(Math.abs(window.scrollY-sourceScroll)>1){
       // A restored branch may genuinely shrink. Accept its exact visible source
       // card only at the legal scroll limit, never just a URL or another thread card.
       const viewport=globalThis.innerHeight,maxScroll=Math.max(0,(document.scrollingElement||document.documentElement)?.scrollHeight-viewport);
       const anchor=D.relocate(row,owner,requireAddressed)?.article,box=anchor?.getBoundingClientRect?.();
       const exactEnd=Number.isFinite(maxScroll)&&viewport>0&&sourceScroll>maxScroll&&Math.abs(window.scrollY-maxScroll)<=1&&
        !!anchor?.isConnected&&!!document.querySelector('[data-testid="primaryColumn"]')?.contains(anchor)&&
        !anchor.closest?.('[hidden],[inert],[aria-hidden="true"],[role="dialog"]')&&box?.height>0&&box.bottom>0&&box.top<viewport;
       return exactEnd||remountedProfile();
      }
     }
     if(originalVisit){
      const card=D.relocate(row,owner,false)?.article;
      return !!(card?.isConnected&&document.querySelector('[data-testid="primaryColumn"]')?.contains(card)&&!card.closest(hiddenSource))||remountedProfile();
     }
     const restoredRow=D.relocate(row,owner,requireAddressed),primary=recover&&recoverThread?document.querySelector('[data-testid="primaryColumn"]'):null;
     if(restoredRow&&(!recover||!recoverThread||restoredRow.article?.isConnected&&primary?.contains(restoredRow.article)&&
      !restoredRow.article.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]')))return true;
     const root=source.match(/^\/([a-z0-9_]+)\/status\/(\d+)$/i),rows=D.rows(owner);
     if(recover&&recoverThread){
      return !!primary&&rows.some(r=>r.article?.isConnected&&primary.contains(r.article)&&
       !r.article.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]')&&
       (r.id===root[2]&&r.author.toLowerCase()===root[1].toLowerCase()||D.descendantOf?.(r.id,root[2],threadRootId)));
     }
     if(root)return rows.some(r=>r.id===root[2]&&r.author.toLowerCase()===root[1].toLowerCase()||
      ownThread&&D.inThread?.(r.id,root[2])||nestedThread&&D.descendantOf?.(r.id,root[2],threadRootId));
     return !!(rows.length&&document.querySelector('[data-testid="primaryColumn"] [role="tablist"]'));
    };
    const returnLimit=Date.now()+20000;
    let restored;
    if(originalVisit)for(const k of inputs)document.addEventListener(k,onTouch,true);
    try{
     restored=await wait(sourceReady);
     // Only the exact original entry may get one passive repaint grace period.
     // No second Back, scroll, new read clock or change to the task deadline.
     if(!restored&&session.module==='notifications'&&!sourceMismatch()){
      safe();clean();
      const grace=Math.min(5000,returnLimit-Date.now());
      if(grace>0){
       const observe=()=>{
        safe();
        if(sourceMismatch())throw notRestored();
        clean();return sourceReady(true);
       };
       // A hidden profile may have no more DOM mutations after the first
       // paint. Use the existing managed clock for the second stability read.
       restored=originalVisit&&document.hidden?
        await T.waitFor(observe,{signal,deadline,timeout:grace,interval:400}):await wait(observe,grace);
      }
     }
    }finally{
     endRead?.();
     if(originalVisit)for(const k of inputs)document.removeEventListener(k,onTouch,true);
    }
    if(!restored){
     const failure=notRestored();
     // This is NOT proof of a restored list or permission to act on a card.
     // Only a settled read-only visit may yield to a new profile scan.
     if(originalVisit&&!recover&&!sourceMismatch()&&!userTouched&&!document.querySelector('[role="alertdialog"]')){
      safe();clean();
      failure.profilePaintPending=true;
     }
     throw failure;
    }
    returned=true;
   };
   if(recover){
    await returnToSource();skippedUnsent=true;
    throw Object.assign(error('TARGET_SKIPPED_UNSENT','目标详情未核对通过，未编辑、未发送；已核实返回原来源页，暂时跳过。核对结果：'+JSON.stringify(diagnosis)),
     {submitted:false,confirmed:false,returnedToSource:true,failureKind});
   }
   return {returnToSource};
  }catch(e){if(!skippedUnsent)e.stopTargetVisit=true;throw e;}
  finally{if(canRecover){nav.removeEventListener('currententrychange',onEntry);for(const k of inputs)document.removeEventListener(k,onTouch,true);}}
 }
 function beginComposer(){check();return current.guard.beginComposer();}
 function canCleanComposer(){
  if(!current)return false;
  // A normal stop/rest boundary may still clean our own draft. A different page/account may not.
  try{current.guard.check(location.href,self());return true;}catch{return false;}
 }
 let pausedInteractionDetail=null; // Exact managed detail entry; never persisted across page loads.
 function validStartRoute(a){
  const path=location.pathname.toLowerCase(),account=a.account.toLowerCase();
  if(a.module==='followback')return P.isFollowbackPage(location.href,account);
  if(a.module==='posting')return path==='/home';
  if(a.module==='interaction'){
   const paused=pausedInteractionDetail;pausedInteractionDetail=null;
   const route=new URL(location.href);
   // Both lists belong to this managed tab. The newly bound list is entered
   // (and its content checked) before any candidate can be considered.
   return (path==='/home'&&!route.search||path==='/search'&&!!route.searchParams.get('q')&&['','top','live'].includes(route.searchParams.get('f')||''))||!!(paused&&paused.token===a.token&&paused.url===location.href&&paused.key===globalThis.navigation?.currentEntry?.key&&
    !document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')&&![...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length));
  }
  return path===account||path==='/notifications'||path.startsWith('/notifications/')||new RegExp('^'+account+'/status/\\d+$').test(path);
 }
 function normalizeFailure(value,extra={},fallback='WORKER_ERROR'){
  const source=value&&typeof value==='object'?value:{message:typeof value==='string'?value:''},chain=[extra];
  for(let e=source;e&&chain.length<7;e=e.cause)chain.push(e);
  const codes=chain.map(e=>e.code).filter(code=>typeof code==='string'&&code);
  // A wrapper cannot erase a nested unknown send, draft, account or auth boundary.
  const safety=['SEND_UNKNOWN','UNKNOWN','SUBMITTING','ACCOUNT_CHANGED','ACCOUNT_MISMATCH','RESIDUAL_DRAFT','RESIDUAL_POPUP','CLEANUP_FAILED','PAGE_CHANGED','AUTH','AUTH_FAILED','UNAUTHORIZED','FORBIDDEN','MISSING_KEY','LOGIN_REQUIRED'];
  const code=safety.find(code=>codes.includes(code))||codes[0]||(source.name==='AbortError'?'ABORTED':fallback);
  const statuses=chain.map(e=>e.httpStatus??e.status).filter(n=>Number.isInteger(n)&&n>=100&&n<=599);
  const httpStatus=statuses.includes(429)?429:statuses[0],retryAt=Math.max(-Infinity,...chain.map(e=>e.retryAt).filter(Number.isFinite));
  return Object.assign(error(code,source.message||extra.message||'任务意外停止，请查看工作页'),{
   submitted:chain.some(e=>e.submitted===true),confirmed:chain.some(e=>e.confirmed===true),
   ...(chain.some(e=>e.preserveDrafts===true)?{preserveDrafts:true}:{}),
   ...(httpStatus?{httpStatus}:{}),...(Number.isFinite(retryAt)?{retryAt}:{})});
 }
 async function report(a,status,failure=null,run=null){
  if(!a)return;
  if(failure)failure=normalizeFailure(failure);
  return api.call({kind:'WORKER_REPORT',module:a.module,token:a.token,status,
   ...(failure?{error:failure.message||String(failure),code:failure.code||'WORKER_ERROR',
    submitted:!!failure.submitted||uncertain(run),confirmed:!!failure.confirmed,
    ...(failure.preserveDrafts?{preserveDrafts:true}:{}),
    ...(failure.httpStatus?{httpStatus:failure.httpStatus}:{}),...(Number.isFinite(failure.retryAt)?{retryAt:failure.retryAt}:{})}:{})});
 }
 const normalStop=failure=>['REST_WINDOW','SERVICE_PAUSED','SOURCE_CHANGED','WORKER_REPLACED','SERVICE_DISABLED','MODULE_DISABLED','OUTSIDE_WORKING_HOURS','OUTSIDE_WINDOW'].includes(failure?.code);
 async function stopSession(session,{failure=null,reason='当前模块已暂停',preserveDrafts=true,reportState=true}={}){
  if(current!==session)return;
  if(session.stopping)return session.stopPromise;
  session.stopping=true;session.controller.abort();announce('stopping',failure?.message||null);
  session.stopPromise=(async()=>{
   let stopFailure=null;
   try{
    // Abort readiness/preflight now, but let a submitted transaction settle its bounded receipt.
    const settled=await Promise.allSettled([drivers()[session.module].stop({preserveDrafts,reason}),session.task,session.driverPromise]);
    if(settled[0].status==='rejected')stopFailure=settled[0].reason;
    if(drivers()[session.module].isRunning())await drivers()[session.module].stop({preserveDrafts,reason});
   }catch(e){stopFailure=e;}
   let run=null;try{run=await api.runtime(session.module,'get');}catch{}
   // A failed final runtime write must not leave an invisible active owner behind.
   // Only repair our own run; never stop a replacement that appeared while awaiting cleanup.
   if(session.driverInvoked&&run?.active&&run.owner===tabId&&(!session.runId||run.runId===session.runId)){
    try{await api.runtime(session.module,'stop',{runId:run.runId});run=await api.runtime(session.module,'get');if(!run?.active&&!drivers()[session.module].isRunning())stopFailure=null;}
    catch(e){stopFailure=e;}
    if(run?.active)stopFailure=error('STOP_FAILED','当前任务的停止状态未确认，请查看工作页');
   }
   let result=stopFailure&&(!failure||normalStop(failure)||failure.name==='AbortError')?stopFailure:failure||stopFailure;
   if(uncertain(run))result=normalizeFailure(Object.assign(error('SEND_UNKNOWN',session.module==='followback'?'上次回关结果未知，请核对关注状态，不会自动重试':'上次发送结果未知，请先核对平台记录'),{submitted:true,cause:result}));
   const ordinary=!result||normalStop(result)||result.name==='AbortError';
   if(ordinary&&result?.code==='SOURCE_CHANGED'&&session.module==='interaction'){
    const key=globalThis.navigation?.currentEntry?.key,route=policy.normalize(location.href);
    if(key&&/^\/[A-Za-z0-9_]{1,15}\/status\/\d+$/.test(route)&&session.guard.expected()===route&&self()===session.account)
     pausedInteractionDetail={token:session.token,url:location.href,key};
   }
   if(!ordinary)blocked={token:session.token,at:Date.now(),failure:result,run,runId:session.runId||(run?.owner===tabId?run.runId:null),reported:false};
   try{if(reportState){await report(session.assignment,ordinary?'stopped':result.code==='SEND_UNKNOWN'?'blocked':'error',ordinary?null:result,run);if(blocked?.token===session.token)blocked.reported=true;}}
   catch(e){if(!ordinary)lastError=(result?.message||'任务已停止')+'；状态回报失败，请刷新控制台查看';}
   if(current===session)current=null;
   announce(ordinary?'stopped':'blocked',ordinary?null:result?.message);
   if(!closed)requestRefresh();
  })();return session.stopPromise;
 }
 async function stop(options={}){
  if(!current)return;
  return stopSession(current,{...options,failure:options.failure||error('MANUAL_PAUSE',options.reason||'当前工作页已手动暂停，请修复后恢复')});
 }
 async function boot(session){
  const signal=session.controller.signal;
  if(!validStartRoute(session.assignment))throw error('PAGE_CHANGED','工作页已离开任务范围，请查看后修复');
  // Background rendering gets a generous allowance, but never an unbounded
  // "starting" state: waitForPage extends its own timeout while hidden.
  const accountDeadline=Date.now()+120000;
  let account;
  try{account=await T.bounded(()=>T.waitForPage(()=>self(),{signal,timeout:120000}),{signal,deadline:accountDeadline});}
  catch(failure){
   if(failure.code==='YIELD'&&Date.now()>=accountDeadline)throw error(session.module==='notifications'?'PAGE_NOT_READY':'ACCOUNT_NOT_READY','工作页账号在两分钟内未加载，保留页面等待恢复');
   throw failure;
  }
  if(!account){
   const login=document.querySelector('[data-testid="loginButton"]');
   if(login&&!login.closest?.('article,[role="dialog"]'))throw error('LOGIN_REQUIRED','请先在工作页登录 X');
   throw error(session.module==='notifications'?'PAGE_NOT_READY':'ACCOUNT_NOT_READY','暂未识别到当前 X 账号，保留工作页等待恢复');
  }
  session.accountReady=true;check(signal);
  const mediaDraft=session.module==='followback'&&(document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length));
  if(mediaDraft||document.querySelector('[role="dialog"],[role="alertdialog"]')||[...document.querySelectorAll('[contenteditable="true"]')].some(e=>globalThis.XAssistantCore.editorText(e).trim()))throw error('RESIDUAL_DRAFT','工作页存在用户草稿或弹窗，请处理后修复');
  const run=await T.bounded(()=>api.runtime(session.module,'get'),{signal});check(signal);
  if(uncertain(run))throw Object.assign(error('SEND_UNKNOWN',session.module==='followback'?'上次回关结果未知，请核对关注状态，不会自动重试':'上次发送结果未知，请先核对平台记录'),{submitted:true});
  if(run.active)throw error('WORKER_BUSY','模块仍有任务收尾，暂不重复启动');
  if(['interaction','notifications'].includes(session.module))await T.bounded(()=>api.call({kind:'AI_CHECK',module:session.module}),{signal,deadline:Date.now()+45000});
  check(signal);
  if(session.module==='interaction'){
   globalThis.XAssistantEntry.setInteractionMode(session.assignment.sourceMode);
   await globalThis.XAssistantEntry.enter('interaction',signal);check(signal);
  }
  session.driverInvoked=true;session.driverPromise=Promise.resolve(drivers()[session.module].start(false,session.assignment.sourceMode));
  const started=await T.bounded(()=>session.driverPromise,{signal});session.runId=started?.runId||null;check(signal);
  if(!session.runId){const running=await T.bounded(()=>api.runtime(session.module,'get'),{signal});check(signal);session.runId=running?.runId||null;}
  session.starting=false;
  await report(session.assignment,'running');check(signal);
  announce('running',null);
 }
 function retryAllowed(a){
  if(!blocked||blocked.token!==a.token)return true;
  const retryAt=Number(ownerEntry()?.retryAt??a.retryAt);
  return a.shouldRun&&Number.isFinite(retryAt)&&retryAt>blocked.at&&Date.now()>=retryAt;
 }
 async function clearReviewedFollowback(a){
  const prior=blocked;
  if(!a.shouldRun||a.status!=='stopped'||prior?.token!==a.token||prior.failure?.code!=='SEND_UNKNOWN'||!prior.runId)return;
  // Automatic review is persisted before the supervisor permits a fresh run.
  // Clear only the local latch for that exact run, even if the review reply was lost.
  const run=await api.runtime('followback','get'),review=run?.resolution;
  if(blocked===prior&&!permissionFailure()&&ownerEntry()?.status==='stopped'&&
     run?.active===false&&run.phase==='stopped'&&run.runId===prior.runId&&run.owner===tabId&&run.account===a.account&&
     review?.automatic===true&&review.runId===run.runId&&['confirmed','not_following','review_timeout'].includes(review.outcome))blocked=null;
 }
 function begin(a){
  if(current||permissionFailure()||!retryAllowed(a))return;
  blocked=null;
  const session={module:a.module,token:a.token,account:a.account.toLowerCase(),assignment:{...a},controller:new AbortController(),starting:true,accountReady:false,stopping:false,
   guard:policy.createGuard({module:a.module,url:location.href,self:a.account})};
  current=session;announce('starting',null);
  session.task=Promise.resolve().then(()=>boot(session));
  session.task.catch(failure=>{if(current===session&&!session.stopping)void stopSession(session,{failure,reason:failure.message});});
 }
 async function applyAssignment(next){
  const previous=assignment;assignment=next&&policy.names.includes(next.module)?next:null;
  setTimers();
  if(current){
   const failure=permissionFailure();
   if(failure||current.token!==assignment?.token||current.module!==assignment?.module){
    await stopSession(current,{failure:failure||error('WORKER_REPLACED','工作页任务已更新')});
   }
  }
  if(assignment&&!current){
   if(assignment.module==='followback'&&assignment.reason==='SEND_UNKNOWN'&&!reviewFlight){
    announce('reviewing','正在自动核对上次回关结果');
    reviewFlight=Promise.resolve().then(()=>drivers().followback.reviewUnknown()).then(result=>{if(result?.resolved)requestRefresh();return result;}).finally(()=>{reviewFlight=null;});
    // A fresh poll must see the reconciled permit; do not re-report the old failure.
    if((await reviewFlight)?.resolved)return;
   }
   if(assignment.module==='followback')await clearReviewedFollowback(assignment);
   // A transient message-channel failure must not leave the controller claiming
   // this worker still runs. Flush the failure once communication is restored.
   if(blocked?.token===assignment.token&&!blocked.reported){
    try{await report(assignment,blocked.failure?.code==='SEND_UNKNOWN'?'blocked':'error',blocked.failure,blocked.run);blocked.reported=true;}catch{}
   }
   const failure=permissionFailure();
   if(!failure)begin(assignment);
   else announce(assignment.status==='blocked'?'blocked':P.isModuleWorking(assignment.module,Date.now())?'stopped':'resting',assignment.status==='blocked'?assignment.reason:null);
  }else if(!assignment&&!current)announce('idle',null);
  if(previous?.token!==assignment?.token)blocked=null;
 }
 async function refresh(){
  await ready;
  while(dirty&&!closed){
   dirty=false;const generation=epoch;
   try{
    const next=await api.call({kind:'WORKER_POLL'});
    if(closed)break;
    if(generation!==epoch){dirty=true;continue;}
    await applyAssignment(next);
   }catch(failure){
    if(current)await stopSession(current,{failure:error('WORKSPACE_UNAVAILABLE',failure.message),reportState:false});
    else announce('blocked',failure.message);
    break;
   }
  }
 }
 function requestRefresh(){
  if(closed)return;
  dirty=true;
  if(refreshTask)return refreshTask;
  refreshTask=Promise.resolve().then(refresh).finally(()=>{refreshTask=null;if(dirty&&!closed)requestRefresh();});
  refreshTask.catch(()=>{});return refreshTask;
 }
 // Business progress is not a heartbeat. Update only for a distinct step; a live
 // tab with a stuck editor must eventually become visibly stale on every console.
 const activityKey=x=>x.step+'|'+(x.until||'');
 function flushProgress(session){
  if(current!==session||session.stopping||!session.runId||!authorized()||session.writingProgress||!session.pendingProgress)return;
  const now=Date.now();
  if(session.progressSentAt!=null&&now-session.progressSentAt<3000)return;
  const activity=session.pendingProgress;session.pendingProgress=null;
  if(activityKey(activity)===session.sentProgress)return;
  session.progressSentAt=now;session.writingProgress=true;
  void api.runtime(session.module,'patch',{runId:session.runId,patch:{activity}}).then(()=>{
   session.sentProgress=activityKey(activity);
  }).catch(()=>{
   if(!session.pendingProgress)session.pendingProgress=activity;
  }).finally(()=>{session.writingProgress=false;});
 }
 function progress(step,{until}={}){
  const session=current;if(!session||session.stopping||!session.runId||!authorized()||typeof step!=='string')return;
  session.lastDomStep=domProgress(session)?.step||session.lastDomStep;
  step=step.trim().slice(0,160);if(!step)return;
  const activity={step,until:Number.isFinite(until)&&until>Date.now()?until:null};
  session.pendingProgress=activity;flushProgress(session);
 }
 function domProgress(session){
  const output=document.querySelector('#x-assistant-float [data-status="'+session.module+'"]');
  const text=output?.textContent?.trim()||'';
  if(text&&text.length<600){
   // Freeze the absolute deadline once. A throttled DOM showing "20s" must
   // never keep postponing this time every time the supervisor samples it.
   const wait=text.match(/(?:下次(?:发帖|回帖)\s*|·\s*)(\d+(?:\.\d+)?)\s*秒/);
   const step=(wait?text.replace(wait[0],wait[0].replace(/[\d.]+\s*秒/,'')).replace(/\s*·\s*$/,'').trim():text).slice(0,160);
   return {step,until:wait?Date.now()+Number(wait[1])*1000:null};
  }
  return null;
 }
 function sampleProgress(session){
  if(!session.runId)return;
  const activity=domProgress(session);
  if(activity&&activity.step!==session.lastDomStep){
   session.lastDomStep=activity.step;session.pendingProgress=activity;
  }
  flushProgress(session);
 }
 function inspect(){
  if(!current||current.stopping)return;
  try{check();}catch(failure){void stopSession(current,{failure,reason:failure.message});return;}
  if(!current.starting)sampleProgress(current);
  if(!current.starting&&!drivers()[current.module].isRunning()){
   const session=current;
   void api.runtime(session.module,'get').then(run=>{
    if(current!==session||session.stopping)return;
    const failure=permissionFailure()||Object.assign(error(uncertain(run)?'SEND_UNKNOWN':'DRIVER_STOPPED',run.error||'任务意外停止，请查看工作页'),{submitted:uncertain(run)});
    void stopSession(session,{failure});
   }).catch(failure=>{if(current===session)void stopSession(session,{failure});});
  }
 }
 function setTimers(){
  updateWorkerTitle();
  if(assignment&&!closed){
   if(!pollTimer)pollTimer=setInterval(requestRefresh,5000);
   if(!guardTimer)guardTimer=setInterval(inspect,500);
  }else{
   clearInterval(pollTimer);clearInterval(guardTimer);pollTimer=null;guardTimer=null;
  }
 }
 const ready=api.call({kind:'WORKSPACE_HELLO'}).then(async result=>{
  tabId=result.tabId;assignment=result.assignment||null;
  const data=await local().get([SERVICE_KEY,SEARCH_KEY]);
  service=data[SERVICE_KEY]||null;searchEnabled=data[SEARCH_KEY]!==false;
  announce('idle',null);setTimers();return result;
 }).catch(failure=>{closed=true;dirty=false;setTimers();unavailable=failure.message;announce('blocked',failure.message);throw failure;});
 const openOwnOriginal=(row,options={})=>openStatusTarget(row,{...options,requireAddressed:false,readOnly:true,ownOriginal:true});
 // Read-only document handoff for a previously indexed OWN original missing
 // from the profile. It never grants a composer or authorizes a comment URL.
 async function openQueuedOriginal({id,postedAt,signal,runId}){
  const s=current,owner=self(),k=globalThis.XAssistantReplySweep.KEY,C=globalThis.XAssistantCore;
  const safe=()=>{check(signal);if(current!==s||s.module!=='notifications'||s.assignment.singleRound||self()!==owner||
   location.origin!=='https://x.com'||location.pathname.toLowerCase()!==owner||location.search||location.hash||
   !document.querySelector('[data-testid="primaryColumn"] [data-testid="UserProfileHeader_Items"]'))throw error('PAGE_CHANGED','待办跳转仅限本人主页');
   if(document.querySelector('[role="dialog"],[role="alertdialog"],[data-testid="attachments"],[data-testid="pollCreator"]')||
    [...document.querySelectorAll('[contenteditable="true"]')].some(e=>C.editorText(e).trim())||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length))throw error('RESIDUAL_DRAFT','保留工作页草稿，不跳转');};
  safe();const [data,r]=await Promise.all([local().get([k,'xAssistantReplyClaimsV1']),api.runtime('notifications','get')]);
  const q=data[k]?.[owner],c=q?.posts?.[id],ticket=q?.handoff;
  if(!/^\d{1,20}$/.test(id)||!c||c.complete||c.at!==postedAt||!globalThis.XAssistantNotificationPolicy.inOwnPostWindow(postedAt)||
    Math.abs(Number(BigInt(id)>>22n)+1288834974657-postedAt)>=1000||ticket?.id!==id||ticket.token!==s.token||ticket.tab!==tabId||Date.now()-ticket.at>60000||
    r?.runId!==runId||r.owner!==tabId||!r.active||r.phase!=='notification_scan'||r.account.toLowerCase()!==owner||
    Object.values(data.xAssistantReplyClaimsV1?.[owner]||{}).some(x=>x.owner===tabId&&x.status==='in_flight'))throw error('TARGET_MISMATCH','待办或发送状态无法核对');
  safe();const path=owner+'/status/'+id;expectNavigation(path);progress('按索引打开待回原帖 '+id);
  location.assign('https://x.com'+path);
  // No old-document scan is allowed after this point; hello retires this
  // run. If the browser declines navigation, stop rather than guessing.
  await T.sleep(15000,signal);throw error('PAGE_NOT_READY','待办原帖未完成文档交接');
 }
 globalThis.XAssistantWorkspace={ready,check,progress,expectNavigation,openStatusTarget,openOwnOriginal,openQueuedOriginal,beginComposer,canCleanComposer,stop,active:()=>current?.module||null,tabId:()=>tabId,state};
 ready.then(()=>{if(assignment)requestRefresh();}).catch(()=>{});
 chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes[SEARCH_KEY]){
   searchEnabled=changes[SEARCH_KEY].newValue!==false;
   epoch++;if(current?.module==='interaction')inspect();
   if(assignment?.module==='interaction')requestRefresh();
  }
  if(!changes[SERVICE_KEY])return;
  const next=changes[SERVICE_KEY].newValue||null,changed=controlState(service)!==controlState(next);
  service=next;if(!changed)return;epoch++;
  inspect();
  if(assignment||Object.values(service?.workers||{}).some(w=>w.tabId===tabId))requestRefresh();
 });
 chrome.runtime.onMessage.addListener((message,_sender,respond)=>{
  if(message?.kind!=='SERVICE_SYNC')return false;
  requestRefresh();respond?.({ok:true});return false;
 });
 window.addEventListener('popstate',inspect);
 window.addEventListener('x-assistant-module-state',event=>{
  const detail=event.detail,session=current;
  if(!session||session.starting||session.stopping||detail?.module!==session.module||detail.running)return;
  const failed=normalizeFailure(detail.error,detail,'DRIVER_STOPPED');
  const failure=failed.submitted||failed.confirmed||failed.httpStatus===429||failed.preserveDrafts||['SEND_UNKNOWN','UNKNOWN','SUBMITTING'].includes(failed.code)?failed:permissionFailure()||failed;
  void stopSession(session,{failure});
 });
 window.addEventListener('x-assistant-invalidate',event=>{
  closed=true;dirty=false;epoch++;setTimers();
  unavailable=event.detail?.reason||'扩展连接已断开，请刷新页面';
  if(current)void stopSession(current,{failure:error('WORKSPACE_UNAVAILABLE',unavailable),reportState:false});
  else announce('blocked',unavailable);
 });
 window.addEventListener('pagehide',()=>{
  closed=true;setTimers();if(current)void stopSession(current,{reason:'工作页面已关闭或刷新',reportState:false});
 },{once:true});
})();
